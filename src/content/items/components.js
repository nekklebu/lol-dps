import { defineItem, damage, atCeiling } from '../schema.js';

/**
 * Components, boots and consumables.
 *
 * Mostly small effects, but several matter for real builds: Haunting Guise
 * amplifies damage, Mejai's and Dark Seal convert stacks into ability power,
 * and boots carry damage reduction that changes effective health.
 */

const ITEMS = [];
const add = (spec) => { ITEMS.push(defineItem(spec)); };

/* ═════════════════════════════════════════════════════════════ damage */

add({
  id: 2508,
  name: 'Fated Ashes',
  requires: ['BurnFlatDamagePerSecond', 'BurnDuration', 'TickFrequency'],
  assertText: ['bonus magic damage'],
  build(unit, dv) {
    return {
      /** Inflame burns after ability damage, refreshed on each application. */
      tick({ unit: u, time }) {
        const last = u.state.counters.get('fatedAshes') ?? -Infinity;
        if (time - last < dv.TickFrequency) return [];
        u.state.counters.set('fatedAshes', time);
        return [damage({
          amount: dv.BurnFlatDamagePerSecond * dv.TickFrequency,
          type: 'magic',
          source: 'Inflame',
          tags: ['DoT'],
        })];
      },
    };
  },
});

add({
  id: 3076,
  name: 'Bramble Vest',
  requires: ['BaseDamage', 'GrievousAmount'],
  assertText: ['Wounds'],
  build(unit, dv) {
    return {
      /** Thorns damages the *attacker*, so it adds nothing to outgoing damage. */
      healingReduction: dv.GrievousAmount,
      reflectDamage: dv.BaseDamage,
      singleTargetContribution: 0,
    };
  },
});

/* ═══════════════════════════════════════════════════════════════ amps */

add({
  id: 3147,
  name: 'Haunting Guise',
  requires: ['DamageIncreasePerSecond', 'DamageIncreaseMax'],
  assertText: ['bonus damage'],
  build(unit, dv) {
    return {
      /** Madness ramps with time in combat, capped -- the Liandry's component. */
      amps: ({ time }) => [Math.min(
        dv.DamageIncreaseMax, dv.DamageIncreasePerSecond * Math.floor(time))],
    };
  },
});

add({
  id: 3168,
  name: 'Immortal Path',
  requires: ['DamageMod', 'HealingMod', 'OmnivampOnTakedown', 'MaxStacks'],
  assertText: ['above half Health', 'increased damage'],
  build(unit, dv) {
    return {
      /**
       * "Now and Forever" grants increased damage only *while above half
       * health*, and swaps to increased healing below it. Applying the damage
       * half unconditionally credited it in every situation, including the ones
       * where the item is doing the opposite thing.
       */
      amps: (ctx) => {
        // Above half health is the damage-maximising branch, so a ceiling takes
        // it; a simulation uses the configured health instead.
        if (atCeiling(ctx)) return [dv.DamageMod];
        return (ctx.unit.config?.selfHealthPct ?? 1) > 0.5 ? [dv.DamageMod] : [];
      },
      onBuild(u) {
        const stacks = u.config?.takedownStacks ?? 0;
        if (stacks > 0) {
          u.stats.add('omnivamp', dv.OmnivampOnTakedown * Math.min(stacks, dv.MaxStacks));
        }
      },
    };
  },
});

/* ══════════════════════════════════════════════════ stat conversions */

const glory = (id, name) => add({
  id,
  name,
  requires: ['APPerGlory', 'MaxGloryStacks'],
  assertText: ['Glory'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Glory accumulates from takedowns, so it is zero by default.
        const stacks = Math.min(u.config?.gloryStacks ?? 0, dv.MaxGloryStacks);
        if (stacks > 0) u.stats.add('abilityPower', dv.APPerGlory * stacks);
      },
    };
  },
});

glory(3041, "Mejai's Soulstealer");
glory(1082, 'Dark Seal');

add({
  id: 3170,
  name: 'Swiftmarch',
  requires: ['MSAdaptiveRatio', 'SlowResistTooltip'],
  assertText: ['Move Speed'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Noxian Fervor converts a share of move speed into adaptive force.
        const force = u.stats.totalOf('moveSpeed') * dv.MSAdaptiveRatio;
        if (u.stats.bonusOf('attackDamage') >= u.stats.totalOf('abilityPower')) {
          u.stats.add('attackDamage', force);
        } else {
          u.stats.add('abilityPower', force * (5 / 3));
        }
      },
    };
  },
});

add({
  id: 1083,
  name: 'Cull',
  requires: ['OnHitHeal'],
  assertText: ['On-Hit'],
  build(unit, dv) {
    return {
      /** Reap heals on hit; sustain rather than damage. */
      onHitHealing: dv.OnHitHeal,
      singleTargetContribution: 0,
    };
  },
});

/* ════════════════════════════════════════════════ incoming mitigation */

add({
  id: 3047,
  name: 'Plated Steelcaps',
  assertText: ['Attacks'],
  build() {
    return {
      /** Plating reduces damage taken from attacks; survivability only. */
      incomingAttackReduction: 0.1,
      singleTargetContribution: 0,
    };
  },
});

add({
  id: 3174,
  name: 'Armored Advance',
  requires: ['DamageReduction'],
  assertText: ['Attacks'],
  build(unit, dv) {
    return {
      incomingAttackReduction: dv.DamageReduction,
      singleTargetContribution: 0,
    };
  },
});

add({
  id: 3082,
  name: "Warden's Mail",
  requires: ['BlockBase', 'MaxHPRatio'],
  assertText: ['Attacks'],
  build(unit, dv) {
    return {
      incomingAttackFlatBlock: dv.BlockBase,
      singleTargetContribution: 0,
    };
  },
});

/* ═════════════════════════════════════════════════ antiheal components */

const antiheal = (id, name) => add({
  id,
  name,
  requires: ['GrievousAmount', 'GrievousDuration'],
  assertText: ['Wounds'],
  build(unit, dv) {
    return { healingReduction: dv.GrievousAmount, singleTargetContribution: 0 };
  },
});

antiheal(3123, "Executioner's Calling");
antiheal(3916, 'Oblivion Orb');

/* ══════════════════════════════════════════ no damage / not modellable */

const utility = (id, name, notes, assertText) => add({
  id, name, assertText: assertText ? [assertText] : [],
  build: () => ({ notes, singleTargetContribution: 0 }),
});

// Passives whose magnitude Riot does not publish.
utility(3057, 'Sheen', 'Spellblade damage ratio is absent from dataValues; only its cooldown ships.', 'Spellblade');
utility(3145, 'Hextech Alternator', 'Revved damage is absent from dataValues.', 'magic damage');
utility(3144, "Scout's Slingshot", 'Bullseye damage is absent from dataValues.', 'magic damage');
utility(6660, "Bami's Cinder", 'Immolate per-tick damage is absent from dataValues.', 'Immolate');
utility(3077, 'Tiamat', 'Cleave damages enemies around the target, adding nothing single-target.', 'Cleave');

// Defensive components.
utility(3155, 'Hexdrinker', 'Lifeline shields against magic damage below a health threshold.', 'Lifeline');
utility(4632, 'Verdant Barrier', 'Annul blocks the next enemy ability.', 'Spell Shield');
utility(2420, "Seeker's Armguard", 'Single-use stasis.', 'Stasis');
utility(2421, 'Shattered Armguard', 'The stasis has been consumed; stats only.');
utility(3140, 'Quicksilver Sash', 'Removes crowd control.', 'Quicksilver');
utility(3173, 'Chainlaced Crushers', 'Shields after taking magic damage; boots.');
utility(2051, "Guardian's Horn", 'Blocks a small amount of incoming damage and regenerates health.');
utility(3112, "Guardian's Orb", 'Restores mana and regenerates; no combat damage.');

// Mana and sustain components.
utility(3803, 'Catalyst of Aeons', 'Eternity restores mana from damage taken and heals on cast.', 'Eternity');
utility(3802, 'Lost Chapter', 'Enlighten restores mana on level up.', 'Enlighten');
utility(3070, 'Tear of the Goddess', 'Manaflow accumulates maximum mana.', 'Manaflow');
utility(6620, 'Echoes of Helia', 'Soul Siphon converts stored damage into ally healing.', 'Soul Siphon');

// Starter and utility.
utility(1054, "Doran's Shield", 'Regenerates after taking champion damage; bonus damage to minions only.');
utility(1120, "Doran's Helm", 'Bonus damage applies to minions only.');
utility(1056, "Doran's Ring", 'Restores mana; bonus damage applies to minions only.');
utility(3009, 'Boots of Swiftness', 'Move speed and slow resistance.');
utility(3158, 'Ionian Boots of Lucidity', 'Summoner spell haste; no combat damage.');
utility(3171, 'Crimson Lucidity', 'Summoner haste and move speed on empowered summoners.');
utility(3008, 'Gluttonous Greaves', 'Omnivamp accumulates from takedowns.', 'Omnivamp');

// Jungle pets, support quest items, consumables and trinkets.
for (const [id, name] of [
  [1101, 'Scorchclaw Pup'], [1102, 'Gustwalker Hatchling'], [1103, 'Mosstomper Seedling'],
]) utility(id, name, 'Jungle pet: smite companion, no champion damage contribution.');

for (const [id, name] of [
  [3869, 'Celestial Opposition'], [3870, 'Dream Maker'], [3871, "Zaz'Zak's Realmspike"],
  [3876, 'Solstice Sleigh'], [3877, 'Bloodsong'],
]) utility(id, name, 'Support quest item: ally-facing effects.');

for (const [id, name] of [
  [2138, 'Elixir of Iron'], [2139, 'Elixir of Sorcery'], [2140, 'Elixir of Wrath'],
]) utility(id, name, 'Consumable: grants temporary stats that are not in dataValues.');

for (const [id, name] of [
  [2031, 'Refillable Potion'], [2003, 'Health Potion'], [2055, 'Control Ward'],
  [3340, 'Stealth Ward'], [3363, 'Farsight Alteration'], [3364, 'Oracle Lens'],
  [2141, 'Cappa Juice'],
]) utility(id, name, 'Consumable or trinket: no combat stats.');

add({
  id: 1043,
  name: 'Recurve Bow',
  requires: ['OnHitDamage'],
  assertText: ['On-Hit'],
  build(unit, dv) {
    return {
      onHit: () => [damage({
        amount: dv.OnHitDamage, type: 'physical', source: 'Sting',
      })],
    };
  },
});

utility(3044, 'Phage', 'Rage grants move speed on attacking; no damage.', 'Move Speed');

// Champion-restricted trinkets: utility only.
utility(3330, 'Scarecrow Effigy', 'Fiddlesticks trinket: places a decoy, no damage.');
utility(3599, "Kalista's Black Spear", 'Kalista trinket: bonds an ally, no damage of its own.');

export const ITEM_SPECS = ITEMS;
export const UNMODELABLE_ITEMS = [];
