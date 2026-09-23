import { defineItem, damage, isRanged, spellblade } from '../schema.js';
import { ENGINE_ASSUMPTIONS } from '../../engine/constants.js';

/**
 * Extended item specs.
 *
 * Same discipline as core.js: every number comes from the item's own
 * `dataValues`, and an item whose passive magnitude Riot does not publish is
 * listed in UNMODELABLE_ITEMS rather than given an invented constant.
 *
 * Many items here affect survivability or utility rather than damage. Those
 * still get a spec, because "this item contributes defensive stats and no
 * damage" is information the optimizer needs -- without it the search treats
 * the passive as simply absent.
 */

const ITEMS = [];
const add = (spec) => { ITEMS.push(defineItem(spec)); };

/* ═══════════════════════════════════════════════════ stat-converting passives */

add({
  id: 2501,
  name: "Overlord's Bloodmail",
  requires: ['HPToADPercentage', 'MissingHealthAD', 'MissingHealthThreshold'],
  assertText: ['bonus Health as Attack Damage'],
  build(unit, dv) {
    return {
      buildOrder: 20,
      onBuild(u) {
        // Tyranny: a share of bonus health becomes attack damage.
        u.stats.add('attackDamage', u.stats.bonusOf('maxHealth') * dv.HPToADPercentage);
        // Retribution scales with *missing* health, so it is off at full health.
        const missing = 1 - (u.config?.selfHealthPct ?? 1);
        if (missing > 0) {
          const ratio = Math.min(1, missing / (1 - dv.MissingHealthThreshold));
          u.stats.add('attackDamage',
            u.stats.totalOf('attackDamage') * dv.MissingHealthAD * ratio);
        }
      },
    };
  },
});

add({
  id: 3053,
  name: "Sterak's Gage",
  requires: ['ADtoAD', 'LowHealthThreshold', 'BaseShieldRatio'],
  assertText: ['bonus Attack Damage'],
  build(unit, dv) {
    return {
      buildOrder: 20,
      onBuild(u) {
        // The Claws that Catch converts a share of bonus AD into more bonus AD.
        u.stats.add('attackDamage', u.stats.bonusOf('attackDamage') * dv.ADtoAD);
      },
      notes: 'Lifeline shield is survivability only and triggers below the health threshold.',
    };
  },
});

add({
  id: 6665,
  name: "Jak'Sho, The Protean",
  requires: ['BonusResistPercentage', 'MaxStacks'],
  assertText: ['bonus Armor and Magic Resist'],
  build(unit, dv) {
    return {
      buildOrder: 10,
      onBuild(u) {
        // Voidborn Resilience amplifies *bonus* resistances after sustained combat.
        u.stats.add('armor', u.stats.bonusOf('armor') * dv.BonusResistPercentage);
        u.stats.add('magicResist', u.stats.bonusOf('magicResist') * dv.BonusResistPercentage);
      },
    };
  },
});

add({
  id: 3083,
  name: "Warmog's Armor",
  requires: ['HPAmp', 'MaxHealthRatio', 'HealthThreshold'],
  assertText: ['Health'],
  build(unit, dv) {
    return {
      buildOrder: 10,
      onBuild(u) {
        // Warmog's Vitality grants bonus health as a share of item health.
        u.stats.add('health', u.stats.bonusOf('maxHealth') * dv.HPAmp);
      },
      notes: "Warmog's Heart regenerates out of combat and does not affect a fight.",
    };
  },
});

/* ═══════════════════════════════════════════════════════ damage amplifiers */

add({
  id: 3161,
  name: 'Spear of Shojin',
  requires: ['SpellDamageIncrease', 'StackCount', 'StackDuration', 'RangedMod', 'AHBase'],
  assertText: ['Ability and Passive damage', 'Basic Ability Haste'],
  build(unit, dv) {
    const perStack = dv.SpellDamageIncrease * (isRanged(unit) ? dv.RangedMod : 1);
    return {
      /*
       * Dragonforce: basic ability haste, which the item's stat block does not
       * carry. It was missing entirely -- 25 haste on the item bought for it.
       */
      onBuild: (u) => u.stats.add('basicAbilityHaste', dv.AHBase),
      /**
       * Focused Will amplifies the champion's own ability and passive damage --
       * not attacks, and not item or rune procs, which it previously amplified
       * along with everything else that was not called "Auto Attack".
       *
       * A stack is gained per damaging cast and each refreshes the rest, so the
       * amplifier is the run of casts standing when the damage lands. It used
       * to be all four stacks from the opening cast, which is the one cast that
       * can never have any.
       */
      amps: ({ unit: u, source, time }) => {
        if (!/^[PQWER] /.test(source ?? '')) return [];
        const casts = u.state.abilityCastTimes ?? [];
        let stacks = 0;
        let prev = time;
        for (let i = casts.length - 1; i >= 0 && stacks < dv.StackCount; i--) {
          const at = casts[i];
          if (at >= time - 1e-9) continue;
          if (prev - at > dv.StackDuration) break;
          stacks += 1;
          prev = at;
        }
        return stacks > 0 ? [perStack * stacks] : [];
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════════════ spellblade */

add({
  id: 3508,
  name: 'Essence Reaver',
  requires: ['BaseADRatio', 'SpellbladeCooldown'],
  assertText: ['Spellblade'],
  build(unit, dv) {
    // `SpellbladeDamage` carries the critical strike scaling the old figure left out.
    return spellblade(dv, {
      type: 'physical',
      amount: ({ unit: u }) => u.itemDamage(3508, 'SpellbladeDamage')
        ?? u.stats.baseOf('attackDamage') * dv.BaseADRatio,
    });
  },
});

add({
  id: 2510,
  name: 'Dusk and Dawn',
  requires: ['SpellbladeCooldown'],
  assertText: ['Spellblade', 'On-Hit effects an additional time'],
  partial: true,
  omits: ['the Spellblade hit itself: its magnitude is absent from dataValues'],
  build(unit, dv) {
    return {
      /**
       * The damage figure is not published, but the "applies On-Hit effects an
       * additional time" clause is modellable and is most of this item's value
       * on an on-hit build.
       */
      onHitMultiplier: ({ unit: u, time }) => {
        const armed = u.state.buffs.get('duskSpellblade');
        if (!armed || time < armed.readyAt) return 1;
        u.state.buffs.delete('duskSpellblade');
        return 2;
      },
      onAbilityCast({ unit: u, time }) {
        u.state.buffs.set('duskSpellblade', { readyAt: time });
      },
    };
  },
});

/* ═══════════════════════════════════════════════════ multi-target only */

add({
  id: 3074,
  name: 'Ravenous Hydra',
  requires: ['CleaveRadius', 'ActiveADRatio'],
  assertText: ['Cleave'],
  build(unit, dv) {
    return {
      /**
       * Cleave damages enemies *around* the target, adding nothing against a
       * single target. Declared explicitly so single-target DPS is not inflated.
       */
      extraTargets: 2,
      cleaveRadius: dv.CleaveRadius,
      notes: 'Ravenous Crescent (active) deals ActiveADRatio of total AD around you.',
    };
  },
});

add({
  id: 6631,
  name: 'Stridebreaker',
  requires: ['CleaveRadius', 'ADRatio'],
  assertText: ['Cleave'],
  build(unit, dv) {
    return {
      extraTargets: 2,
      cleaveRadius: dv.CleaveRadius,
      notes: 'Breaking Shockwave (active) deals ADRatio of total AD and slows.',
    };
  },
});

/* ═══════════════════════════════════════ defensive / utility, no damage */

const defensive = (id, name, assertText, notes) => add({
  id, name, assertText: [assertText],
  build: () => ({ notes }),
});

defensive(3072, 'Bloodthirster', 'Shield',
  'Ichorshield converts overhealing from lifesteal into a shield; survivability only.');
defensive(6333, "Death's Dance", 'Ignore Pain',
  'Ignore Pain spreads damage taken over time and Defy cleanses it on a takedown.');
defensive(3157, "Zhonya's Hourglass", 'Stasis',
  'Time Stop is stasis: it prevents damage rather than dealing any.');
defensive(3026, 'Guardian Angel', 'Rebirth',
  'Rebirth revives after lethal damage; a survivability effect on a long cooldown.');
defensive(3139, 'Mercurial Scimitar', 'Quicksilver',
  'Quicksilver removes crowd control and grants move speed.');
defensive(3156, 'Maw of Malmortius', 'Lifeline',
  'Lifeline shields against magic damage and grants omnivamp below a health threshold.');
defensive(2517, 'Endless Hunger', 'Omnivamp',
  'Famine grants ability haste from bonus AD; Feast grants omnivamp after a takedown.');

/* ═══════════════════════════════════════════════════ batch 2: damage */

add({
  id: 3084,
  name: 'Heartsteel',
  requires: ['BaseDamage', 'HPRatio', 'PerTargetCooldown'],
  assertText: ['max Health as bonus physical damage'],
  build(unit, dv) {
    return {
      /** Colossal Consumption: a charged attack on a per-target cooldown. */
      onHit: ({ unit: u, time }) => {
        const last = u.state.counters.get('heartsteel') ?? -Infinity;
        if (time - last < dv.PerTargetCooldown) return [];
        u.state.counters.set('heartsteel', time);
        return [damage({
          amount: dv.BaseDamage + u.stats.totalOf('maxHealth') * dv.HPRatio,
          type: 'physical',
          source: 'Colossal Consumption',
        })];
      },
    };
  },
});

add({
  id: 3181,
  name: 'Hullbreaker',
  requires: ['SkipperADRatio', 'RangedSkipperADRatio', 'MaxStackDamageHPRatio'],
  assertText: ['fifth Attack'],
  build(unit, dv) {
    const ratio = isRanged(unit) ? dv.RangedSkipperADRatio : dv.SkipperADRatio;
    return {
      /** Skipper fires on every fifth attack against champions. */
      onHit: ({ unit: u, target, attackIndex }) => {
        if (attackIndex % 5 !== 0) return [];
        return [damage({
          amount: u.stats.totalOf('attackDamage') * ratio
                + target.maxHealth * dv.MaxStackDamageHPRatio,
          type: 'physical',
          source: 'Skipper',
        })];
      },
    };
  },
});

add({
  id: 3742,
  name: "Dead Man's Plate",
  requires: ['BonusDamagePerStack', 'MaxStacks'],
  assertText: ['bonus physical damage'],
  partial: true,
  omits: ['MaxStacksADRatio: its relationship to the discharge damage is not ' +
    'stated in the description'],
  build(unit, dv) {
    return {
      /**
       * Shipwrecker discharges accumulated move-speed stacks into one attack.
       * Full stacks are assumed, which is the ceiling rather than the average.
       */
      onHit: ({ unit: u, time }) => {
        const last = u.state.counters.get('deadmans') ?? -Infinity;
        if (time - last < 2) return [];
        u.state.counters.set('deadmans', time);
        return [damage({
          amount: dv.BonusDamagePerStack * dv.MaxStacks,
          type: 'physical',
          source: 'Shipwrecker',
        })];
      },
    };
  },
});

add({
  id: 6662,
  name: 'Iceborn Gauntlet',
  requires: ['SpellbladeMultiplier', 'SpellbladeCooldown'],
  assertText: ['Spellblade'],
  build(unit, dv) {
    return spellblade(dv, {
      type: 'physical',
      amount: ({ unit: u }) => u.itemDamage(6662, 'SpellbladeDamage')
        ?? u.stats.baseOf('attackDamage') * dv.SpellbladeMultiplier,
    });
  },
});

add({
  id: 3087,
  name: 'Statikk Shiv',
  requires: ['ChainDamage', 'BonusEnergizedStacks'],
  assertText: ['Energized'],
  build(unit, dv) {
    return {
      /**
       * Electrospark fires on an Energized attack. The charge rate is not
       * published, so `energizedInterval` is configurable and defaults to 6
       * attacks; Electroshock grants extra stacks, shortening it in practice.
       */
      onHit: ({ unit: u, attackIndex }) => {
        const every = u.config?.energizedInterval ?? ENGINE_ASSUMPTIONS.energizedAttacks;
        if (attackIndex % every !== 0) return [];
        return [damage({
          amount: dv.ChainDamage, type: 'magic', source: 'Electrospark',
        })];
      },
    };
  },
});

add({
  id: 3003,
  name: "Archangel's Staff",
  requires: ['APFromMana'],
  assertText: ['Ability Power equal to'],
  build(unit, dv) {
    return {
      buildOrder: 20,
      onBuild(u) {
        // Awe converts a share of bonus mana into ability power.
        u.stats.add('abilityPower', u.stats.bonusOf('mana') * dv.APFromMana);
      },
    };
  },
});

/* ══════════════════════════════════════════ resistance shred and antiheal */

add({
  id: 8010,
  name: "Bloodletter's Curse",
  requires: ['ShredPerStack', 'MaxStacks', 'DebuffDuration'],
  assertText: ['Magic Resist'],
  build(unit, dv) {
    return {
      /**
       * Vile Decay is percent magic resist *reduction*: it lowers the target's
       * real MR, so it applies before any magic penetration in the mitigation
       * order, exactly as Black Cleaver does for armour.
       */
      onDamage({ target, result, unit: u }) {
        if (result.type !== 'magic') return;
        const stacks = Math.min(dv.MaxStacks, (u.state.counters.get('bloodletter') ?? 0) + 1);
        u.state.counters.set('bloodletter', stacks);
        target.mrPercentReduction = dv.ShredPerStack * stacks;
      },
      onKill: ({ unit: u }) => u.state.counters.delete('bloodletter'),
    };
  },
});

const antiheal = (id, name, dvKey) => add({
  id,
  name,
  requires: [dvKey, 'GrievousDuration'],
  assertText: ['Wounds'],
  build(unit, dv) {
    return {
      /** Grievous Wounds cuts the target's healing; no damage of its own. */
      healingReduction: dv[dvKey],
    };
  },
});

antiheal(3033, 'Mortal Reminder', 'GrievousAmount');
antiheal(6609, 'Chempunk Chainsword', 'GrievousAmount');

/* ══════════════════════════════════ defensive / utility, no damage added */

defensive(3102, "Banshee's Veil", 'Spell Shield',
  'Annul blocks the next enemy ability.');
defensive(3814, 'Edge of Night', 'Spell Shield',
  'Annul blocks the next enemy ability.');
defensive(2504, 'Kaenic Rookern', 'shield',
  'Magebane grants a large magic shield after avoiding magic damage.');
defensive(6673, 'Immortal Shieldbow', 'Lifeline',
  'Lifeline shields when dropping below a health threshold.');
defensive(3137, 'Cryptbloom', 'heal',
  'Life from Death heals allies after a takedown; no damage component.');
defensive(4629, 'Cosmic Drive', 'Move Speed',
  'Spelldance grants move speed on damaging champions.');
defensive(6694, "Serylda's Grudge", 'Slow',
  'Bitter Cold slows low-health targets. Its armour penetration is a plain stat.');

export const ITEM_SPECS = ITEMS;

export const UNMODELABLE_ITEMS = [
  {
    id: 3095,
    name: 'Stormrazor',
    reason: 'Energized bolt damage is absent from dataValues and the description ' +
            'renders it with the number stripped',
  },
];
