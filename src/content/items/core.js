import { defineItem, damage, isRanged, atCeiling, conditionOn, dotWindow, CONFIDENCE } from '../schema.js';
import { ENGINE_ASSUMPTIONS } from '../../engine/constants.js';

/**
 * Item behaviour specs.
 *
 * Every number comes from `item.dataValues` -- Riot's own designer-named
 * parameters -- so a balance patch that retunes Black Cleaver's shred or
 * Botrk's percentage flows through with no code change.
 *
 * Note that Riot's units are NOT consistent between items: Yun Tal's
 * `CritMax` is 25 meaning 25%, while Black Cleaver's `ShredPerStack` is 0.06
 * meaning 6%. Each spec below states which convention its item uses, taken from
 * that item's own description text.
 *
 * Where a passive's magnitude genuinely is not in Riot's public data (CDragon
 * strips rendered numbers from passive text), the spec marks itself `partial`
 * and names what it omits, rather than inventing a constant. `lol-dps coverage`
 * surfaces those omissions.
 */

const ITEMS = [];
const add = (spec) => { ITEMS.push(defineItem(spec)); };

/* ═══════════════════════════════════════════════════════════ on-hit damage */

add({
  id: 3153,
  name: 'Blade of The Ruined King',
  requires: ['RangedValue', 'MeleeValue'],
  assertText: ['current Health'],
  build(unit, dv) {
    const pct = isRanged(unit) ? dv.RangedValue : dv.MeleeValue;
    return {
      onHit: ({ target }) => [damage({
        amount: target.currentHealth * pct,
        type: 'physical',
        source: "Mist's Edge",
      })],
    };
  },
});

add({
  id: 3124,
  name: "Guinsoo's Rageblade",
  requires: ['OnHitDamage', 'AttackSpeedPerStack', 'MaxStacks'],
  assertText: ['On-Hit', 'third'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Seething Strike gains one stack per attack, so how much of the bonus
        // is realised depends on how long the fight runs -- and the buff is
        // live throughout it, so the average across the window is the honest
        // figure rather than the count standing at the end.
        u.stats.add('attackSpeedPct',
          dv.AttackSpeedPerStack * u.averageStacks(dv.MaxStacks, 1));
      },
      onHit: () => [damage({ amount: dv.OnHitDamage, type: 'magic', source: 'Wrath' })],
      /** Fully stacked, every third attack applies on-hit effects twice. */
      onHitMultiplier: ({ attackIndex }) => (attackIndex % 3 === 0 ? 2 : 1),
    };
  },
});

add({
  id: 3115,
  name: "Nashor's Tooth",
  requires: ['NashorsBaseValue', 'NashorsAPValue'],
  assertText: ['On-Hit'],
  build(unit, dv) {
    return {
      onHit: ({ unit: u }) => [damage({
        amount: dv.NashorsBaseValue + dv.NashorsAPValue * u.stats.totalOf('abilityPower'),
        type: 'magic',
        source: 'Icathian Bite',
      })],
    };
  },
});

add({
  id: 3748,
  name: 'Titanic Hydra',
  requires: ['PrimaryTargetHPRatio', 'SplashHPRatio', 'Cooldown'],
  assertText: ['Cleave', 'Titanic Crescent'],
  build(unit, dv) {
    return {
      /*
       * Cleave is two damage instances, not one: the target takes
       * `OnHitDamageCalc` and everyone behind them takes `ConeDamageCalc`,
       * which is three times larger. Only the primary hit was modelled, so the
       * item was valued at a quarter of its output and never read as the
       * area-damage buy it is.
       *
       * Titanic Crescent empowers the next Cleave on a ten second cooldown,
       * for four and nine times the primary instead -- a further doubling that
       * was missing entirely. All four magnitudes are Riot's own calculations;
       * their ratios match the published HP ratios exactly.
       */
      extraTargets: 2,
      onHit: ({ unit: u, time }) => {
        const last = u.state.counters.get('titanicCrescent') ?? -Infinity;
        const empowered = time - last >= dv.Cooldown;
        if (empowered) u.state.counters.set('titanicCrescent', time);

        const primary = u.itemDamage(3748, empowered ? 'CalcValueC' : 'OnHitDamageCalc');
        const splash = u.itemDamage(3748, empowered ? 'CalcValueD' : 'ConeDamageCalc');
        const out = [];
        if (primary > 0) {
          out.push(damage({
            amount: primary, type: 'physical',
            source: empowered ? 'Titanic Crescent' : 'Cleave',
          }));
        }
        if (splash > 0) {
          out.push(damage({
            // Dealt to each enemy behind the target, so it counts for the two
            // extra targets this item declares -- the effect that declares
            // `extraTargets` is excluded from its own multiplier and accounts
            // for them itself, as Runaan's bolts and the hydras do.
            amount: splash * 2, type: 'physical', extraTargetsOnly: true,
            source: empowered ? 'Titanic Crescent (splash)' : 'Cleave (splash)',
          }));
        }
        return out;
      },
    };
  },
});

add({
  id: 3302,
  name: 'Terminus',
  requires: ['PenPerHit', 'PenMax'],
  assertText: ['Juxtaposition'],
  partial: true,
  omits: ["Shadow's on-hit magic damage (amount not present in Riot data)"],
  build(unit, dv) {
    return {
      /**
       * Dark attacks grant stacking armour and magic penetration, capped at
       * PenMax. Values are fractions (0.1 = 10%). Assumed fully stacked in a
       * sustained fight, which is the case after PenMax/PenPerHit attacks.
       */
      onBuild(u) {
        u.stats.add('percentArmorPen', dv.PenMax);
        u.stats.add('percentMagicPen', dv.PenMax);
      },
    };
  },
});

/* ═══════════════════════════════════════════════════ resistance and amps */

add({
  id: 3071,
  name: 'Black Cleaver',
  requires: ['ShredPerStack', 'MaxStacks', 'RangedMod'],
  assertText: ['Armor', 'stacks 5 times'],
  build(unit, dv) {
    const perStack = dv.ShredPerStack * (isRanged(unit) ? dv.RangedMod : 1);
    return {
      /**
       * Carve is percent armour *reduction*, not penetration: it lowers the
       * target's real armour, so it applies before any penetration in the
       * mitigation order and benefits allies too.
       */
      onDamage({ target, result, unit: u }) {
        if (result.type !== 'physical') return;
        const stacks = Math.min(dv.MaxStacks, (u.state.counters.get('cleaver') ?? 0) + 1);
        u.state.counters.set('cleaver', stacks);
        target.armorPercentReduction = perStack * stacks;
      },
    };
  },
});

add({
  id: 3036,
  name: "Lord Dominik's Regards",
  requires: ['MaxBonusDamagePercent', 'MaxBonusHealth'],
  assertText: ['bonus Health'],
  build(unit, dv) {
    return {
      /** Giant Slayer scales on the target's *bonus* health. */
      amps: (ctx) => {
        // A ceiling assumes a target worth buying this against, i.e. one
        // carrying at least the bonus health the item caps out at.
        if (atCeiling(ctx)) return [dv.MaxBonusDamagePercent];
        const bonusHp = ctx.target.bonusHealth?.() ?? 0;
        return [dv.MaxBonusDamagePercent * Math.min(1, bonusHp / dv.MaxBonusHealth)];
      },
    };
  },
});

add({
  id: 3089,
  name: "Rabadon's Deathcap",
  requires: ['APAmp'],
  assertText: ['total Ability Power'],
  build(unit, dv) {
    return {
      /**
       * Magical Opus multiplies *total* AP, so it must apply after every other
       * AP source. Ordering matters: applied first it would miss AP from other
       * items, which is why it runs in onBuild after item stats aggregate.
       */
      onBuild(u) {
        u.stats.add('abilityPower', u.stats.totalOf('abilityPower') * dv.APAmp);
      },
    };
  },
});

add({
  id: 4645,
  name: 'Shadowflame',
  requires: ['HealthThreshold', 'SpellItemDamageAmp', 'DamageOverTimeAmp'],
  assertText: ['Magic and true damage', 'Critically Strike'],
  build(unit, dv) {
    return {
      /**
       * Cinderbloom makes *magic and true* damage critically strike below the
       * health threshold, for a fixed increase. It does not touch physical
       * damage, so the amplifier is scoped by type -- applying it to everything
       * inflates every hybrid and AD build carrying this item.
       *
       * The increase is a flat percentage rather than a real critical strike:
       * it does not scale with critical strike damage from other sources.
       * Damage over time uses its own value, which Riot currently sets equal.
       */
      amps: (ctx) => {
        const { target, type, source } = ctx;
        // The damage-type restriction is a property of the item and always
        // applies. The health threshold is situational, so a ceiling
        // measurement assumes it is met.
        if (type !== 'magic' && type !== 'true') return [];
        const hpPct = target.maxHealth > 0 ? target.currentHealth / target.maxHealth : 1;
        if (!atCeiling(ctx) && hpPct >= dv.HealthThreshold) return [];
        const isDot = typeof source === 'string' && /burn|torment|blaze|inflame/i.test(source);
        return [isDot ? dv.DamageOverTimeAmp : dv.SpellItemDamageAmp];
      },
    };
  },
});

add({
  id: 4633,
  name: 'Riftmaker',
  requires: ['EternityDamageIncreasePerSecond', 'EternityDamageIncreaseMax',
    'HealthToAPConversionPercent'],
  assertText: ['bonus damage'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Void Infusion: a share of bonus health becomes ability power.
        u.stats.add('abilityPower', u.stats.bonusOf('maxHealth') * dv.HealthToAPConversionPercent);
      },
      /** Void Corruption ramps with time in combat, capped. */
      amps: ({ time }) => [Math.min(
        dv.EternityDamageIncreaseMax,
        dv.EternityDamageIncreasePerSecond * Math.floor(time))],
    };
  },
});

add({
  id: 6653,
  name: "Liandry's Torment",
  requires: ['BurnPercentHealthDamage', 'BurnDuration', 'TickFrequency',
    'DamageIncreasePerSecond', 'DamageIncreaseMax'],
  assertText: ['max Health magic damage', 'bonus damage'],
  build(unit, dv) {
    return {
      /** Suffering ramps with time in combat, capped. */
      amps: ({ time }) => [Math.min(
        dv.DamageIncreaseMax, dv.DamageIncreasePerSecond * Math.floor(time))],
      /**
       * Torment burns for a share of the target's max health per second while
       * an ability damage-over-time is active.
       */
      onAbilityHit: ({ unit: u, target, time }) => {
        // Refreshes rather than stacks, so only the time not already burning
        // counts. Emitting the full duration per cast triple-counted it on any
        // champion who casts more than once inside three seconds.
        const seconds = dotWindow(u, 'liandryBurn', time ?? 0, dv.BurnDuration);
        if (!(seconds > 0)) return [];
        return [damage({
          amount: target.maxHealth * dv.BurnPercentHealthDamage * seconds,
          type: 'magic',
          source: 'Torment',
          tags: ['DoT'],
        })];
      },
    };
  },
});

add({
  id: 4628,
  name: 'Horizon Focus',
  requires: ['DamageAmp', 'SnipeRange'],
  assertText: ['Hypershot', 'Ability damage'],
  partial: true,
  omits: ["the scope of DamageAmp: Riot's current description documents only " +
    "the reveal and never states what the 10% applies to"],
  build(unit, dv) {
    return {
      /**
       * Hypershot triggers on *ability* damage to a champion at SnipeRange or
       * greater. The amplifier is therefore gated on ability damage and on the
       * holder actually operating at that range; a melee champion cannot
       * satisfy it with basic attacks.
       *
       * Note the data carries DamageAmp while the rendered description no
       * longer mentions any damage increase, so its exact scope is unverifiable
       * from Riot's text -- hence `partial`.
       */
      amps: ({ unit: u, source }) => {
        if (!source || source === 'Auto Attack') return [];
        const reach = Math.max(
          u.stats.totalOf('attackRange'),
          ...u.champion.spells.map((sp) => sp.castRange?.[0] ?? 0));
        return reach >= dv.SnipeRange ? [dv.DamageAmp] : [];
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════════════ spellblade */

add({
  id: 3078,
  name: 'Trinity Force',
  requires: ['SpellbladeMultiplier', 'SpellbladeCooldown'],
  assertText: ['Spellblade'],
  build(unit, dv) {
    return {
      onHit: ({ unit: u, time }) => {
        const armed = u.state.buffs.get('spellblade');
        if (!armed || time < armed.readyAt) return [];
        u.state.buffs.delete('spellblade');
        return [damage({
          amount: u.stats.baseOf('attackDamage') * dv.SpellbladeMultiplier,
          type: 'physical',
          source: 'Spellblade',
        })];
      },
      onAbilityCast({ unit: u, time }) {
        u.state.buffs.set('spellblade', { readyAt: time });
      },
    };
  },
});

add({
  id: 3100,
  name: 'Lich Bane',
  requires: ['SpellbladeADRatio', 'LichBaneAPValue', 'SpellbladeCooldown'],
  assertText: ['Spellblade'],
  build(unit, dv) {
    return {
      onHit: ({ unit: u, time }) => {
        const armed = u.state.buffs.get('spellblade');
        if (!armed || time < armed.readyAt) return [];
        u.state.buffs.delete('spellblade');
        return [damage({
          amount: u.stats.baseOf('attackDamage') * dv.SpellbladeADRatio
                + u.stats.totalOf('abilityPower') * dv.LichBaneAPValue,
          type: 'magic',
          source: 'Spellblade',
        })];
      },
      onAbilityCast({ unit: u, time }) {
        u.state.buffs.set('spellblade', { readyAt: time });
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════════ crit and AD */

add({
  id: 3032,
  name: 'Yun Tal Wildarrows',
  requires: ['CritMax', 'ASMod', 'ASDuration'],
  assertText: ['Critical Strike Chance permanently'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // CritMax is in percent units (25 = 25%), per the item description.
        u.stats.add('critChance', dv.CritMax / 100);
        // Flurry: assumed active during sustained combat.
        u.stats.add('attackSpeedPct', dv.ASMod);
      },
    };
  },
});

add({
  id: 6676,
  name: 'The Collector',
  requires: ['ExecuteThreshold'],
  assertText: ['executes champions'],
  build(unit, dv) {
    return {
      /** Death executes outright below the threshold. */
      onDamage({ target }) {
        if (target.maxHealth <= 0 || target.immortal) return;
        if (target.currentHealth / target.maxHealth < dv.ExecuteThreshold) {
          target.takeDamage(target.currentHealth);
        }
      },
    };
  },
});

add({
  id: 6610,
  name: 'Sundered Sky',
  requires: ['CritModifier', 'Cooldown'],
  assertText: ['Critically Strikes'],
  build(unit, dv) {
    return {
      /**
       * Lightshield Strike makes the first attack on a champion a guaranteed
       * critical strike at CritModifier effectiveness, on an internal cooldown.
       */
      onHit: ({ unit: u, time }) => {
        const last = u.state.counters.get('sunderedSky') ?? -Infinity;
        if (time - last < dv.Cooldown) return [];
        u.state.counters.set('sunderedSky', time);
        const bonus = (u.stats.critMultiplier() - 1) * dv.CritModifier;
        return [damage({
          amount: u.stats.totalOf('attackDamage') * bonus,
          type: 'physical',
          source: 'Lightshield Strike',
        })];
      },
    };
  },
});

add({
  id: 6699,
  name: 'Voltaic Cyclosword',
  requires: ['PercentCurrentHPMelee', 'PercentCurrentHPRanged',
    'LethalityBonusModMelee', 'LethalityBonusModRanged'],
  assertText: ['Current Health'],
  build(unit, dv) {
    // Values are percent units (9 = 9%), per the item description.
    const pct = (isRanged(unit) ? dv.PercentCurrentHPRanged : dv.PercentCurrentHPMelee) / 100;
    return {
      /**
       * Energized attacks require ~6 attacks or equivalent movement to charge.
       * The charge rate is not published, so `energizedInterval` is configurable
       * and defaults to 6 attacks.
       */
      onHit: ({ target, attackIndex, unit: u }) => {
        const every = u.config?.energizedInterval ?? ENGINE_ASSUMPTIONS.energizedAttacks;
        if (attackIndex % every !== 0) return [];
        return [damage({
          amount: target.currentHealth * pct,
          type: 'physical',
          source: 'Firmament',
        })];
      },
      /*
       * Firmament also grants bonus lethality for four seconds, which was not
       * modelled -- on an item bought by assassins for penetration, half of
       * what it does was missing. Applied as a standing bonus because the
       * four second window renews on every Energized attack in a fight.
       */
      onBuild(u) {
        const bonus = isRanged(u) ? dv.LethalityBonusModRanged : dv.LethalityBonusModMelee;
        if (bonus > 0) u.stats.add('lethality', bonus);
      },
    };
  },
});

add({
  id: 6697,
  name: 'Hubris',
  requires: ['BaseADBonus', 'ADPerStatue'],
  assertText: ['Attack Damage'],
  build(unit, dv) {
    return {
      /**
       * Eminence applies after a takedown. That is a condition rather than a
       * mechanical limit, so a ceiling build assumes it happened; defaulting it
       * to zero meant the item's entire passive was absent from every number.
       * One takedown is assumed, not a stacked snowball.
       */
      onBuild(u) {
        const kills = u.config?.hubrisStacks
          ?? (conditionOn(u, 'hubrisTakedown') ? 1 : 0);
        if (kills > 0) u.stats.add('attackDamage', dv.BaseADBonus + dv.ADPerStatue * kills);
      },
    };
  },
});

add({
  id: 6692,
  name: 'Eclipse',
  requires: ['MeleePercMaxHP', 'RangedPercMaxHPMult', 'Cooldown', 'WindowDuration'],
  assertText: ['2 separate Attacks or Abilities'],
  build(unit, dv) {
    const pct = dv.MeleePercMaxHP * (isRanged(unit) ? dv.RangedPercMaxHPMult : 1);
    return {
      onHit: ({ target, attackIndex, unit: u, time }) => {
        if (attackIndex % 2 !== 0) return [];
        const last = u.state.counters.get('eclipse') ?? -Infinity;
        if (time - last < dv.Cooldown) return [];
        u.state.counters.set('eclipse', time);
        return [damage({
          amount: target.maxHealth * pct,
          type: 'physical',
          source: 'Ever Rising Moon',
        })];
      },
    };
  },
});

add({
  id: 3073,
  name: 'Experimental Hexplate',
  requires: ['BonusASMelee', 'BonusASRanged', 'UltimateHaste', 'HasteDuration', 'Cooldown'],
  assertText: ['Ultimate'],
  build(unit, dv) {
    /*
     * Riot states this one as a whole number of percent (35, not 0.35) while
     * comparable items use a fraction, and it was added to `attackSpeedPct`
     * verbatim. That is 3500% attack speed: every build containing Hexplate ran
     * pinned to the 2.5 engine cap, which is why it opened AD builds it has no
     * claim to.
     */
    const bonus = (isRanged(unit) ? dv.BonusASRanged : dv.BonusASMelee) / 100;

    /** Hexcharged runs for HasteDuration after an ultimate, then goes away. */
    const windowOpen = (ctx) => {
      const { unit: u, time } = ctx;
      if (atCeiling(ctx)) return true;
      const w = u.state.buffs.get('hexplate');
      return !!w && time <= w.until;
    };

    return {
      onAbilityCast({ unit: u, time, slot }) {
        if (slot !== 'r') return;
        const last = u.state.counters.get('hexplateLast') ?? -Infinity;
        if (time - last < dv.Cooldown) return;
        u.state.counters.set('hexplateLast', time);
        u.state.buffs.set('hexplate', { until: time + dv.HasteDuration });
      },
      /*
       * Supplied per attack rather than added to the stat block, because the
       * buff covers eight seconds of a fight on a thirty second cooldown.
       */
      attackSpeedBonusPct: (ctx) => (windowOpen(ctx) ? bonus : 0),
    };
  },
});

/* ═══════════════════════════════════════════════════════ multi-target only */

add({
  id: 3085,
  name: "Runaan's Hurricane",
  requires: ['BoltMinPercent'],
  assertText: ['bolts'],
  build(unit, dv) {
    return {
      /**
       * Bolts hit *additional* targets and apply on-hit effects to them. They
       * add nothing against a single target, which is exactly why this is
       * modelled explicitly rather than silently inflating single-target DPS.
       */
      extraTargets: 2,
      /*
       * A bolt carries 65% of attack damage, so an effect whose size comes from
       * the attack reaches an extra target at that share rather than in full.
       * Confirmed against the item's own BoltDamage, which is exactly 0.65 of
       * attack damage; the `BoltMinPercent` data value reads 40 and is stale.
       */
      extraTargetDamageRatio: 0.65,
      /*
       * The bolts' own damage, which `boltDamageRatio` recorded and nothing
       * read. Each bolt deals a share of attack damage to one further enemy, so
       * the item's contribution is that share times the number of bolts. It is
       * emitted whole here rather than multiplied by the extra-target count,
       * because the primary target is hit by the attack and not by a bolt.
       */
      onHit: ({ unit: u }) => {
        /*
         * `BoltDamage` is Riot's own figure, which the previous model rebuilt
         * from a data value and got wrong -- 42 against 69 per bolt.
         *
         * Marked as landing only on the extra targets, because that is what a
         * bolt does: it flies at an *additional* enemy near the target. Emitted
         * as ordinary on-hit damage it was dealt to the single dummy in the
         * simulator, where it reached 22% of Yunara's output against one
         * target that no bolt can reach.
         */
        const per = u.itemDamage(3085, 'BoltDamage');
        if (!(per > 0)) return [];
        return [damage({
          // "affected by critical strike modifiers" -- a bolt can critically
          // strike, which the model previously did not allow it to.
          amount: per * 2, type: 'physical', source: 'Bolts',
          extraTargetsOnly: true, canCrit: true,
        })];
      },
    };
  },
});

/* ═════════════════════════════════════════════════════ structurally modelled */

export const ITEM_SPECS = ITEMS;

/**
 * Items whose passive damage cannot be modelled because Riot does not publish
 * the magnitude anywhere. Listed so the coverage report can distinguish "not
 * modelled yet" from "not modellable from available data".
 */
export const UNMODELABLE_ITEMS = [
  { id: 3091, name: "Wit's End", reason: 'level-scaling on-hit magic damage is absent from dataValues' },
  { id: 3095, name: 'Stormrazor', reason: 'Energized bolt damage is absent from dataValues' },
  { id: 3094, name: 'Rapid Firecannon', reason: 'Energized damage present (BonusDamage) but charge rate is not' },
];
