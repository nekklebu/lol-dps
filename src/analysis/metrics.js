import { computeDamage, expectedDamage } from '../engine/damage.js';
import { simulate } from '../engine/sim.js';
import { Unit } from '../engine/unit.js';

/**
 * Build-evaluation metrics.
 *
 * These exist because raw single-target DPS does not answer itemization
 * questions on its own. A build that wins a dummy test can lose the game if it
 * cannot survive the enemy's damage profile or cannot connect its abilities.
 */

/* ────────────────────────────────────────────────────── expected targets */

/**
 * How many enemies an area ability is expected to hit.
 *
 * Scales off the ability's *validated damage radius* (see `aoeProfileFrom`,
 * which rejects Riot's `castRadius` when it is actually encoding cast range).
 * A saturating curve, anchored so a 250-unit radius lands on 2.5 targets and
 * larger areas approach `maxTargets` with diminishing returns -- a 700-radius
 * teamfight ultimate should not be credited with 14x a 50-radius cleave.
 *
 * Line and cone abilities are converted to an equivalent-area radius first, so
 * a long thin skillshot and a small circle with the same footprint score alike.
 */
export function expectedTargets(aoe, opts = {}) {
  const { maxTargets = 5, anchorRadius = 250, anchorTargets = 2.5 } = opts;
  if (!aoe || aoe.kind === 'single') return 1;

  const r = effectiveRadius(aoe);
  if (!(r > 0)) return 1;

  // Solve the saturating curve so anchorRadius maps exactly to anchorTargets.
  const frac = (anchorTargets - 1) / (maxTargets - 1);
  const scale = -anchorRadius / Math.log(1 - frac);
  return 1 + (maxTargets - 1) * (1 - Math.exp(-r / scale));
}

/** Equivalent-area radius, so line/cone/circle are comparable. */
export function effectiveRadius(aoe) {
  if (aoe.kind === 'circle') return aoe.radius;
  if (aoe.expectedArea > 0) return Math.sqrt(aoe.expectedArea / Math.PI);
  return aoe.radius ?? 0;
}

/* ──────────────────────────────────────────────────────── damage metrics */

/**
 * Potential damage: the ceiling a kit and build can produce when every ability
 * connects and no auto-attack uptime is lost.
 *
 * This is deliberately an *upper bound*, not an expectation. Compared against
 * realised DPS it shows how much of a build's power depends on landing skill
 * shots -- the difference between a build that is good and one that is good
 * only when you play perfectly.
 */
export function potentialDamage(unit, target, opts = {}) {
  /*
   * `attackUptime` scales only the attack-driven half of the window: autos,
   * on-hit items, and abilities that ride an attack. Casts are untouched.
   *
   * Potential leaves it at 1 by definition -- it is the ceiling, and the
   * ceiling assumes nothing is lost. Burst does not get that licence: three
   * seconds is a real trade, and crediting a mage with six uninterrupted autos
   * in it recommended a crit build for Ahri, whose autos then outscored her
   * whole ability kit three to one. The uptime model already knew an ability
   * power Ahri attacks 20% of the time; burst simply never asked it.
   */
  const {
    duration = 10, aoe = true, registry = unit.registry, attackUptime = 1,
    form = null,
  } = opts;
  /*
   * Potential damage is measured on a unit built for this window with its
   * conditions treated as met. Both matter at build time: ramping stats resolve
   * against `config.duration`, and stats granted under a condition read
   * `config.ceiling`. Passing a realised-build unit here left Hail of Blades'
   * attack speed off and its stack counts set for the wrong window.
   */
  unit = forContext(unit, { duration, ceiling: true });
  const rows = [];
  let singleTarget = 0;
  let total = 0;

  const critChance = unit.stats.totalOf('critChance');

  /*
   * A cooldown-gated proc lands once, then not again until its cooldown is up.
   *
   * Nothing enforced this: the comment on the ability hook said "the
   * cooldown-gated ones gate themselves" and they do not. Fourteen items were
   * firing a timed proc on every single attack or cast -- Umbral Glaive's
   * ninety second Blackout eleven times in ten seconds, Hextech Gunblade's
   * sixty second bolt eleven times, Bastionbreaker's twenty second Shaped
   * Charge once per ability that landed.
   */
  const nextReady = new Map();
  const ready = (key, time, icd) => {
    if (!(icd > 0)) return true;
    const at = nextReady.get(key);
    if (at !== undefined && time < at - 1e-9) return false;
    nextReady.set(key, time + icd);
    return true;
  };

  /*
   * Extra targets granted by the build, needed before the ability loop because
   * attack-driven abilities are on-hit effects and reach them too.
   */
  const buildExtraTargets = unit.effects
    .reduce((n, e) => Math.max(n, e.extraTargets ?? 0), 0);

  /*
   * Amplifiers are resolved per damage instance rather than once up front:
   * several are scoped by damage type or source (Shadowflame is magic-only,
   * Spear of Shojin excludes attacks) and several ramp with time in combat
   * (Liandry's, Riftmaker, Haunting Guise).
   */
  const deal = (amount, type, canCrit, source = null, at = 0) => {
    if (!(amount > 0)) return 0;
    const amps = collectAmps(unit, target, at, type, source, true);
    const params = { amount, type, attacker: unit.stats, target, amps };
    const r = canCrit
      ? expectedDamage({ ...params, critChance })
      : computeDamage({ ...params, crit: false });
    return r.final;
  };

  /* abilities: every cast that fits in the window, all connecting */
  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spec = registry?.abilitySpec(unit.champion.alias, slot);
    if (!spec?.hits?.length) continue;
    const spell = unit.spell(slot);
    if (!spell) continue;

    // Attack-driven abilities are counted with the auto-attack chain instead.
    const attackDriven = spec.everyNthAttack || spec.onHitWhileActive;
    const cd = unit.cooldownOf(slot);
    // How many casts fit: cooldown, mana and whether the published cooldown is
    // real at all. See `Unit.castsInWindow` for why each limit is there.
    /*
     * A toggle is entered once and then runs; its published cooldown is the
     * lockout between flicking it, not a rate. Read literally the three in the
     * game disagreed wildly: Amumu's Despair ticked eleven times in ten
     * seconds, Karthus's Defile twenty-one, and Singed's poison trail once,
     * because its cooldown is zero and zero reads as "no repeat". They declare
     * `perSecondFor: Infinity` and the window clamps them instead.
     */
    const sustained = spec.hits.some((h) => h.perSecondFor === Infinity);
    const casts = attackDriven ? 0
      : sustained ? 1
        : unit.castsInWindow(slot, { duration });

    const targets = aoe ? expectedTargets(spell.aoe, opts) : 1;

    /*
     * When each instance lands. Amplifiers that ramp with time in combat --
     * Liandry's, Riftmaker, Haunting Guise -- are zero at t=0 and reach their
     * full value seconds later, while First Strike is the reverse and expires.
     * Dealing every cast at t=0 and multiplying gave all three items an
     * amplifier of exactly nothing, which is why they never survived a build
     * search. On-hit effects below already time each instance; abilities and
     * attacks now do the same.
     */
    const attackTimes = [];
    if (attackDriven) {
      const every = spec.everyNthAttack ?? 1;
      for (const a of attackTimings(unit, duration, attackUptime)) {
        if (every > 1 && a.index % every !== 0) continue;
        attackTimes.push(a);
      }
    }
    const castOnlyTimes = [];
    {
      const n = attackDriven ? unit.castsInWindow(slot, { duration }) : casts;
      for (let c = 0; c < n; c++) castOnlyTimes.push({ time: cd > 0 ? c * cd : 0, weight: 1 });
    }
    const slotTimes = attackDriven ? attackTimes : castOnlyTimes;

    const slotLabel = `${slot.toUpperCase()} ${spell.name ?? ''}`.trim()
      + (form ? ` (${form})` : '');
    if (!slotTimes.length && !castOnlyTimes.length) continue;
    let slotDealt = false;

    for (const hit of spec.hits) {
      /*
       * A hit that only exists in one form: Shyvana's dragon bite is a third
       * recast her human Q does not have, not a replacement for the strikes.
       */
      if (hit.onlyInForm && hit.onlyInForm !== form) continue;

      /*
       * One slot can hold both kinds. Shyvana's Q is a passive that rides every
       * attack *and* an active worth two strikes per cast; marking the slot
       * attack-driven fired the active on all nine attacks in the window.
       * A hit opts out with `onAttack: false`.
       */
      const castTimes = (attackDriven && hit.onAttack === false)
        ? castOnlyTimes : slotTimes;
      /*
       * In a form, the form's own calculation replaces the base one. Picking
       * per ability -- which is what `alternatives` does -- lets the ceiling
       * mix them: Shyvana would take her dragon Q beside her human E, a
       * champion that does not exist.
       */
      const variant = form ? hit.forms?.[form] : null;
      const calcName = typeof variant === 'string' ? variant : (variant?.calc ?? hit.calc);
      // A form may change the damage type too: Shyvana's dragon Q is true damage.
      const hitType = variant?.type ?? hit.type;
      const value = hit.dataValue
        ? unit.abilityDataValueDamage(slot, hit.dataValue, { target })
        : unit.abilityDamage(slot, calcName, { target, percentOf: hit.percentOf, maxCalc: hit.maxCalc, lerpBy: hit.lerpBy, alternatives: hit.alternatives, ceiling: true });
      if (!value) continue;
      slotDealt = true;
      /*
       * A hit that ticks once a second for a published duration, rather than
       * landing once. Riot writes these as "@Calc@ magic damage per second",
       * and the derived path counted a single tick -- Cassiopeia's Miasma was a
       * fifth of itself, Aurelion Sol's black hole a fifth, Karthus's Defile a
       * tenth.
       *
       * The count cannot be a fixed number on the spec, because several outlast
       * the window they are measured in: Renekton's ultimate runs fifteen
       * seconds and a ten second window holds ten of its ticks, not fifteen. A
       * toggle declares `Infinity` and is clamped the same way.
       */
      const ticksFor = (at) => (hit.perSecondFor
        ? Math.max(0, Math.min(hit.perSecondFor, duration - at))
        : (hit.instances ?? 1));

      const weightTotal = castTimes.reduce((n, c) => n + c.weight * ticksFor(c.time), 0);
      const instances = weightTotal;
      const label = slotLabel;
      let st = 0;
      for (const c of castTimes) {
        st += deal(value, hitType, hit.canCrit, label, c.time) * ticksFor(c.time) * c.weight;
      }
      /*
       * Runaan's bolts "apply on-hit effects", so a kit's own on-hit damage
       * reaches the extra targets exactly as Nashor's does. This was pinned at
       * one target, which undercounted every true on-hit kit holding the item:
       * Yunara's Q was reporting single-target damage beside a Nashor's proc
       * from the same attack that was correctly credited across three.
       *
       * It only holds for abilities that really are on-hit effects. An attack
       * *modifier* -- Ashe's Ranger's Focus, Sivir's Ricochet, Draven's axe --
       * changes the attack itself and never rides a bolt, so `propagatesOnHit`
       * is recorded per ability rather than inferred from `onHitWhileActive`.
       */
      const hitTargets = attackDriven
        ? (aoe && spec.propagatesOnHit ? 1 + buildExtraTargets : 1)
        : targets;
      const full = st * hitTargets;
      singleTarget += st;
      total += full;
      rows.push({
        source: label,
        calc: hit.dataValue ?? calcName,
        type: hitType,
        instances,
        singleTarget: st,
        total: full,
        targets: hitTargets,
        aoeKind: attackDriven && hitTargets > 1 ? 'on-hit' : (spell.aoe?.kind ?? 'single'),
      });
    }

    /*
     * Effects that fire when an ability damages a champion: Luden's Echo,
     * Liandry's Torment's burn, Malignance, Stormsurge's Squall, Arcane Comet
     * and Scorch. The hook they declare had no call site anywhere in the
     * engine, so all six contributed exactly nothing -- including the burn that
     * is most of Liandry's value and the Squall that is most of Stormsurge's.
     * Fires once per cast, which is what "damaging a champion with an ability"
     * means; the cooldown-gated ones gate themselves.
     */
    if (slotDealt) {
      const byKey = new Map();
      for (const c of slotTimes) {
        for (const e of unit.effects) {
          if (!e.onAbilityHit) continue;
          const out = e.onAbilityHit({
            unit, target, time: c.time, source: slotLabel, ceiling: true,
          }) ?? [];
          for (const d of out) {
            const k = `${d.source ?? e.name}|${d.type}`;
            if (!ready(k, c.time, d.internalCooldown)) continue;
            const v = deal(d.amount, d.type, d.canCrit, d.source ?? e.name, c.time) * c.weight;
            if (!(v > 0)) continue;
            const cur = byKey.get(k) ?? { sum: 0, n: 0 };
            cur.sum += v; cur.n += c.weight;
            byKey.set(k, cur);
          }
        }
      }
      for (const [k, { sum, n }] of byKey) {
        const [source, type] = k.split('|');
        singleTarget += sum;
        total += sum;
        rows.push({
          source, type, instances: n,
          singleTarget: sum, total: sum, targets: 1, aoeKind: 'single',
        });
      }
    }
  }

  /* auto-attacks at full uptime */
  /*
   * Attacks in the window, counting the one at t=0 -- the simulator opens with
   * an attack, and casts are already counted as `floor(duration / cd) + 1` for
   * the same reason. Dropping it here made the realised number exceed the
   * ceiling for champions whose damage is mostly auto-attacks, which is
   * structurally impossible and so a reliable signal that the two paths had
   * drifted.
   */
  const timings = attackTimings(unit, duration, attackUptime);
  const attacks = timings.reduce((n, a) => n + a.weight, 0);
  for (const part of unit.autoAttackSplit()) {
    // Timed per attack for the same reason as abilities above.
    let sum = 0;
    for (const a of timings) {
      sum += deal(unit.autoAttackDamage() * part.share, part.type, true,
        'Auto Attack', a.time) * a.weight;
    }
    if (!(sum > 0)) continue;
    singleTarget += sum;
    total += sum;
    rows.push({
      source: 'Auto Attack', type: part.type, instances: attacks,
      singleTarget: sum, total: sum, targets: 1, aoeKind: 'single',
    });
  }

  /* item and rune on-hit effects, at full uptime */
  /*
   * What share of the attack reaches those extra targets. Runaan's bolts carry
   * 65% of attack damage, so an effect sized by the attack -- Yunara's passive
   * converting a share of her critical strike -- reaches each of them at 65%,
   * not in full and not never.
   */
  const extraTargetRatio = unit.effects
    .reduce((r, e) => (e.extraTargets ? (e.extraTargetDamageRatio ?? 1) : r), 1);
  for (const e of unit.effects) {
    if (!e.onHit) continue;
    // Keep each effect's damage under its real type: Guinsoo's on-hit is magic
    // while Botrk's is physical, and collapsing them into one bucket would
    // corrupt the damage profile that itemization advice depends on.
    // Key by the damage instance's own source, not the effect name: one effect
    // can emit several differently-named sources, and "Yunara P" tells a reader
    // far less than "Vow of the First Lands".
    const byKey = new Map();
    const fired = new Map();
    for (const a of timings) {
      /*
       * Guinsoo's "applies On-Hit effects twice" on every third attack. The
       * simulation applied it and the ceiling did not, so on a Guinsoo build
       * the simulated damage climbed above the ceiling that is supposed to
       * bound it -- Kled's realised DPS came out 1,704 against a ceiling of
       * 1,657. Rune procs are on-*attack* triggers rather than on-hit effects
       * and are excluded here exactly as they are in the simulation.
       */
      let multiplier = 1;
      for (const other of unit.effects) {
        if (!other.onHitMultiplier) continue;
        multiplier = Math.max(multiplier, other.onHitMultiplier({
          unit, target, attackIndex: a.index, time: a.time,
        }));
      }
      const repeats = e.source?.startsWith('item:') ? multiplier : 1;

      const out = e.onHit({
        unit, target, time: a.time, attackIndex: a.index, ceiling: true,
      }) ?? [];
      for (const d of out) {
        const key = `${d.source ?? e.name}|${d.type}|${d.extraTargetsOnly ? 'aoe' : 'st'}`;
        for (let i = 0; i < repeats; i++) {
          if (!ready(key, a.time, d.internalCooldown)) break;
          const v = deal(d.amount, d.type, d.canCrit, d.source ?? e.name, a.time) * a.weight;
          if (!(v > 0)) continue;
          byKey.set(key, (byKey.get(key) ?? 0) + v);
          fired.set(key, (fired.get(key) ?? 0) + a.weight);
        }
      }
    }
    /*
     * Extra targets. `extraTargets` was declared by four items and read by
     * nothing, so every one of them counted as single-target -- Runaan's, whose
     * entire purpose is hitting three enemies, added nothing at all.
     *
     * It is a property of the build, not of one effect: Runaan's bolts carry
     * *other* items' on-hit effects to the extra targets. The effect that
     * declares it accounts for its own multi-target damage itself, so it is
     * excluded from its own multiplier.
     */
    /*
     * An effect whose magnitude is derived from the attack that triggered it
     * does not splash at full value. Yunara's passive converts a share of her
     * critical strike into magic damage, so multiplying it by Runaan's extra
     * targets assumed each bolt critically struck for the same amount -- bolts
     * deal a fraction of attack damage and do not critically strike at all.
     * Runaan's was nearly doubling her potential damage on that alone.
     */
    const hitTargets = e.extraTargets ? 1
      : e.scalesWithAttack ? 1 + buildExtraTargets * extraTargetRatio
        : 1 + buildExtraTargets;
    for (const [key, sum] of byKey) {
      const [source, type, scope] = key.split('|');
      // Extra-target damage belongs to the multi-target total and never to the
      // single-target figure, which is the whole reason it is marked.
      if (scope !== 'aoe') singleTarget += sum;
      total += sum * (aoe ? hitTargets : 1);
      rows.push({
        /*
         * How many times this effect actually landed, not how many attacks
         * there were. The attack count was reported regardless of gating, so a
         * proc on a six-attack charge and one on every swing both read the
         * same, and the figure said nothing about either.
         */
        source, type, instances: fired.get(key) ?? 0,
        singleTarget: sum, total: sum * (aoe ? hitTargets : 1),
        targets: aoe ? hitTargets : 1,
        aoeKind: hitTargets > 1 ? 'splash' : 'single',
      });
    }
  }

  /* periodic effects: auras and burns, integrated over the window */
  for (const e of unit.effects) {
    if (!e.tick) continue;
    const dt = 1 / 60;
    const byKey = new Map();
    for (let t = 0; t < duration; t += dt) {
      for (const d of e.tick({ unit, target, time: t, ceiling: true }, dt) ?? []) {
        const v = deal(d.amount, d.type, d.canCrit, d.source ?? e.name, t);
        if (!(v > 0)) continue;
        // Keyed by the damage's own source, as the on-hit path is. Keying by
        // the effect name discarded it, so Sunfire's Immolate reported under
        // the item rather than under the effect that dealt it.
        const k = `${d.source ?? e.name}|${d.type}`;
        byKey.set(k, (byKey.get(k) ?? 0) + v);
      }
    }
    /*
     * An aura burns everyone standing in it. Counting it against one target
     * valued Sunfire Aegis and its family at their single-target damage, which
     * is the one thing nobody buys them for. The radius is published.
     */
    const auraTargets = (aoe && e.auraRadius > 0)
      ? expectedTargets({ kind: 'circle', radius: e.auraRadius }, opts) : 1;
    for (const [k, sum] of byKey) {
      const [source, type] = k.split('|');
      singleTarget += sum;
      total += sum * auraTargets;
      rows.push({
        source, type, instances: 0,
        singleTarget: sum, total: sum * auraTargets,
        targets: auraTargets, aoeKind: 'aura',
      });
    }
  }

  rows.sort((a, b) => b.total - a.total);
  return {
    duration,
    potential: total,
    singleTarget,
    aoeMultiplier: singleTarget > 0 ? total / singleTarget : 1,
    perSecond: total / duration,
    singleTargetPerSecond: singleTarget / duration,
    breakdown: rows,
  };
}

/**
 * Attacks inside the window, as `{ time, weight }`, the last one partial.
 *
 * `floor(duration * AS) + 1` is exact for a window that begins on an attack,
 * but it is a step function: every attack speed between 1.67 and 2.0 lands the
 * same six attacks in three seconds. So attack speed contributed *nothing* to
 * burst across that whole band, and on Kled a boot worth 16% attack speed tied
 * with 300g Boots to the decimal while magic penetration -- continuous, and
 * applying to the 7% of his damage that is magic -- took the slot. Sliding the
 * window moved the winner on every 0.2s step, which is a metric reporting where
 * its boundary happened to fall rather than which build hits harder.
 *
 * A fight does not begin at a fixed point in the attack rhythm. Averaged over
 * the phases a window could start at, the count is `1 + duration * AS`: the
 * opening attack plus the rest, continuous and monotonic in attack speed. It is
 * never below the integer count, so the ceiling still cannot fall under what
 * the simulation realises -- the invariant the `+ 1` exists to protect.
 */
const attackTimings = (unit, duration, uptime = 1) => {
  const as = Math.max(0, unit.stats.totalAttackSpeed());
  const total = 1 + duration * as;
  const full = Math.floor(total);
  const share = Math.max(0, Math.min(1, uptime));
  const out = [];
  for (let i = 1; i <= full; i++) {
    out.push({ time: as > 0 ? i / as : 0, weight: share, index: i });
  }
  const partial = total - full;
  if (partial > 1e-9) {
    out.push({ time: as > 0 ? (full + 1) / as : 0, weight: partial * share, index: full + 1 });
  }
  return out;
};

/** The same window as a single total, for effects that count attacks. */
const attackCount = (unit, duration, spec) => {
  const attacks = 1 + duration * Math.max(0, unit.stats.totalAttackSpeed());
  return spec && spec.everyNthAttack ? attacks / spec.everyNthAttack : attacks;
};

function collectAmps(unit, target, time, type = null, source = null, ceiling = false) {
  const amps = [];
  for (const e of unit.effects) {
    if (!e.amps) continue;
    amps.push(...(e.amps({ unit, target, time, type, source, ceiling }) ?? []));
  }
  return amps;
}

/**
 * Damage composition of a build: how much of its output is physical, magic and
 * true. This is what tells you whether the enemy can itemize against you, and
 * whether armour or magic penetration is worth buying.
 */
export function damageProfile(unit, target, opts = {}) {
  const p = potentialDamage(unit, target, opts);
  const byType = { physical: 0, magic: 0, true: 0, mixed: 0 };
  for (const r of p.breakdown) byType[r.type] = (byType[r.type] ?? 0) + r.total;
  const total = Object.values(byType).reduce((a, b) => a + b, 0) || 1;
  return {
    physical: byType.physical / total,
    magic: byType.magic / total,
    true: byType.true / total,
    mixed: byType.mixed / total,
    total,
  };
}

/* ───────────────────────────────────────────────────── survivability */

/**
 * Effective health: how much raw damage of a given type the unit can absorb.
 *
 *   eHP = HP * (1 + resist/100)
 *
 * which is exactly HP divided by the mitigation multiplier, so it is directly
 * comparable to a damage number.
 */
export function effectiveHealth(unit, { physicalShare = 0.5, magicShare = 0.5, flatPen = 0, percentPen = 0 } = {}) {
  const hp = unit.stats.totalOf('maxHealth');
  const armor = Math.max(0, unit.stats.totalOf('armor') * (1 - percentPen) - flatPen);
  const mr = Math.max(0, unit.stats.totalOf('magicResist') * (1 - percentPen) - flatPen);

  const vsPhysical = hp * (1 + armor / 100);
  const vsMagic = hp * (1 + mr / 100);
  const trueShare = Math.max(0, 1 - physicalShare - magicShare);

  // Mixed eHP is the harmonic combination: the share-weighted mitigation.
  const mitigation = physicalShare * (100 / (100 + armor))
    + magicShare * (100 / (100 + mr))
    + trueShare;
  return {
    hp,
    armor,
    magicResist: mr,
    vsPhysical,
    vsMagic,
    vsTrue: hp,
    mixed: mitigation > 0 ? hp / mitigation : hp,
    physicalShare,
    magicShare,
  };
}

/**
 * Sustain: health recovered per second from every source the build provides.
 *
 * Lifesteal applies to auto-attack damage, omnivamp to all damage, spell vamp
 * to ability damage; the map's own vamp constants govern how much of that
 * carries over from area and damage-over-time effects.
 */
export function sustain(unit, target, opts = {}) {
  const { duration = 10 } = opts;
  const constants = unit.dataset.constants ?? {};
  const sim = simulate({
    unit, target,
    duration,
    rotation: opts.rotation ?? ['q', 'w', 'e', 'r'],
  });

  const aaDamage = sim.breakdown
    .filter((b) => b.source === 'Auto Attack')
    .reduce((a, b) => a + b.damage, 0);
  const totalDamage = sim.totalDamage;

  const lifeSteal = unit.stats.totalOf('lifeSteal');
  const omnivamp = unit.stats.bonus.omnivamp ?? 0;
  const spellVamp = unit.stats.bonus.spellVamp ?? 0;
  const abilityDamage = Math.max(0, totalDamage - aaDamage);

  const fromLifeSteal = aaDamage * lifeSteal;
  const fromOmnivamp = totalDamage * omnivamp * (constants.omnivampRatio ?? 1);
  const fromSpellVamp = abilityDamage * spellVamp * (constants.spellVampRatio ?? 1);

  // Health regeneration, and any healing or shielding the kit itself provides.
  const regenPerSec = (unit.champion.stats.hpRegen ?? 0)
    * (1 + (unit.stats.bonus.hpRegenPct ?? 0))
    + (unit.stats.bonus.hpRegenFlat ?? 0) / 5;

  const kit = kitSustain(unit, target, duration);

  /*
   * Flat healing per attack -- Cull's Reap. Declared by the content layer and
   * read by nothing, so an item whose entire purpose is sustain contributed
   * none of it.
   */
  const attacks = sim.breakdown
    .filter((b) => b.source === 'Auto Attack')
    .reduce((a, b) => a + b.hits, 0);
  const fromOnHitHealing = (unit.effects ?? [])
    .reduce((a, e) => a + (e.onHitHealing > 0 ? e.onHitHealing * attacks : 0), 0);

  /*
   * Healing and shielding an item provides in its own right: Bloodthirster's
   * shield from excess lifesteal, Cryptbloom's nova on a takedown. Several such
   * items were registered as "survivability only" stubs and then contributed no
   * survivability, because nothing collected it.
   */
  const fromItemSustain = (unit.effects ?? []).reduce((a, e) => {
    const v = e.sustainAmount?.({ unit, target, duration, totalDamage, aaDamage });
    return a + (Number.isFinite(v) && v > 0 ? v : 0);
  }, 0);

  const total = fromItemSustain + fromOnHitHealing + fromLifeSteal + fromOmnivamp + fromSpellVamp
    + regenPerSec * duration + kit.total;

  return {
    duration,
    lifeSteal: fromLifeSteal,
    omnivamp: fromOmnivamp,
    spellVamp: fromSpellVamp,
    regen: regenPerSec * duration,
    kitHealing: kit.healing,
    kitShielding: kit.shielding,
    total,
    perSecond: total / duration,
    /*
     * Every contributor, not just the kit's. This listed only abilities, so a
     * build sustaining 695 a fight off lifesteal and item shields reported no
     * sources at all -- the field existed and nothing ever filled it for the
     * contributors that usually dominate.
     */
    sources: [
      ...kit.sources,
      ...[
        ['lifesteal', fromLifeSteal],
        ['omnivamp', fromOmnivamp],
        ['spell vamp', fromSpellVamp],
        ['regeneration', regenPerSec * duration],
        ['item healing and shields', fromItemSustain],
        ['on-hit healing', fromOnHitHealing],
      ].filter(([, amount]) => amount > 0)
        .map(([source, amount]) => ({ source, kind: 'heal', amount })),
    ],
  };
}

/**
 * Healing and shielding from the champion's own kit, using the calculations the
 * tooltip marks with `<healing>` / `<shield>` markup.
 */
function kitSustain(unit, target, duration) {
  let healing = 0;
  let shielding = 0;
  const sources = [];
  const hsp = 1 + (unit.stats.bonus.healShieldPower ?? 0);

  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spell = unit.spell(slot);
    if (!spell?.calcRoles) continue;
    const cd = unit.cooldownOf(slot);
    const casts = cd > 0 ? Math.max(1, Math.floor(duration / cd)) : 1;

    for (const [calcName, role] of Object.entries(spell.calcRoles)) {
      if (role.kind !== 'support') continue;
      const value = unit.evaluate(slot, calcName, { target });
      if (!value || !Number.isFinite(value) || value <= 0) continue;
      const amount = value * casts * hsp;
      if (role.role === 'heal') healing += amount; else shielding += amount;
      sources.push({
        source: `${slot.toUpperCase()} ${spell.name ?? ''}`.trim(),
        calc: calcName, kind: role.role, amount,
      });
    }
  }
  return { healing, shielding, total: healing + shielding, sources };
}

/**
 * Survivability: effective health plus what the build recovers during a fight,
 * expressed as the total damage it can absorb over the window.
 */
/**
 * Damage reduction contributed by effects rather than by resistances.
 *
 * Randuin's Omen, Doran's Shield, Frozen Heart and Bramble Vest all reduce what
 * an attacker actually lands, and every one of those fields was declared by the
 * content layer and read by nothing -- so items bought specifically to survive
 * attacks counted only their raw armour and health.
 *
 * Scoped to basic attacks, which is what these effects reduce; ability damage
 * passes through untouched. Returns the share of incoming attack damage that
 * still lands.
 */
export function incomingAttackMultiplier(unit, { attackerAttacks = 20 } = {}) {
  let mult = 1;
  let flat = 0;
  let critReduction = 0;
  let asSlow = 0;
  for (const e of unit.effects ?? []) {
    if (e.incomingAttackReduction > 0) mult *= 1 - e.incomingAttackReduction;
    if (e.incomingAttackFlatBlock > 0) flat += e.incomingAttackFlatBlock;
    if (e.incomingCritReduction > 0) critReduction = Math.max(critReduction, e.incomingCritReduction);
    if (e.enemyAttackSpeedReduction > 0) asSlow = Math.max(asSlow, e.enemyAttackSpeedReduction);
  }
  /*
   * A crit-damage reduction is worth the share of attacks that crit; without a
   * known attacker, half is assumed and stated rather than hidden.
   */
  mult *= 1 - critReduction * 0.5;
  // Slowing the attacker's rate reduces damage taken over a window one for one.
  mult *= 1 - Math.min(0.5, asSlow);
  return { multiplier: Math.max(0.1, mult), flatPerAttack: flat, attackerAttacks };
}

export function survivability(unit, target, opts = {}) {
  const ehp = effectiveHealth(unit, opts);
  const sus = sustain(unit, target, opts);
  const inc = incomingAttackMultiplier(unit, opts);
  /*
   * Effect-based reduction applies to the attack share of incoming damage only,
   * so it is weighted by that share rather than applied to the whole pool.
   */
  const attackShare = opts.physicalShare ?? 0.5;
  const effectFactor = 1 / (1 - attackShare * (1 - inc.multiplier));
  /*
   * Flat damage blocked per incoming attack -- Bone Plating, Doran's Shield --
   * is worth that much extra health for every attack it blocks. It was being
   * collected and then read by nothing, so a rune whose whole effect is a flat
   * block contributed nothing at all.
   */
  const flatBlocked = inc.flatPerAttack * inc.attackerAttacks * attackShare;
  return {
    ...ehp,
    mixed: ehp.mixed * effectFactor,
    attackDamageTakenMultiplier: inc.multiplier,
    sustain: sus,
    /**
     * Effective damage absorbed: raw eHP plus recovery, scaled by the same
     * mitigation, since healed health is re-mitigated when it is chewed through
     * a second time.
     */
    flatDamageBlocked: flatBlocked,
    effectiveDamageAbsorbed: ehp.mixed * effectFactor + flatBlocked
      + sus.total * (ehp.mixed * effectFactor / Math.max(1, ehp.hp)),
  };
}

/**
 * A copy of a build whose situational context is resolved for a given window
 * and ceiling setting. Both are applied once, at build time: ramping effects
 * (Conqueror's stacks, any `reachableStacks` caller) read `config.duration`,
 * and conditionally granted stats read `config.ceiling`. Changing either after
 * construction does not change them, so the unit has to be rebuilt.
 */
function forContext(unit, { duration, ceiling }) {
  const sameWindow = (unit.config?.duration ?? 10) === duration;
  const sameCeiling = (unit.config?.ceiling === true) === (ceiling === true);
  if (sameWindow && sameCeiling) return unit;
  return new Unit({
    dataset: unit.dataset,
    champion: unit.champion,
    level: unit.level,
    ranks: unit.ranks,
    items: unit.items.map((i) => i.id),
    runes: unit.runes.map((r) => r.id),
    registry: unit.registry,
    config: { ...unit.config, duration, ceiling },
  });
}

/* ─────────────────────────────────────────────────────── combined view */

const registryOf = (unit, opts) => opts?.registry ?? unit.registry;

/** Every form this champion's specs declare, in declaration order. */
function formsOf(unit, registry) {
  const names = new Set();
  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spec = registry?.abilitySpec(unit.champion.alias, slot);
    for (const hit of spec?.hits ?? []) {
      for (const name of Object.keys(hit.forms ?? {})) names.add(name);
      // A hit that exists only in a form names that form too, or it would never
      // be evaluated: Jayce's Thundering Blow is hammer-only and vanished.
      if (hit.onlyInForm) names.add(hit.onlyInForm);
    }
  }
  return [...names];
}

/** Gold spent on a build. */
export const buildGold = (unit) => unit.items.reduce((a, i) => a + (i.gold?.total ?? 0), 0);

/**
 * Full metric set for one build, which is what the optimizer scores against and
 * what `lol-dps metrics` prints.
 */
export function evaluateBuild(unit, target, opts = {}) {
  const duration = opts.duration ?? 10;
  const sim = simulate({
    unit, target, duration,
    rotation: opts.rotation ?? ['q', 'w', 'e', 'r'],
  });
  /*
   * A form is a state, not a per-ability choice. Shyvana in dragon form has a
   * dragon Q *and* a dragon E; the ceiling is the better of the two whole kits,
   * not the best of each ability taken separately. Every form is evaluated in
   * full and the strongest wins, so a mixed-form champion can never be scored.
   */
  const forms = formsOf(unit, registryOf(unit, opts));
  let form = null;
  if (forms.length) {
    let best = potentialDamage(unit, target, { ...opts, duration }).singleTarget;
    for (const candidate of forms) {
      const v = potentialDamage(unit, target, { ...opts, duration, form: candidate })
        .singleTarget;
      if (v > best) { best = v; form = candidate; }
    }
  }

  const potential = potentialDamage(unit, target, { ...opts, duration, form });
  /*
   * Survivability is a capability metric in the same sense as potential damage:
   * how much this build could absorb. It is therefore measured at the ceiling,
   * so an item whose defensive effect is conditional -- Cryptbloom's nova on a
   * takedown, Sterak's on dropping low -- counts toward it. Measured on the
   * realised unit those items contributed nothing anywhere, which is how
   * several came to be registered as survivability-only stubs that supplied no
   * survivability.
   */
  const surv = survivability(forContext(unit, { duration, ceiling: true }), target, opts);
  const profile = damageProfile(unit, target, { ...opts, duration });
  const gold = buildGold(unit);

  /*
   * Burst: one rotation with no cooldown repeats, the assassin-facing number.
   *
   * The unit is rebuilt for the shorter window rather than merely being asked
   * for a 3-second total. Ramping effects resolve in `onBuild`, against
   * `config.duration`, so a unit built for a ten-second fight has already
   * banked its full stack count -- Conqueror arrived at burst scoring with all
   * twelve stacks and won comparisons it should lose by construction, since a
   * three-second window is exactly the case it has not yet ramped in.
   */
  /*
   * Burst is single-target. It is the number for killing a priority target, so
   * counting a hydra cleaving the enemies beside them makes it mean something
   * else: on the multi-target total an attack damage build won burst on Ahri
   * and Veigar, and on the single-target figure ability power wins on both, by
   * a margin, which is what a burst mage is.
   */
  /*
   * The same ceiling, at the rate this champion actually attacks.
   *
   * `potentialDps` is the pure ceiling and stays that way: nothing lost, which
   * means ten unbroken seconds of auto-attacks for everyone. That is a fair
   * description of a ceiling and a useless thing to optimise against, because
   * at full uptime attack damage wins for every champion in the game. Searching
   * on it returned one identical build -- Runaan's, Botrk, Dominik's, Yun Tal,
   * Gunmetal Greaves -- for all twenty champions sampled, Veigar and Karthus
   * included.
   *
   * So the search scores this instead: everything still connects, AoE still
   * reaches its targets, but a mage is not credited with a marksman's time
   * spent attacking. Both numbers are reported, because the gap between them is
   * worth seeing.
   */
  const effective = potentialDamage(unit, target, {
    ...opts, duration, attackUptime: sim.attackUptime, form,
  });
  const burst = potentialDamage(unit, target, {
    ...opts, duration: 3, attackUptime: sim.attackUptime, form,
  });

  return {
    champion: unit.champion.name,
    patch: unit.dataset.patch,
    gold,
    items: unit.items.map((i) => i.name),
    runes: unit.runes.map((r) => r.name),
    stats: unit.stats.snapshot(),

    realisedDps: sim.dps,
    attackUptime: sim.attackUptime,
    attackUptimeReason: sim.attackUptimeReason,
    potentialDps: potential.perSecond,
    effectiveDps: effective.perSecond,
    effectiveSingleTargetDps: effective.singleTargetPerSecond,
    singleTargetDps: potential.singleTargetPerSecond,
    aoeMultiplier: potential.aoeMultiplier,
    /** How much of the ceiling the simulated rotation actually realises. */
    executionRatio: potential.perSecond > 0 ? sim.dps / potential.perSecond : 0,
    burstDamage: burst.singleTarget,

    damageProfile: profile,
    survivability: surv,

    dpsPerGold: gold > 0 ? (sim.dps / gold) * 1000 : 0,
    ehpPerGold: gold > 0 ? (surv.mixed / gold) * 1000 : 0,
    potentialPerGold: gold > 0 ? (potential.perSecond / gold) * 1000 : 0,

    breakdown: sim.breakdown,
    potentialBreakdown: potential.breakdown,
  };
}
