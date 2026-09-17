import { defineItem, damage, atCeiling, conditionOn } from '../schema.js';

/**
 * Items whose value is periodic damage, ability procs, or amplification.
 *
 * Auras and burns use the `tick` hook, which returns damage instances the
 * simulator deals like any other source, so they appear in the breakdown by
 * name instead of silently inflating a total.
 */

const ITEMS = [];
const add = (spec) => { ITEMS.push(defineItem(spec)); };

/* ═══════════════════════════════════════════════════════ auras and burns */

add({
  id: 2502,
  name: 'Unending Despair',
  requires: ['BonusHealthDrainPercentage', 'Cooldown'],
  assertText: ['magic damage'],
  build(unit, dv) {
    return {
      /** Anguish pulses on a fixed interval while in combat with champions. */
      tick({ unit: u, time }) {
        const last = u.state.counters.get('anguish') ?? -dv.Cooldown;
        if (time - last < dv.Cooldown) return [];
        u.state.counters.set('anguish', time);
        return [damage({
          amount: u.stats.bonusOf('maxHealth') * dv.BonusHealthDrainPercentage,
          type: 'magic',
          source: 'Anguish',
        })];
      },
    };
  },
});

add({
  id: 2503,
  name: 'Blackfire Torch',
  requires: ['BurnFlatDamagePerSecond', 'APRatio', 'BurnDuration', 'TickFrequency'],
  assertText: ['bonus magic damage'],
  build(unit, dv) {
    return {
      /**
       * Baleful Blaze burns after ability damage. Modelled at sustained uptime,
       * which is the ceiling: it assumes an ability lands often enough to keep
       * the burn refreshed.
       */
      tick({ unit: u, time }) {
        const last = u.state.counters.get('blackfire') ?? -Infinity;
        if (time - last < dv.TickFrequency) return [];
        u.state.counters.set('blackfire', time);
        const perSecond = dv.BurnFlatDamagePerSecond
          + u.stats.totalOf('abilityPower') * dv.APRatio;
        return [damage({
          amount: perSecond * dv.TickFrequency,
          type: 'magic',
          source: 'Baleful Blaze',
          tags: ['DoT'],
        })];
      },
    };
  },
});

/**
 * Immolate auras. Riot exposes the per-tick magnitude only through
 * `BaseDamagePerTickTOOLTIPONLY` and `HPRatioPerTickTOOLTIPONLY`, whose units
 * are not stated anywhere, so the flat component is used and the health ratio
 * is deliberately omitted rather than guessed at.
 */
const immolate = (id, name) => add({
  id,
  name,
  requires: ['TicksPerSecond', 'AuraDuration'],
  assertText: ['Immolate'],
  partial: true,
  omits: ['HPRatioPerTickTOOLTIPONLY: units are not stated in Riot data'],
  build(unit, dv, item) {
    const perTick = item.dataValues.BaseDamagePerTickTOOLTIPONLY ?? 0;
    const rate = dv.TicksPerSecond > 0 ? 1 / dv.TicksPerSecond : 1;
    return {
      tick({ unit: u, time }) {
        if (!perTick) return [];
        const last = u.state.counters.get('immolate') ?? -Infinity;
        if (time - last < rate) return [];
        u.state.counters.set('immolate', time);
        return [damage({ amount: perTick, type: 'magic', source: 'Immolate' })];
      },
    };
  },
});

immolate(3068, 'Sunfire Aegis');
immolate(6664, 'Hollow Radiance');

/* ═══════════════════════════════════════════════════════ ability procs */

add({
  id: 6655,
  name: "Luden's Echo",
  requires: ['BaseDamage', 'APRatio', 'MaxCharges', 'RepeatDamageReduction'],
  assertText: ['bonus magic damage'],
  build(unit, dv) {
    return {
      /**
       * Echo fires MaxCharges projectiles. Against a single target the first
       * lands in full and the remainder at RepeatDamageReduction effectiveness.
       */
      onAbilityHit: ({ unit: u }) => {
        const per = dv.BaseDamage + u.stats.totalOf('abilityPower') * dv.APRatio;
        const multiplier = 1 + (dv.MaxCharges - 1) * dv.RepeatDamageReduction;
        return [damage({ amount: per * multiplier, type: 'magic', source: 'Echo' })];
      },
    };
  },
});

add({
  id: 3118,
  name: 'Malignance',
  requires: ['BaseDamage', 'APRatio', 'GroundDuration'],
  assertText: ['magic damage per second'],
  build(unit, dv) {
    return {
      /** Hatefog burns the ground under a target hit by the ultimate. */
      onAbilityHit: ({ unit: u, source }) => {
        if (!source || !source.startsWith('R ')) return [];
        const perSecond = dv.BaseDamage + u.stats.totalOf('abilityPower') * dv.APRatio;
        return [damage({
          amount: perSecond * dv.GroundDuration,
          type: 'magic',
          source: 'Hatefog',
          tags: ['DoT'],
        })];
      },
    };
  },
});

add({
  id: 4646,
  name: 'Stormsurge',
  requires: ['BaseDamage', 'APRatio', 'DamageThreshold'],
  assertText: ['Squall'],
  build(unit, dv) {
    return {
      /**
       * Squall only triggers after dealing DamageThreshold of the target's
       * maximum health inside its window, so it is a burst payoff rather than a
       * sustained source. Modelled as one proc per fight.
       */
      onAbilityHit: (ctx) => {
        const { unit: u, target } = ctx;
        // The damage threshold is situational; a ceiling assumes it was cleared.
        if (!atCeiling(ctx)
          && (target.totalTaken ?? 0) < target.maxHealth * dv.DamageThreshold) return [];
        if (u.state.counters.get('squall')) return [];
        u.state.counters.set('squall', 1);
        return [damage({
          amount: dv.BaseDamage + u.stats.totalOf('abilityPower') * dv.APRatio,
          type: 'magic',
          source: 'Squall',
        })];
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════ amps and stats */

add({
  id: 2523,
  name: 'Hexoptics C44',
  requires: ['MaxDamageAmp', 'MaxRange'],
  assertText: ['increased damage with Attacks'],
  build(unit, dv) {
    return {
      /**
       * Magnification scales with distance to the target, reaching its maximum
       * only at MaxRange, so a champion gets the share its own attack range
       * affords rather than the full bonus.
       */
      amps: ({ unit: u, source }) => {
        if (source !== 'Auto Attack') return [];
        const range = u.stats.totalOf('attackRange');
        return [dv.MaxDamageAmp * Math.min(1, range / dv.MaxRange)];
      },
    };
  },
});

add({
  id: 3065,
  name: 'Spirit Visage',
  requires: ['HealingIncrease', 'ShieldIncrease'],
  assertText: ['increased by'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Boundless Vitality amplifies all healing and shielding received.
        u.stats.add('healShieldPower', dv.HealingIncrease);
      },
    };
  },
});

add({
  id: 4401,
  name: 'Force of Nature',
  requires: ['BonusMagicResist', 'MaxStacks'],
  assertText: ['Magic Resist'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Steadfast is assumed fully stacked in a sustained fight.
        u.stats.add('magicResist', dv.BonusMagicResist);
      },
    };
  },
});

add({
  id: 3143,
  name: "Randuin's Omen",
  requires: ['PercentCritDamageReduction'],
  assertText: ['Critical Strikes'],
  build(unit, dv) {
    return {
      /** Resilience reduces incoming critical strike damage. */
      incomingCritReduction: dv.PercentCritDamageReduction,
      singleTargetContribution: 0,
    };
  },
});

add({
  id: 2512,
  name: 'Fiendhunter Bolts',
  requires: ['NumberOfAttacks', 'CritModifier', 'BonusAS'],
  assertText: ['Critically Strike'],
  build(unit, dv) {
    return {
      /**
       * Opening Barrage guarantees the next few attacks critically strike at
       * reduced effectiveness after an ultimate cast, so it is a conditional
       * window rather than a standing bonus.
       */
      onBuild(u) {
        if (conditionOn(u, 'fiendhunterActive')) u.stats.add('attackSpeedPct', dv.BonusAS);
      },
      onHit: (ctx) => {
        const { unit: u, attackIndex } = ctx;
        if (!atCeiling(ctx) && !u.config?.fiendhunterActive) return [];
        if (attackIndex > dv.NumberOfAttacks) return [];
        const bonus = (u.stats.critMultiplier() - 1) * dv.CritModifier;
        return [damage({
          amount: u.stats.totalOf('attackDamage') * bonus,
          type: 'physical',
          source: 'Opening Barrage',
        })];
      },
    };
  },
});

/* ═══════════════════════════════════════════════════ antiheal and cleave */

const antiheal = (id, name) => add({
  id,
  name,
  requires: ['GrievousAmount', 'GrievousDuration'],
  assertText: ['Wounds'],
  build(unit, dv) {
    return {
      /** Grievous Wounds cuts the target's healing; no damage of its own. */
      healingReduction: dv.GrievousAmount,
      singleTargetContribution: 0,
    };
  },
});

antiheal(3165, 'Morellonomicon');

add({
  id: 6698,
  name: 'Profane Hydra',
  requires: ['CleaveRadius', 'HealthThreshold'],
  assertText: ['Cleave'],
  build(unit, dv) {
    return {
      extraTargets: 2,
      cleaveRadius: dv.CleaveRadius,
      singleTargetContribution: 0,
      notes: 'Heretical Cleave (active) deals increased damage below HealthThreshold.',
    };
  },
});

/* ═══════════════════════════════════════════════════ utility, no damage */

const utility = (id, name, assertText, notes) => add({
  id, name, assertText: [assertText],
  build: () => ({ notes, singleTargetContribution: 0 }),
});

utility(3142, "Youmuu's Ghostblade", 'Move Speed',
  'Haunt and Wraith Step are movement only; the lethality is a plain stat.');
utility(6696, 'Axiom Arc', 'Ultimate',
  'Flux refunds ultimate cooldown on a takedown; no damage of its own.');
utility(3046, 'Phantom Dancer', 'Ghosted',
  'Spectral Waltz grants ghosting; all of this item is raw stats.');
utility(2522, 'Actualizer', 'Empowered',
  'Mana Made Real amplifies ability damage only during an active window.');

export const ITEM_SPECS = ITEMS;
export const UNMODELABLE_ITEMS = [];
