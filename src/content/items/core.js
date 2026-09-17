import { defineItem, damage, isRanged, atCeiling, CONFIDENCE } from '../schema.js';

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
        // is realised depends on how long the fight runs.
        u.stats.add('attackSpeedPct',
          dv.AttackSpeedPerStack * u.reachableStacks(dv.MaxStacks, 1));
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
  requires: ['PrimaryTargetHPRatio', 'RangedEffectiveness'],
  assertText: ['Cleave'],
  build(unit, dv) {
    const eff = isRanged(unit) ? dv.RangedEffectiveness : 1;
    return {
      onHit: ({ unit: u }) => [damage({
        amount: u.stats.totalOf('maxHealth') * dv.PrimaryTargetHPRatio * eff,
        type: 'physical',
        source: 'Cleave',
      })],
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
      onAbilityHit: ({ target }) => [damage({
        amount: target.maxHealth * dv.BurnPercentHealthDamage * dv.BurnDuration,
        type: 'magic',
        source: 'Torment',
        tags: ['DoT'],
      })],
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
  requires: ['PercentCurrentHPMelee', 'PercentCurrentHPRanged'],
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
        const every = u.config?.energizedInterval ?? 6;
        if (attackIndex % every !== 0) return [];
        return [damage({
          amount: target.currentHealth * pct,
          type: 'physical',
          source: 'Firmament',
        })];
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
      /** Eminence only applies after a takedown; off by default. */
      onBuild(u) {
        const kills = u.config?.hubrisStacks ?? 0;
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
  requires: ['BonusASMelee', 'BonusASRanged', 'UltimateHaste'],
  assertText: ['Ultimate'],
  build(unit, dv) {
    return {
      /** Overdrive is active only in the window after an ultimate cast. */
      onBuild(u) {
        if (u.config?.hexplateActive) {
          u.stats.add('attackSpeedPct', isRanged(u) ? dv.BonusASRanged : dv.BonusASMelee);
        }
      },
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
      boltDamageRatio: dv.BoltMinPercent / 100,
      singleTargetContribution: 0,
    };
  },
});

/* ═════════════════════════════════════════════════════ structurally modelled */

add({
  id: 6672,
  name: 'Kraken Slayer',
  requires: ['AttackCount', 'MaxAmpNumber', 'RangedDamageMultiplier'],
  assertText: ['third Attack', 'missing Health'],
  confidence: CONFIDENCE.MODELED,
  /**
   * Structure is fully data-driven (every AttackCount-th attack, amplified up
   * to MaxAmpNumber by the target's missing health, scaled by
   * RangedDamageMultiplier for ranged users). The *base damage* of the proc is
   * not published anywhere in Riot's public data -- CDragon renders the passive
   * as "bonus physical damage" with the number stripped -- so it is declared
   * here as a manual value with provenance and defaults to zero.
   */
  manual: {
    KrakenBaseDamage: {
      value: 0,
      reason: 'proc base damage is not in Riot public data; set ' +
              'config.manualValues.KrakenBaseDamage to model it',
    },
  },
  build(unit, dv) {
    const base = unit.config?.manualValues?.KrakenBaseDamage ?? 0;
    const rangedMult = isRanged(unit) ? dv.RangedDamageMultiplier : 1;
    return {
      onHit: ({ target, attackIndex }) => {
        if (attackIndex % dv.AttackCount !== 0 || !base) return [];
        const amp = 1 + (dv.MaxAmpNumber - 1) * (target.missingHealthPct?.() ?? 0);
        return [damage({
          amount: base * amp * rangedMult,
          type: 'physical',
          source: 'Bring It Down',
        })];
      },
    };
  },
});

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
