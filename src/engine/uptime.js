/**
 * Auto-attack uptime: the share of a fight a champion actually spends
 * auto-attacking.
 *
 * This exists because the simulator previously gave every champion continuous
 * attacks, which made attack-gated effects universally available. Press the
 * Attack won on Annie, whose damage is 95% abilities and who will rarely land
 * three consecutive autos on a champion.
 *
 * It is an *assumption*, and deliberately a visible one. The signals Riot
 * publishes get close but cannot finish the job: cast times take a mage from
 * 100% to roughly 80%, while the real reason a mage does not stand and attack
 * is positioning and safety, which appears in no data feed. So the default is a
 * heuristic derived from data, always reported, and always overridable.
 *
 * `potential damage` is unaffected: that metric is defined as the ceiling with
 * no lost uptime, so it keeps full attacks. Uptime shapes the *realised*
 * number, which is what recommendations are scored on.
 */

import { isSustainedAttacker } from '../content/abilities/attack-pattern.js';

/** Melee champions have to close distance; ranged ones do not. */
const MELEE_RANGE = 300;

/* eslint-disable-next-line import/order */

/**
 * Bounds. A champion never attacks literally never (they still weave autos
 * between casts) and never attacks literally always (they reposition), so the
 * derived value is clamped rather than allowed to reach either extreme.
 */
const FLOOR_RANGED = 0.2;
const FLOOR_MELEE = 0.35;
const CEILING = 0.95;

/**
 * True when the champion's kit is built around *sustained* attacking: an
 * ability that applies on-hit continuously, or procs every Nth attack.
 *
 * `empowersNextAttack` is deliberately excluded. Empowering one attack is not
 * an attack pattern -- Lux's Illumination and Malphite's Thunderclap both set
 * it, and neither champion stands and auto-attacks. Including it marked them as
 * marksmen.
 */
export function isAttackCentric(unit) {
  /*
   * Declared, not inferred. "Does any ability add damage to attacks" is true of
   * Kog'Maw and equally true of Vel'Koz, and reading it as an attack playstyle
   * gave forty-four champions a marksman's uptime -- Nunu, whose kit is 88%
   * magic, among them. See `attack-pattern.js` for the signals that were tried.
   */
  if (isSustainedAttacker(unit.champion.alias)) return true;

  const spec = unit.registry?.abilities?.get(unit.champion.alias);
  if (spec && Object.values(spec.abilities ?? {}).some(
    /*
     * A temporary buff is not a playstyle. Alistar's Trample, Nautilus's
     * shield, Zeri's dash, Gwen's Snip Snip and Qiyana's enchanted weapon all
     * add damage to attacks for a few seconds, and reading them as "this kit
     * attacks continuously" handed Alistar a marksman's uptime. Those declare
     * `attackCentric: false`; a permanent on-hit passive says nothing and
     * counts.
     */
    /*
     * A spec may still opt in explicitly, for a champion whose kit makes the
     * case on its own. Merely having an on-hit ability does not.
     */
    (a) => a.attackCentric === true,
  )) return true;

  return false;
}

/**
 * Damage a champion's own kit adds to each attack.
 *
 * Kai'Sa's Plasma, Warwick's Eternal Hunger, Nocturne's Umbra Blades and Bard's
 * meeps are declared through the `effect` hook rather than as ability flags, so
 * none of them appeared on either side of the ledger: not as an attack-driven
 * ability, and not as attack damage. Four champions who do nothing but attack
 * read as casters and were given a caster's uptime, Kai'Sa at 36%.
 *
 * Counting it on the attack side lets the existing share calculation decide,
 * which is the right test: a passive that merely rewards attacking does not
 * make Orianna an auto-attacker, and her abilities still dominate her damage.
 */
function kitOnHitDamage(unit, target) {
  let total = 0;
  for (const e of unit.effects ?? []) {
    if (!e.onHit || !String(e.source ?? '').startsWith('champion:')) continue;
    let instances = [];
    try {
      instances = e.onHit({ unit, target, time: 0, attackIndex: 1, ceiling: true }) ?? [];
    } catch { continue; }
    for (const d of instances) if (Number.isFinite(d.amount)) total += d.amount;
  }
  return total;
}

/**
 * Share of this kit's damage that comes from abilities rather than attacks,
 * measured against a neutral reference so it does not depend on uptime (which
 * would be circular).
 */
export function abilityDamageShare(unit, referenceTarget = null) {
  let ability = 0;
  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spec = unit.registry?.abilitySpec(unit.champion.alias, slot);
    if (!spec?.hits?.length) continue;
    /*
     * Attack-driven abilities belong to the attack side of the ledger, and so
     * do attack-empowering ones: Nasus's Siphoning Strike *is* an auto-attack,
     * and counting it as ability damage made him read as a caster.
     */
    if (spec.everyNthAttack || spec.onHitWhileActive || spec.armedByCasts || spec.empowersNextAttack) continue;
    for (const hit of spec.hits) {
      // A hit that only exists inside a state is not part of the kit's baseline.
      if (hit.onlyInState) continue;
      const v = unit.abilityDamage(hit.from ?? slot, hit.calc, {
        target: referenceTarget, percentOf: hit.percentOf,
        maxCalc: hit.maxCalc, lerpBy: hit.lerpBy,
      });
      if (Number.isFinite(v) && v > 0) ability += v * unit.hitInstances(slot, hit);
    }
  }
  /*
   * Damage a kit adds to each attack through an *ability*, as opposed to the
   * effect hook `kitOnHitDamage` reads.
   *
   * These were excluded from the ability side, correctly -- an on-hit ability
   * is not a cast -- but never added to the attack side, so they fell out of
   * the ledger entirely. Kayle's Starfire Spellblade, the whole reason she
   * buys ability power, counted on neither, and the same for every on-hit and
   * every-Nth-attack ability in the game.
   */
  let specOnHit = 0;
  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spec = unit.registry?.abilitySpec(unit.champion.alias, slot);
    if (!spec?.hits?.length) continue;
    if (!spec.everyNthAttack && !spec.onHitWhileActive && !spec.armedByCasts) continue;
    // A gated proc (once per enemy, or per cooldown) is occasional, not part of every attack.
    if (spec.procGate) continue;
    // A shot armed by casts rides about every other attack when casts are woven in.
    const every = spec.armedByCasts ? 2 : (spec.everyNthAttack ?? 1);
    for (const hit of spec.hits) {
      if (hit.onAttack === false || hit.onlyInForm) continue;
      const v = unit.abilityDamage(hit.from ?? slot, hit.calc, {
        target: referenceTarget, percentOf: hit.percentOf,
        maxCalc: hit.maxCalc, lerpBy: hit.lerpBy,
      });
      if (Number.isFinite(v) && v > 0) specOnHit += (v * unit.hitInstances(slot, hit)) / every;
    }
  }

  // Three seconds of attacks is a neutral yardstick for the attack side, and
  // each of those attacks carries whatever the kit adds to it.
  const perAttack = unit.autoAttackDamage()
    + kitOnHitDamage(unit, referenceTarget) + specOnHit;
  const autos = perAttack * unit.stats.totalAttackSpeed() * 3;
  const total = ability + autos;
  return total > 0 ? ability / total : 0;
}

/**
 * The same champion at the same level holding nothing.
 *
 * Uptime is a property of how a champion fights, not of what they bought, and
 * measuring the share off the built unit made it circular: an ability power
 * Ahri has large ability numbers and reads as a caster at 20% uptime, while the
 * identical champion in critical strike items has no ability power at all, so
 * her abilities shrink, her share collapses and she reads as a marksman at 76%.
 * The build then justified itself -- buy attack items, be credited with more
 * time attacking, which makes the attack items look better still. That is how a
 * burst recommendation for a burst mage came back 93% physical.
 *
 * Her abilities do not stop existing because she bought Infinity Edge; she
 * still has to cast them. So the share is measured on the bare champion, and
 * the answer describes Ahri rather than a build of hers.
 *
 * A kit that genuinely is built on attacking is caught earlier by
 * `isAttackCentric`, which reads the kit and not the items either.
 */
const kitRefs = new Map();
function kitReference(unit) {
  const key = `${unit.champion.alias}|${unit.level}`;
  const hit = kitRefs.get(key);
  if (hit) return hit;
  let bare;
  try {
    bare = new unit.constructor({
      dataset: unit.dataset,
      champion: unit.champion.alias,
      level: unit.level,
      ranks: unit.ranks,
      registry: unit.registry,
      items: [],
      runes: [],
    });
  } catch {
    bare = unit;  // never let a uptime heuristic break an evaluation
  }
  kitRefs.set(key, bare);
  return bare;
}

/**
 * Derive a default uptime for this build.
 *
 * Returns the value plus the reasoning, so callers can print why rather than
 * presenting a bare number the reader has to trust.
 */
export function deriveAttackUptime(unit, referenceTarget = null) {
  const ranged = (unit.champion.stats.attackRange ?? 0) > MELEE_RANGE;
  const floor = ranged ? FLOOR_RANGED : FLOOR_MELEE;

  if (isAttackCentric(unit)) {
    return {
      uptime: CEILING,
      reason: 'kit attacks continuously (on-hit or every-Nth-attack ability)',
    };
  }

  const share = abilityDamageShare(kitReference(unit), referenceTarget);
  const raw = 1 - share;
  const uptime = Math.min(CEILING, Math.max(floor, raw));
  const clamped = uptime !== raw;

  return {
    uptime,
    reason: `${Math.round(share * 100)}% of this kit's damage is abilities, before items`
      + (clamped ? `, clamped to the ${ranged ? 'ranged' : 'melee'} floor` : ''),
  };
}

/** Resolve uptime for a unit: explicit config wins, otherwise derive. */
export function attackUptimeFor(unit, referenceTarget = null) {
  const override = unit.config?.attackUptime;
  if (typeof override === 'number' && override > 0) {
    return { uptime: Math.min(1, override), reason: 'set explicitly' };
  }
  return deriveAttackUptime(unit, referenceTarget);
}
