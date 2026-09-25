import { computeDamage, expectedDamage } from './damage.js';
import { attackUptimeFor } from './uptime.js';
import { stateActive } from '../content/schema.js';
import { tableCastTime } from './cast-time.js';

/** Riot's baseline windup, for the few records that state none. */
const DEFAULT_WINDUP = 0.3;

/** Whether a slot's damage rides attacks rather than casts. */
export const attackDriven = (spec) => !!(spec?.everyNthAttack || spec?.onHitWhileActive || spec?.armedByCasts);

/**
 * Combat simulator.
 *
 * A fixed 1/60s step, with attacks scheduled from the time they were due
 * rather than the step that reached them, so the step never accumulates into
 * lost attacks. Cooldowns and casts land on the step, which moves a cast by at
 * most a sixtieth of a second.
 *
 * Crit is evaluated as an expectation by default. For comparing builds that is
 * both what you want and strictly more informative than a sampled roll; pass
 * `mode: 'random'` when the question is about variance rather than the mean.
 */
export class Simulation {
  constructor({
    unit,
    target,
    duration = 10,
    rotation = ['q', 'w', 'e', 'r'],
    useAutoAttacks = true,
    mode = 'expected',
    rng = Math.random,
  }) {
    this.unit = unit;
    this.target = target;
    this.duration = duration;
    this.rotation = rotation;
    this.useAutoAttacks = useAutoAttacks;
    this.mode = mode;
    this.rng = rng;
    this.registry = unit.registry;
  }

  run() {
    const { unit, target } = this;
    target.reset();
    unit.state.buffs.clear();
    unit.state.counters.clear();
    unit.state.abilityCastTimes = [];
    /** Timed states an ability puts the champion in, as windows by name. */
    unit.state.stateWindows = {};

    /*
     * Auto-attack uptime spaces attacks out: a champion who spends most of a
     * fight casting or repositioning does not land the attack count their
     * attack speed implies. This shapes the realised number only; potential
     * damage keeps full uptime, because that metric is defined as the ceiling.
     */
    const { uptime, reason: uptimeReason } = attackUptimeFor(unit, target);

    const events = [];
    const gaps = [];
    const breakdown = new Map();
    const cooldowns = new Map();
    let total = 0;
    /** Attacks as on-hit counters see them, a double shot included. */
    let attackIndex = 0;
    /** Basic attacks begun, which is what the result reports. */
    let basicAttacks = 0;
    const castsMade = new Map();
    /** Current charges per slot, and when each next refills. */
    const charges = new Map();
    const nextRecharge = new Map();
    /*
     * Mana was not modelled at all: every ability was free, so a mage's damage
     * was limited only by cooldowns. It regenerates across the window too.
     */
    const usesMana = (unit.champion.resource ?? '').toLowerCase() === 'mana';
    let mana = usesMana ? unit.stats.totalOf('mana') : Infinity;
    const manaRegen = usesMana ? unit.stats.totalOf('manaRegen') : 0;
    /*
     * Read at the slot's rank the same way every other per-rank array is. Cost
     * arrays are the six-entry shape, and indexing them by rank charged every
     * cast the next rank's mana -- the bug `Unit.atRank` records fixing in the
     * cast budget, still live here.
     */
    const costOf = (slot) => (usesMana ? unit.atRank(unit.spell(slot)?.cost, slot) : 0);
    /*
     * Damage that lands after the cast: per-second ticks. The simulator dealt
     * one tick per cast while the ceiling counted every second of the burn, so
     * Cassiopeia's Miasma or Karthus's Defile realised a fifth of their own
     * ceiling and the gap read as missed skill shots.
     */
    const pendingTicks = [];
    /** The attack count when each slot was last cast, for attack-stacked abilities. */
    const castAtAttack = new Map();
    let time = 0;
    let nextAttack = 0;
    /*
     * When each cooldown-gated proc may land again, keyed by the damage's own
     * source. Per source rather than per item because one item emits both: a
     * hydra's Cleave is ungated and the Crescent beside it is not.
     */
    const procReady = new Map();
    /** When each gated attack proc may fire again on the current enemy (Staggering Blow). */
    const gateReady = new Map();
    /** Ability stacks toward a burst on the current enemy (Organic Deconstruction). */
    const abilityStacks = { n: 0, last: -Infinity };
    const procIsReady = (d, fallback, at) => {
      const icd = d.internalCooldown ?? 0;
      if (!(icd > 0)) return true;
      const key = `${d.source ?? fallback}|${d.type}`;
      const ready = procReady.get(key);
      if (ready !== undefined && at < ready - 1e-9) return false;
      procReady.set(key, at + icd);
      return true;
    };
    /*
     * A champion casts one ability at a time. Without this clock every ready
     * ability went off in the same instant: four casts at t=0 each pushed
     * `nextAttack` to t+0.25 rather than to t+1.0, so a full rotation cost a
     * quarter of the attack time it really costs, and `--rotation` could not
     * matter because nothing ever had to be chosen over anything else.
     */
    let busyUntil = 0;

    /*
     * Damage counts as the health it removes. Against a target that really
     * drains, a killing blow is credited up to the health that was left and
     * the rest is overkill; a kill then tells every effect, so per-target
     * state (a shred's stacks, a rune's cooldown reset) starts over on the
     * enemy that steps in.
     */
    const record = (source, amount, type) => {
      if (!(amount > 0)) return 0;
      const killsBefore = target.kills;
      const credited = target.takeDamage(amount, time);
      if (credited > 0) {
        const cur = breakdown.get(source) ?? { source, damage: 0, hits: 0, type };
        cur.damage += credited;
        cur.hits += 1;
        breakdown.set(source, cur);
        total += credited;
      }
      if (target.kills > killsBefore) {
        for (const e of unit.effects) e.onKill?.({ unit, target, time });
        // Per-enemy cooldowns and stacks belong to the enemy that died.
        for (const [slot] of gateReady) {
          if (abilitySpecs[slot]?.procGate?.perTargetCooldown !== undefined) gateReady.delete(slot);
        }
        abilityStacks.n = 0;
      }
      return credited;
    };
    /** The highest execute threshold in the build, and whose it is. */
    const executor = unit.effects.reduce(
      (best, e) => ((e.executeBelow ?? 0) > (best?.executeBelow ?? 0) ? e : best), null);

    /**
     * Pre-mitigation amplifiers contributed by every active effect.
     *
     * `type` and `source` must be passed: many amplifiers are scoped. Shadowflame
     * and Abyssal Mask raise magic damage only, while Spear of Shojin raises
     * ability damage but not attacks. Without these the scoped ones either
     * over-applied to every damage type or, when they branched on source,
     * silently returned nothing at all.
     */
    const collectAmps = (type, source) => {
      const amps = [];
      for (const e of unit.effects) {
        if (!e.amps) continue;
        amps.push(...(e.amps({ unit, target, time, type, source }) ?? []));
      }
      return amps;
    };

    const deal = ({
      amount, type, source, canCrit = false, critMultiplier,
    }) => {
      if (!(amount > 0)) return 0;
      const amps = collectAmps(type, source);
      const params = {
        amount, type, attacker: unit.stats, target, amps, critMultiplier,
      };
      let result;
      if (canCrit && this.mode === 'expected') {
        result = expectedDamage({ ...params, critChance: unit.stats.totalOf('critChance') });
      } else {
        const crit = canCrit && this.mode === 'random'
          ? this.rng() < unit.stats.totalOf('critChance')
          : false;
        result = computeDamage({ ...params, crit });
      }
      record(source, result.final, type);
      for (const e of unit.effects) e.onDamage?.({ unit, target, result, time, source });
      // Below the threshold, whatever health is left goes at once.
      if (executor && !target.immortal && target.hp > 0
        && target.hp < target.maxHealth * executor.executeBelow) {
        record(`${executor.name} (execute)`, target.hp, 'true');
      }
      return result.final;
    };

    /* ----------------------------------------------------------- abilities */

    const abilitySpecs = {};
    for (const slot of ['p', 'q', 'w', 'e', 'r']) {
      abilitySpecs[slot] = this.registry?.abilitySpec(unit.champion.alias, slot) ?? null;
    }

    /*
     * A proc armed by casting rather than counted off attacks. Lucian's
     * Lightslinger turns the first attack after any ability into a double
     * shot; Taric's Bravado empowers the next two; Sona's Power Chord arms on
     * every third cast; Mel's casts stack missiles her next attack fires all
     * at once. Each arming adds `charges`, up to `maxCharges`, spent one an
     * attack or all together (`consumeAll`), and waits `expiresFrom` seconds.
     * Numbers or data value names, read from the armed slot's spell.
     */
    const armedSlot = Object.keys(abilitySpecs)
      .find((slot) => abilitySpecs[slot]?.armedByCasts && unit.isLearned(slot));
    const arming = armedSlot ? abilitySpecs[armedSlot].armedByCasts : null;
    const armedFor = arming ? unit.specNumber(armedSlot, arming.expiresFrom, Infinity) : 0;
    const armCharges = arming ? unit.specNumber(armedSlot, arming.charges, 1) : 1;
    const armMax = arming ? unit.specNumber(armedSlot, arming.maxCharges, armCharges) : 0;
    const armEvery = arming ? unit.specNumber(armedSlot, arming.everyNthCast, 1) : 1;
    /** The armed charges, live until `armedUntil`, and casts counted toward the next. */
    let armedUntil = -Infinity;
    let armedCharges = 0;
    let armCasts = 0;
    const armedLive = () => armedCharges > 0 && armedUntil >= time;
    /*
     * Weaving: a player does not cast into a charge they have not spent, since
     * the second cast would arm nothing. Without attacks there is nothing to
     * spend it on, so nothing is held.
     */
    const holdForWeave = () => !!arming?.weave && this.useAutoAttacks && armedLive();

    /** Every Nth basic spell cast twice, where a passive says so. */
    const echoEvery = unit.specNumber('p', abilitySpecs.p?.echoEveryNthCast, 0);
    let basicCasts = 0;

    /*
     * A passive that bursts after enough ability hits on one enemy (Vel'Koz's
     * Organic Deconstruction at three), stacks lapsing after `expiresFrom`.
     */
    const stackSlot = Object.keys(abilitySpecs)
      .find((slot) => abilitySpecs[slot]?.stackedByAbilities && unit.isLearned(slot));
    const stacking = stackSlot ? abilitySpecs[stackSlot].stackedByAbilities : null;
    const stackCount = stacking ? unit.specNumber(stackSlot, stacking.count, 3) : 0;
    const stackFor = stacking ? unit.specNumber(stackSlot, stacking.expiresFrom, Infinity) : 0;

    /** Attack-triggered ability procs (Vayne W, Jax R, Yi passive, Headshot, Lightslinger). */
    const attackTriggers = [];
    for (const [slot, spec] of Object.entries(abilitySpecs)) {
      if (!spec || !unit.isLearned(slot)) continue;
      if (attackDriven(spec)) {
        for (const hit of spec.hits ?? []) {
          /*
           * One slot can hold both kinds. Shyvana's Q is a passive that rides
           * every attack and an active worth two strikes per cast; firing the
           * active on all nine attacks in a window put her realised damage
           * above her own ceiling. A form-only hit is skipped outright, since
           * the simulation has no notion of being transformed.
           */
          if (hit.onAttack === false || hit.onlyInForm) continue;
          const every = spec.everyNthAttack ?? 1;
          /*
           * A true on-hit effect -- one Runaan's bolts carry -- is also one
           * Guinsoo's Phantom Hit applies again. Kog'Maw's, Varus' and Yunara's
           * on-hit damage were landing once while Nashor's beside them landed
           * twice.
           */
          const onHit = every === 1 && !!spec.propagatesOnHit;
          attackTriggers.push({ slot, hit, every, onHit, armed: !!spec.armedByCasts, gate: spec.procGate ?? null });
        }
      }
    }

    /**
     * A hit's value, whether Riot ships it as a calculation or a data value,
     * read from the spell it names with `from` when that is another slot's.
     */
    const hitValue = (slot, hit) => {
      const v = hit.dataValue
        ? unit.abilityDataValueDamage(hit.from ?? slot, hit.dataValue, { target, percentOf: hit.percentOf })
        : unit.abilityDamage(hit.from ?? slot, hit.calc, {
          target, percentOf: hit.percentOf, maxCalc: hit.maxCalc, lerpBy: hit.lerpBy,
          alternatives: hit.alternatives,
        });
      return v == null ? v : v * unit.hitScale(slot, hit);
    };
    /** Whether a hit exists in the state the champion is in right now. */
    const hitLive = (hit, attack = false) => (!hit.onlyInState || stateActive(unit, hit.onlyInState, time, { attack }))
      && (!hit.notInState || !stateActive(unit, hit.notInState, time, { attack }));
    /** Cooldown cuts due when a state ends. */
    const stateExits = [];
    const cutCooldowns = (cuts, from, at) => {
      for (const [target, key] of Object.entries(cuts ?? {})) {
        const fraction = unit.atRank(unit.spell(from)?.dataValues?.[key], from);
        const ready = cooldowns.get(target);
        if (!(fraction > 0) || ready === undefined || !(ready > at)) continue;
        cooldowns.set(target, at + (ready - at) * (1 - fraction));
      }
    };

    /*
     * Cast times Riot ships as data values rather than `spellCastTime`, most
     * of them shrinking with bonus attack speed -- see `content/cast-times.js`.
     */
    const castTimeOf = (slot, spell) => tableCastTime(unit, slot, (name) => stateActive(unit, name, time))
      ?? spell?.castTime ?? 0;

    const castAbility = (slot) => {
      const spec = abilitySpecs[slot];
      /*
       * A slot that deals nothing itself is still cast when it changes state,
       * or for what the cast does: Lucian's dash resets his attack and arms a
       * double shot.
       */
      if (!spec || (!(spec.hits ?? []).length && !spec.entersState && !spec.resetsAttack)) return false;
      // No point in the ability yet, so it cannot be cast at all.
      if (!unit.isLearned(slot)) return false;
      /*
       * Attack-driven, unless the slot also carries cast-driven hits -- then it
       * is cast for those alone, and the attack-driven half rides attacks as
       * usual.
       */
      const castHits = (spec.hits ?? []).filter((h) => h.onAttack === false && !h.onlyInForm);
      // An attack-driven slot is cast for its cast hits, or to enter its buff.
      // A proc armed by its own slot's cast (Kindred's Mounting Dread) is cast for that.
      const armsItself = !!spec.armedByCasts?.fromSlots?.includes(slot);
      if (attackDriven(spec) && !castHits.length && !spec.entersState && !armsItself) return false;
      // Still mid-cast: this is what makes rotation priority mean anything.
      if (time < busyUntil) return false;
      if (holdForWeave()) return false;
      /*
       * An ability whose power is stacked by attacks is cast once they are
       * there: Gwen's Snip Snip! at four stacks, which the ceiling assumes.
       * Firing it before the first attack gave her a four-stack Q at t=0.
       */
      const stackedBy = unit.specNumber(slot, spec.stackedByAttacks, 0);
      if (stackedBy > 0 && attackIndex - (castAtAttack.get(slot) ?? 0) < stackedBy) return false;
      // Nor while its own state still runs: the count restarts when it ends.
      if (stackedBy > 0 && spec.entersState && stateActive(unit, spec.entersState.name, time)) return false;
      /*
       * A kit may ask to hold a cast for something its attacks are building:
       * Varus fires Piercing Arrow into three Blight stacks, not into none.
       * Only while he is attacking, or nothing would ever build them.
       */
      if (this.useAutoAttacks && unit.effects.some((e) => e.holdCast?.({ unit, slot, time }))) return false;
      const ready = cooldowns.get(slot) ?? 0;
      if (time < ready) return false;

      const spell = unit.spell(slot);

      /*
       * Resource limits, which the cooldown map does not express. An ability
       * whose published cooldown is a cast lockout (Rengar, Teemo's traps) is
       * gated by ferocity or charges this model does not track, so it is cast
       * once; a costed ability is limited by the mana actually available.
       */
      /*
       * Charges. Several abilities express their real rate as ammo rather than
       * as a cooldown -- Rengar's are one charge recharging every 4.5 seconds
       * while their published cooldown is 0.25 -- so reading the cooldown alone
       * let them cast on every step.
       */
      const ammo = unit.ammoOf(slot);
      if (ammo && (charges.get(slot) ?? ammo.max) < 1) return false;
      if (unit.isResourceGated(slot) && castsMade.get(slot)) return false;
      // Gated by something the model does not track (Samira's S rating): at most this many a fight.
      if (spec.castLimit > 0 && (castsMade.get(slot) ?? 0) >= spec.castLimit) return false;
      const cost = costOf(slot);
      // Every check before anything is spent: a cast refused for mana used to cost a charge.
      if (cost > 0 && mana < cost) return false;
      if (ammo) {
        charges.set(slot, (charges.get(slot) ?? ammo.max) - 1);
        // Start the recharge clock at the moment the charge is spent.
        if (ammo.recharge > 0 && !nextRecharge.has(slot)) {
          nextRecharge.set(slot, time + ammo.recharge);
        }
      }
      if (unit.isResourceGated(slot)) {
        gaps.push(`${slot.toUpperCase()} is gated by a resource this model does not `
          + `track (published cooldown ${unit.cooldownOf(slot).toFixed(2)}s); cast once`);
      }
      if (cost > 0) mana -= cost;
      castsMade.set(slot, (castsMade.get(slot) ?? 0) + 1);
      castAtAttack.set(slot, attackIndex);

      const label = `${slot.toUpperCase()} ${spell?.name ?? ''}`.trim();
      let dealtThisCast = false;
      /*
       * Seraphine's Stage Presence: every Nth basic spell is cast twice. The
       * echo repeats the cast's damage.
       */
      let echoes = 1;
      if (echoEvery > 0 && ['q', 'w', 'e'].includes(slot)) {
        basicCasts += 1;
        if (basicCasts % echoEvery === 0) echoes = 2;
      }
      const firing = (attackDriven(spec) ? castHits : spec.hits)
        .filter(hitLive);
      const sustained = firing.some((h) => h.perSecondFor === Infinity);
      for (const hit of firing) {
        if (hit.onlyInForm) continue;
        const value = hitValue(slot, hit);
        if (value === null || !(value > 0)) continue;
        const source = hit.label ?? label;
        const parts = unit.hitParts(hit.from ?? slot, hit);
        // Its own critical figure where Riot ships one, as the ceiling reads it.
        const critMultiplier = hit.canCrit ? unit.critMultiplierOf(slot, hit) ?? undefined : undefined;
        if (hit.perSecondFor) {
          /*
           * Once a second for its duration, clamped to the window; the last
           * tick is partial when the duration is. A toggle runs to the end.
           */
          // A delayed stretch (Glacial Storm once formed) starts later; the ceiling shifts it the same way.
          const start = time + unit.hitDelay(hit.from ?? slot, hit);
          const span = Math.max(0, Math.min(hit.perSecondFor, this.duration - start));
          for (let k = 1; k - 1 < span - 1e-9; k++) {
            for (const part of parts) {
              pendingTicks.push({
                at: start + Math.min(k, span),
                amount: value * part.share * Math.min(1, span - (k - 1)),
                type: part.type, source, canCrit: hit.canCrit, critMultiplier,
              });
            }
          }
          dealtThisCast = true;
          continue;
        }
        const instances = unit.hitInstances(slot, hit) * echoes;
        const delay = unit.hitDelay(hit.from ?? slot, hit);
        if (delay > 0) {
          // A recast: it lands later, if the window still holds it.
          if (time + delay <= this.duration + 1e-9) {
            for (let i = 0; i < instances; i++) {
              for (const part of parts) {
                pendingTicks.push({
                  at: time + delay, amount: value * part.share, type: part.type, source, canCrit: hit.canCrit, critMultiplier,
                });
              }
            }
            dealtThisCast = true;
          }
          continue;
        }
        for (let i = 0; i < instances; i++) {
          for (const part of parts) {
            if (deal({ amount: value * part.share, type: part.type, source, canCrit: hit.canCrit, critMultiplier }) > 0) {
              dealtThisCast = true;
            }
          }
        }
        /*
         * On-hit at a declared strength for the cast as a whole, applied once
         * and scaled so a per-attack counter (Kraken's third hit) is not
         * advanced by every dagger. Otherwise once, in full.
         */
        const applications = unit.onHitApplications(slot, hit);
        if (applications > 0) applyOnHit(1, applications);
        else if (hit.appliesOnHit) applyOnHit(onHitMultiplier());
      }
      // Stacking effects that count damaging casts (Spear of Shojin) read this.
      if (dealtThisCast) unit.state.abilityCastTimes.push(time);
      if (dealtThisCast) refundGates();

      if (dealtThisCast && stacking) {
        if (time - abilityStacks.last > stackFor) abilityStacks.n = 0;
        abilityStacks.n += 1;
        abilityStacks.last = time;
        if (abilityStacks.n >= stackCount) {
          abilityStacks.n = 0;
          const pSpell = unit.spell(stackSlot);
          for (const hit of abilitySpecs[stackSlot].hits ?? []) {
            const value = hitValue(stackSlot, hit);
            if (!(value > 0)) continue;
            for (const part of unit.hitParts(stackSlot, hit)) {
              deal({
                amount: value * part.share, type: part.type, canCrit: hit.canCrit,
                source: hit.label ?? `${stackSlot.toUpperCase()} ${pSpell?.name ?? ''}`.trim(),
              });
            }
          }
        }
      }

      /*
       * Effects that trigger on an ability damaging a champion -- Luden's Echo,
       * Liandry's burn, Malignance, Stormsurge's Squall, Arcane Comet, Scorch.
       * The hook had no call site, so none of them fired here or in the
       * potential-damage path.
       */
      if (dealtThisCast) {
        for (const e of unit.effects) {
          if (!e.onAbilityHit) continue;
          const out = e.onAbilityHit({ unit, target, time, source: label }) ?? [];
          for (const d of out) {
            if (!procIsReady(d, e.name, time)) continue;
            deal({ ...d, source: d.source ?? e.name });
          }
        }
      }
      /*
       * Casting occupies the champion: an ability's cast time blocks
       * auto-attacks until it completes. Riot publishes `spellCastTime` for 448
       * of 692 abilities, so this is derived rather than assumed. Without it a
       * champion cast and attacked in the same instant, for free.
       */
      const castTime = castTimeOf(slot, spell);
      if (castTime > 0) {
        busyUntil = time + castTime;
        nextAttack = Math.max(nextAttack, busyUntil);
      }
      // An attack reset: the next attack may follow the cast straight away.
      if (spec.resetsAttack) nextAttack = Math.max(time, busyUntil);
      // A cast arms the charge (every Nth cast, for some), waiting from the moment it ends.
      if (arming && (!arming.fromSlots || arming.fromSlots.includes(slot))) {
        if (armedUntil < time) armedCharges = 0;
        armCasts += 1;
        if (armCasts % armEvery === 0) {
          armedCharges = Math.min(armMax, armedCharges + (arming.chargesBySlot?.[slot] ?? armCharges));
          armedUntil = Math.max(time, busyUntil) + armedFor;
        }
      }

      // `slot` matters: Sheen arms on any cast, but Fiendhunter's Opening
      // Barrage arms only on the ultimate.
      for (const e of unit.effects) e.onAbilityCast?.({ unit, target, time, slot });
      /*
       * An ability with no usable cooldown must never be spammable. Riot leaves
       * some cooldowns at zero (toggles, chained casts, resource-gated
       * abilities), and treating that as "ready again immediately" let one
       * ability cast on every simulation step -- Yunara's W landed 1800 times
       * in ten seconds and produced a 29,000 DPS figure. Cast it once instead
       * and record the gap.
       */
      const cd = unit.cooldownOf(slot);
      if (sustained) {
        // A toggle is switched on once and then runs; its cooldown is a lockout.
        cooldowns.set(slot, Infinity);
      } else if (cd > 0) {
        cooldowns.set(slot, time + cd);
      } else {
        cooldowns.set(slot, Infinity);
        gaps.push(`${slot.toUpperCase()} has no cooldown in Riot data; cast once`);
      }
      /*
       * After the cooldown is set, so a state can cut its own slot's cooldown
       * too: Gwen's Skip 'n Slash refunds most of itself on its first hit.
       */
      /*
       * A state the cast puts the champion in -- Yunara's Transcendent State --
       * for a duration Riot publishes, cutting other abilities' cooldowns as it
       * starts and again as it ends.
       */
      if (spec.entersState) {
        const st = spec.entersState;
        const length = unit.specNumber(slot, st.durationFrom, 0);
        if (length > 0) {
          (unit.state.stateWindows[st.name] ??= []).push([time, time + length]);
          cutCooldowns(st.cutCooldowns, slot, time);
          stateExits.push({ at: time + length, cuts: st.cutCooldowns, from: slot });
        }
      }
      events.push({ time, kind: 'ability', slot, label });
      return true;
    };

    /*
     * A gate that comes back sooner with every hit (Aatrox's Deathbringer
     * Stance, `refundPerHit` seconds per attack or ability that lands).
     */
    const refundGates = () => {
      for (const [slot, ready] of gateReady) {
        const cut = unit.specNumber(slot, abilitySpecs[slot]?.procGate?.refundPerHit, 0);
        if (cut > 0 && ready > time) gateReady.set(slot, Math.max(time, ready - cut));
      }
    };

    /*
     * Cooldowns an attack-driven proc refunds as it lands: each Lightslinger
     * shot on a champion takes two seconds off Relentless Pursuit.
     */
    const refundFrom = (fromSlot) => {
      for (const [slot, spec] of Object.entries(abilitySpecs)) {
        if (spec?.refundedBy?.slot !== fromSlot) continue;
        const cut = unit.atRank(unit.spell(slot)?.dataValues?.[spec.refundedBy.dataValue], slot);
        const ready = cooldowns.get(slot);
        if (!(cut > 0) || ready === undefined || !(ready > time)) continue;
        cooldowns.set(slot, Math.max(time, ready - cut));
      }
    };

    /* ------------------------------------------------------------- on-hit */

    /*
     * Guinsoo's "applies On-Hit effects twice", or Dusk and Dawn's extra
     * application. Asked once per attack: Dusk and Dawn's is spent by asking.
     */
    const onHitMultiplier = () => {
      let multiplier = 1;
      for (const e of unit.effects) {
        if (e.onHitMultiplier) {
          multiplier = Math.max(multiplier, e.onHitMultiplier({ unit, target, attackIndex, time }));
        }
      }
      return multiplier;
    };

    const applyOnHit = (multiplier, scale = 1) => {
      // The multiplier covers genuine item on-hit effects. Rune procs such as
      // Press the Attack are on-*attack* triggers, not on-hit effects, so they
      // are deliberately excluded.
      for (const e of unit.effects) {
        if (!e.onHit) continue;
        // Item on-hit effects, and kit effects that declare themselves on-hit.
        const repeats = e.source?.startsWith('item:') || e.isOnHit ? multiplier : 1;
        const instances = e.onHit({ unit, target, time, attackIndex }) ?? [];
        for (const d of instances) {
          // Damage that lands on other enemies only. This simulation has one
          // target, so a bolt fired at an additional enemy reaches nobody.
          if (d.extraTargetsOnly) continue;
          const reps = d.repeatsOnHit === false ? 1 : repeats;
          for (let i = 0; i < reps; i++) {
            if (!procIsReady(d, e.name, time)) break;
            deal({ ...d, amount: d.amount * scale, source: d.source ?? e.name });
          }
        }
      }
    };

    const autoAttack = () => {
      attackIndex += 1;
      basicAttacks += 1;
      const label = 'Auto Attack';
      // Most attacks are wholly physical; a few champions convert part of every
      // attack to another type (Yone's MagicDamageSplit), which changes which
      // resistance applies to that share.
      for (const part of unit.autoAttackSplit()) {
        deal({
          amount: (unit.autoAttackDamage({ time }) + unit.attackDamageBonusAt({ target, time })) * part.share,
          type: part.type,
          source: label,
          canCrit: true,
          critMultiplier: unit.attackCritMultiplier({ time }),
        });
      }
      const multiplier = onHitMultiplier();
      applyOnHit(multiplier);

      // Attack-triggered ability procs.
      const armedNow = armedLive();
      // One charge an attack, or all of them at once (Mel's stacked missiles).
      const armedShots = armedNow ? (arming.consumeAll ? armedCharges : 1) : 0;
      let armedFired = false;
      let armedOnHit = false;
      const gatesFired = new Set();
      for (const t of attackTriggers) {
        if (t.armed ? !armedNow : attackIndex % t.every !== 0) continue;
        // A timed buff's on-hit lands only while the buff is up.
        if (!hitLive(t.hit, true)) continue;
        /*
         * A gated proc: once per `perTargetCooldown` on this enemy (Nautilus's
         * Staggering Blow), and only below `belowHealth` of its health (Zed's
         * Contempt for the Weak).
         */
        if (t.gate) {
          if (time < (gateReady.get(t.slot) ?? -Infinity) - 1e-9) continue;
          const below = unit.specNumber(t.slot, t.gate.belowHealth, null);
          if (below !== null && !(target.maxHealth > 0 && target.currentHealth / target.maxHealth < below)) continue;
          gatesFired.add(t.slot);
        }
        const value = hitValue(t.slot, t.hit);
        if (value === null) continue;
        const spell = unit.spell(t.slot);
        const repeats = t.armed ? armedShots : (t.onHit ? multiplier : 1);
        const critMultiplier = unit.critMultiplierOf(t.slot, t.hit) ?? undefined;
        for (let i = 0; i < repeats; i++) {
          for (const part of unit.hitParts(t.slot, t.hit)) {
            deal({
              amount: value * part.share,
              type: part.type,
              source: t.hit.label ?? `${t.slot.toUpperCase()} ${spell?.name ?? ''}`.trim(),
              canCrit: t.hit.canCrit,
              critMultiplier,
            });
          }
        }
        if (t.armed) {
          armedFired = true;
          armedOnHit ||= !!t.hit.appliesOnHit;
        }
      }
      for (const slot of gatesFired) {
        gateReady.set(slot, time + unit.gateCooldown(slot, abilitySpecs[slot].procGate));
      }
      refundGates();
      if (armedFired) {
        armedCharges -= armedShots;
        if (armedCharges <= 0) armedUntil = -Infinity;
        refundFrom(armedSlot);
        /*
         * The second shot is an attack of its own to anything that counts
         * attacks -- Kraken Slayer's third hit, Guinsoo's third -- and carries
         * its own on-hit. It declared `appliesOnHit` and never applied it,
         * because attack triggers had no call to make.
         */
        if (armedOnHit && arming.extraShot) {
          attackIndex += 1;
          applyOnHit(onHitMultiplier());
        }
      }
      /*
       * Attacks that refund ability cooldowns (Navori Flickerblade). Applied
       * to the live cooldown map so the next cast genuinely comes sooner,
       * rather than being approximated as extra ability haste.
       */
      for (const e of unit.effects) {
        if (!e.cooldownReductionOnHit) continue;
        const frac = e.cooldownReductionOnHit({ unit, target, time, attackIndex });
        if (!(frac > 0)) continue;
        for (const [slot, ready] of cooldowns) {
          if (slot === 'r') continue; // basic abilities only
          const remaining = ready - time;
          if (remaining > 0) cooldowns.set(slot, time + remaining * (1 - frac));
        }
      }

      events.push({ time, kind: 'attack', index: basicAttacks });
    };

    /* --------------------------------------------------------------- loop */

    const step = 1 / 60;
    while (time < this.duration && !target.isDead()) {
      // Abilities are cast greedily in rotation priority order.
      for (const slot of this.rotation) castAbility(slot);

      if (this.useAutoAttacks && time >= nextAttack) {
        /*
         * The attack was due at `nextAttack`; the loop reaches it up to one step
         * late. Scheduling the next one from the step time instead of the due
         * time lost that sliver on every attack, so a 1.7 attack speed build
         * landed sixteen attacks in ten seconds instead of seventeen.
         */
        const dueAt = nextAttack;
        autoAttack();
        /*
         * Windowed attack-speed buffs -- Fiendhunter's Opening Barrage, Hail of
         * Blades -- speed up a handful of attacks rather than the whole fight.
         * Adding them to the stat block instead made them permanent, which for
         * a three-attack window on a forty-five second cooldown overstates them
         * by an order of magnitude.
         */
        const gap = unit.attackGapAt({ target, time, attackIndex });
        const interval = Number.isFinite(gap) ? gap : unit.attackInterval();
        nextAttack = dueAt + interval / Math.max(0.01, uptime);
        /*
         * Nothing is cast during the windup: in the game a cast there cancels
         * the attack. `windupTime` was written and never called, so every cast
         * could land in the same instant an attack began and both counted.
         * The windup is the champion's share of this attack's own gap, so a
         * buffed attack has the shorter one.
         */
        busyUntil = Math.max(busyUntil, dueAt + interval * (unit.champion.attackWindup ?? DEFAULT_WINDUP));
      }

      // States that have ended cut their cooldowns once more.
      for (let i = stateExits.length - 1; i >= 0; i--) {
        if (stateExits[i].at > time + 1e-9) continue;
        const x = stateExits.splice(i, 1)[0];
        cutCooldowns(x.cuts, x.from, time);
        /*
         * Stacks for an attack-stacked ability do not build while its own state
         * runs (Ashe gains no Focus during Ranger's Focus): count from the end.
         */
        if (abilitySpecs[x.from]?.stackedByAttacks) castAtAttack.set(x.from, attackIndex);
      }

      // Per-second ticks that have come due.
      for (let i = pendingTicks.length - 1; i >= 0; i--) {
        const t = pendingTicks[i];
        if (t.at > time + 1e-9) continue;
        pendingTicks.splice(i, 1);
        deal(t);
      }

      /*
       * Periodic effects: damage auras (Sunfire) and damage-over-time burns
       * (Blackfire). A tick hook may return damage instances, which are dealt
       * like any other source so they appear in the breakdown by name.
       */
      for (const e of unit.effects) {
        const ticked = e.tick?.({ unit, target, time }, step);
        for (const d of ticked ?? []) deal({ ...d, source: d.source ?? e.name });
      }
      // Refill ability charges as their recharge timers come due.
      for (const slot of ['q', 'w', 'e', 'r']) {
        const a = unit.ammoOf(slot);
        if (!a || !(a.recharge > 0)) continue;
        const have = charges.get(slot) ?? a.max;
        if (have >= a.max) { nextRecharge.delete(slot); continue; }
        const due = nextRecharge.get(slot);
        if (due === undefined) { nextRecharge.set(slot, time + a.recharge); continue; }
        if (time < due) continue;
        const now = Math.min(a.max, have + 1);
        charges.set(slot, now);
        if (now < a.max) nextRecharge.set(slot, time + a.recharge);
        else nextRecharge.delete(slot);
      }
      if (manaRegen > 0) mana += manaRegen * step;
      time += step;
    }
    // A tick due on the window's last instant still belongs to it.
    if (!target.isDead()) {
      for (const t of pendingTicks) if (t.at <= this.duration + 1e-9) deal(t);
    }

    const elapsed = Math.min(time, this.duration);
    const rows = [...breakdown.values()].sort((a, b) => b.damage - a.damage);

    return {
      champion: unit.champion.name,
      patch: unit.dataset.patch,
      duration: elapsed,
      totalDamage: total,
      dps: elapsed > 0 ? total / elapsed : 0,
      attacks: basicAttacks,
      killed: target.kills > 0,
      kills: target.kills,
      /** Time to take the first health bar from full to zero. */
      timeToKill: target.killTimes[0] ?? null,
      breakdown: rows.map((r) => ({
        ...r,
        share: total > 0 ? r.damage / total : 0,
      })),
      target: target.snapshot(),
      stats: unit.stats.snapshot(),
      attackUptime: uptime,
      attackUptimeReason: uptimeReason,
      gaps: [...new Set(gaps)],
      events,
    };
  }
}

/** Convenience: run a sim and return just the summary numbers. */
export function simulate(opts) {
  return new Simulation(opts).run();
}
