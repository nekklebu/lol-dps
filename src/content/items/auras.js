import { defineItem, damage, atCeiling, dotWindow } from '../schema.js';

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
  requires: ['BaseDamage', 'APRatio', 'GroundDuration', 'UltimateHaste'],
  assertText: ['magic damage per second'],
  build(unit, dv) {
    return {
      /** Flat ultimate ability haste, on top of whatever else it does. */
      onBuild: (u) => u.stats.add('ultimateHaste', dv.UltimateHaste),
      /** Hatefog burns the ground under a target hit by the ultimate. */
      onAbilityHit: ({ unit: u, source, time }) => {
        if (!source || !source.startsWith('R ')) return [];
        // The ground burns for a fixed window and refreshes; see dotWindow.
        const seconds = dotWindow(u, 'hatefog', time ?? 0, dv.GroundDuration);
        if (!(seconds > 0)) return [];
        const perSecond = dv.BaseDamage + u.stats.totalOf('abilityPower') * dv.APRatio;
        return [damage({
          amount: perSecond * seconds,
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
    };
  },
});

add({
  id: 2512,
  name: 'Fiendhunter Bolts',
  requires: ['NumberOfAttacks', 'CritModifier', 'BonusAS', 'BonusTrueDamage',
    'Duration', 'Cooldown', 'UltimateHaste'],
  assertText: ['Critically Strike', 'bonus true damage'],
  build(unit, dv) {
    /** Is the Opening Barrage window live for this attack? */
    const windowOpen = (ctx) => {
      const { unit: u, time, attackIndex } = ctx;
      // At the ceiling the window is assumed open for its first attacks; the
      // potential path has no cast timeline to arm it from.
      if (atCeiling(ctx)) return attackIndex <= dv.NumberOfAttacks;
      const w = u.state.buffs.get('fiendhunter');
      return !!w && time <= w.until && w.used < dv.NumberOfAttacks;
    };

    return {
      /** Flat ultimate ability haste, on top of whatever else it does. */
      onBuild: (u) => u.stats.add('ultimateHaste', dv.UltimateHaste),
      /**
       * Opening Barrage: after an ultimate, the next few attacks are faster and
       * are guaranteed to critically strike at reduced effectiveness -- or, if
       * they were going to critically strike anyway, deal bonus true damage
       * instead.
       *
       * The window is three attacks inside eight seconds on a forty-five second
       * cooldown, so the attack speed belongs to those attacks and not to the
       * stat block; granting it permanently overstated the item badly.
       */
      onAbilityCast({ unit: u, time, slot }) {
        if (slot !== 'r') return;
        const last = u.state.counters.get('fiendhunterLast') ?? -Infinity;
        if (time - last < dv.Cooldown) return;
        u.state.counters.set('fiendhunterLast', time);
        u.state.buffs.set('fiendhunter', { until: time + dv.Duration, used: 0 });
      },

      /*
       * The gap after each of the window's attacks but the last, as the
       * simulator spends it: the third attack closes the window.
       */
      attackSpeedBonusPct: (ctx) => {
        if (atCeiling(ctx)) return ctx.attackIndex < dv.NumberOfAttacks ? dv.BonusAS : 0;
        return windowOpen(ctx) ? dv.BonusAS : 0;
      },

      onHit: (ctx) => {
        const { unit: u } = ctx;
        if (!windowOpen(ctx)) return [];
        const w = u.state.buffs.get('fiendhunter');
        if (w) w.used += 1;

        /*
         * Which half of the passive applies depends on whether the attack was
         * already going to critically strike, so it is split by crit chance
         * rather than assuming one branch. The previous model always took the
         * guaranteed-crit branch, which on the full-crit builds this item is
         * bought for added a second crit bonus on top of an attack that had
         * already critically struck, and never read BonusTrueDamage at all.
         */
        const crit = Math.min(1, u.stats.totalOf('critChance'));
        const ad = u.stats.totalOf('attackDamage');
        const out = [];
        if (crit > 0) {
          out.push(damage({
            amount: ad * dv.BonusTrueDamage * crit,
            type: 'true',
            source: 'Opening Barrage',
          }));
        }
        if (crit < 1) {
          out.push(damage({
            amount: ad * (u.stats.critMultiplier() - 1) * dv.CritModifier * (1 - crit),
            type: 'physical',
            source: 'Opening Barrage',
          }));
        }
        return out;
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
      notes: 'Heretical Cleave (active) deals increased damage below HealthThreshold.',
    };
  },
});

/* ═══════════════════════════════════════════════════ utility, no damage */

const utility = (id, name, assertText, notes) => add({
  id, name, assertText: [assertText],
  build: () => ({ notes }),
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
