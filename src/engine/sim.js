import { computeDamage, expectedDamage } from './damage.js';
import { attackUptimeFor } from './uptime.js';
import { ENGINE_ASSUMPTIONS } from './constants.js';

/**
 * Combat simulator.
 *
 * Event-driven over continuous time rather than fixed ticks, so attack speed
 * breakpoints, windup and cooldowns land on their true timestamps instead of
 * being rounded into a step.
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
    let attackIndex = 0;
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
    const costOf = (slot) => {
      if (!usesMana) return 0;
      const sp = unit.spell(slot);
      if (!sp?.cost?.length) return 0;
      return sp.cost[Math.min(sp.cost.length - 1, unit.ranks?.[slot] ?? 1)] ?? 0;
    };
    let time = 0;
    let nextAttack = 0;
    /*
     * When each cooldown-gated proc may land again, keyed by the damage's own
     * source. Per source rather than per item because one item emits both: a
     * hydra's Cleave is ungated and the Crescent beside it is not.
     */
    const procReady = new Map();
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

    const record = (source, amount, type) => {
      if (!(amount > 0)) return;
      const cur = breakdown.get(source) ?? { source, damage: 0, hits: 0, type };
      cur.damage += amount;
      cur.hits += 1;
      breakdown.set(source, cur);
      total += amount;
      target.takeDamage(amount);
    };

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

    const deal = ({ amount, type, source, canCrit = false }) => {
      if (!(amount > 0)) return 0;
      const amps = collectAmps(type, source);
      const params = {
        amount, type, attacker: unit.stats, target, amps,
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
      return result.final;
    };

    /* ----------------------------------------------------------- abilities */

    const abilitySpecs = {};
    for (const slot of ['p', 'q', 'w', 'e', 'r']) {
      abilitySpecs[slot] = this.registry?.abilitySpec(unit.champion.alias, slot) ?? null;
    }

    /** Attack-triggered ability procs (Vayne W, Jax R, Yi passive, Headshot). */
    const attackTriggers = [];
    for (const [slot, spec] of Object.entries(abilitySpecs)) {
      if (!spec) continue;
      if (spec.everyNthAttack || spec.onHitWhileActive) {
        for (const hit of spec.hits ?? []) {
          /*
           * One slot can hold both kinds. Shyvana's Q is a passive that rides
           * every attack and an active worth two strikes per cast; firing the
           * active on all nine attacks in a window put her realised damage
           * above her own ceiling. A form-only hit is skipped outright, since
           * the simulation has no notion of being transformed.
           */
          if (hit.onAttack === false || hit.onlyInForm) continue;
          attackTriggers.push({ slot, hit, every: spec.everyNthAttack ?? 1 });
        }
      }
    }

    const castAbility = (slot) => {
      const spec = abilitySpecs[slot];
      if (!spec || !(spec.hits ?? []).length) return false;
      /*
       * Attack-driven, unless the slot also carries cast-driven hits -- then it
       * is cast for those alone, and the attack-driven half rides attacks as
       * usual.
       */
      const castHits = (spec.hits ?? []).filter((h) => h.onAttack === false && !h.onlyInForm);
      if ((spec.everyNthAttack || spec.onHitWhileActive) && !castHits.length) return false;
      // Still mid-cast: this is what makes rotation priority mean anything.
      if (time < busyUntil) return false;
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
      if (ammo) {
        const have = charges.get(slot) ?? ammo.max;
        if (have < 1) return false;
        charges.set(slot, have - 1);
        // Start the recharge clock at the moment the charge is spent.
        if (ammo.recharge > 0 && !nextRecharge.has(slot)) {
          nextRecharge.set(slot, time + ammo.recharge);
        }
      }

      if (unit.isResourceGated(slot)) {
        if (castsMade.get(slot)) return false;
        gaps.push(`${slot.toUpperCase()} is gated by a resource this model does not `
          + `track (published cooldown ${unit.cooldownOf(slot).toFixed(2)}s); cast once`);
      }
      const cost = costOf(slot);
      if (cost > 0) {
        if (mana < cost) return false;
        mana -= cost;
      }
      castsMade.set(slot, (castsMade.get(slot) ?? 0) + 1);

      const label = `${slot.toUpperCase()} ${spell?.name ?? ''}`.trim();
      let dealtThisCast = false;
      const firing = (spec.everyNthAttack || spec.onHitWhileActive) ? castHits : spec.hits;
      for (const hit of firing) {
        if (hit.onlyInForm) continue;
        const value = unit.abilityDamage(slot, hit.calc, { target, percentOf: hit.percentOf, maxCalc: hit.maxCalc, lerpBy: hit.lerpBy, alternatives: hit.alternatives });
        if (value === null) continue;
        const instances = hit.instances ?? 1;
        for (let i = 0; i < instances; i++) {
          if (deal({ amount: value, type: hit.type, source: label, canCrit: hit.canCrit }) > 0) {
            dealtThisCast = true;
          }
        }
        if (hit.appliesOnHit) applyOnHit();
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
      const castTime = spell?.castTime ?? 0;
      if (castTime > 0) {
        busyUntil = time + castTime;
        nextAttack = Math.max(nextAttack, busyUntil);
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
      if (cd > 0) {
        cooldowns.set(slot, time + cd);
      } else {
        cooldowns.set(slot, Infinity);
        gaps.push(`${slot.toUpperCase()} has no cooldown in Riot data; cast once`);
      }
      events.push({ time, kind: 'ability', slot, label });
      return true;
    };

    /* ------------------------------------------------------------- on-hit */

    const applyOnHit = () => {
      // Guinsoo's "applies On-Hit effects twice" multiplies genuine item on-hit
      // effects. Rune procs such as Press the Attack are on-*attack* triggers,
      // not on-hit effects, so they are deliberately excluded.
      let multiplier = 1;
      for (const e of unit.effects) {
        if (e.onHitMultiplier) {
          multiplier = Math.max(multiplier, e.onHitMultiplier({ unit, target, attackIndex, time }));
        }
      }
      for (const e of unit.effects) {
        if (!e.onHit) continue;
        const repeats = e.source?.startsWith('item:') ? multiplier : 1;
        const instances = e.onHit({ unit, target, time, attackIndex }) ?? [];
        for (const d of instances) {
          // Damage that lands on other enemies only. This simulation has one
          // target, so a bolt fired at an additional enemy reaches nobody.
          if (d.extraTargetsOnly) continue;
          for (let i = 0; i < repeats; i++) {
            if (!procIsReady(d, e.name, time)) break;
            deal({ ...d, source: d.source ?? e.name });
          }
        }
      }
    };

    const autoAttack = () => {
      attackIndex += 1;
      const label = 'Auto Attack';
      // Most attacks are wholly physical; a few champions convert part of every
      // attack to another type (Yone's MagicDamageSplit), which changes which
      // resistance applies to that share.
      for (const part of unit.autoAttackSplit()) {
        deal({
          amount: unit.autoAttackDamage() * part.share,
          type: part.type,
          source: label,
          canCrit: true,
        });
      }
      applyOnHit();

      // Attack-triggered ability procs.
      for (const t of attackTriggers) {
        if (attackIndex % t.every !== 0) continue;
        const value = unit.abilityDamage(t.slot, t.hit.calc, { target, percentOf: t.hit.percentOf, maxCalc: t.hit.maxCalc, lerpBy: t.hit.lerpBy, alternatives: t.hit.alternatives });
        if (value === null) continue;
        const spell = unit.spell(t.slot);
        deal({
          amount: value,
          type: t.hit.type,
          source: `${t.slot.toUpperCase()} ${spell?.name ?? ''}`.trim(),
          canCrit: t.hit.canCrit,
        });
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

      events.push({ time, kind: 'attack', index: attackIndex });
    };

    /* --------------------------------------------------------------- loop */

    const step = 1 / 60;
    while (time < this.duration && !target.isDead()) {
      // Abilities are cast greedily in rotation priority order.
      for (const slot of this.rotation) castAbility(slot);

      if (this.useAutoAttacks && time >= nextAttack) {
        autoAttack();
        /*
         * Windowed attack-speed buffs -- Fiendhunter's Opening Barrage, Hail of
         * Blades -- speed up a handful of attacks rather than the whole fight.
         * Adding them to the stat block instead made them permanent, which for
         * a three-attack window on a forty-five second cooldown overstates them
         * by an order of magnitude.
         */
        let bonusPct = 0;
        for (const e of unit.effects) {
          bonusPct += e.attackSpeedBonusPct?.({ unit, target, time, attackIndex }) ?? 0;
        }
        const as = bonusPct > 0
          ? Math.min(ENGINE_ASSUMPTIONS.attackSpeedCap,
            unit.stats.totalAttackSpeed() + bonusPct * unit.stats.base.attackSpeedRatio)
          : unit.stats.totalAttackSpeed();
        nextAttack = time + (as > 0 ? 1 / as : unit.attackInterval()) / Math.max(0.01, uptime);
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

    const elapsed = Math.min(time, this.duration);
    const rows = [...breakdown.values()].sort((a, b) => b.damage - a.damage);

    return {
      champion: unit.champion.name,
      patch: unit.dataset.patch,
      duration: elapsed,
      totalDamage: total,
      dps: elapsed > 0 ? total / elapsed : 0,
      attacks: attackIndex,
      killed: target.isDead(),
      timeToKill: target.isDead() ? elapsed : null,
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
