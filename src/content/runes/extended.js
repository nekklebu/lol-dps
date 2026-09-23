import { defineRune, damage, isRanged, runeActive, runeEnvironment, atCeiling } from '../schema.js';
import { parse, tryParse, byLevel, offCooldown, adaptiveType, addAdaptiveForce } from './core.js';

/**
 * The remaining runes.
 *
 * As in core.js, every number is parsed out of the live description rather than
 * hardcoded, so a retune flows through automatically and a rewording fails
 * loudly instead of going stale.
 *
 * Runes with no combat effect still get a spec. "This rune grants vision and
 * nothing else" is information the optimizer needs; without it, an unmodelled
 * rune and a genuinely useless one look identical.
 */

const RUNES = [];
const add = (spec) => { RUNES.push(defineRune(spec)); };

/* ═════════════════════════════════════════════════════════ keystones */

add({
  id: 8214,
  name: 'Summon Aery',
  assertText: ['sends Aery'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /dealing (\d+)\s*-\s*(\d+) based on level/i, 'damage range');
    const [apRatio] = parse(rune, /\(\+([\d.]+) AP\)/i, 'AP ratio');
    const [adRatio] = parse(rune, /\(\+([\d.]+) bonus AD\)/i, 'AD ratio');
    /*
     * Aery must return before she can be sent again, so she is not per-hit.
     * Abilities send her as well as attacks -- the text says so, and she is a
     * mage's keystone -- but only attacks did, so an ability-first kit barely
     * sent her at all.
     */
    const send = ({ unit: u, time }) => {
      if (!offCooldown(u, 'aery', time, 2)) return [];
      return [damage({
        amount: byLevel(lo, hi, u.level)
          + apRatio * u.stats.totalOf('abilityPower')
          + adRatio * u.stats.bonusOf('attackDamage'),
        type: adaptiveType(u),
        source: 'Summon Aery',
      })];
    };
    return { onHit: send, onAbilityHit: send };
  },
});

add({
  id: 8437,
  name: 'Grasp of the Undying',
  assertText: ['max health'],
  build(unit, rune) {
    const [pct] = parse(rune, /bonus magic damage equal to ([\d.]+)% of your max health/i, 'damage');
    const [interval] = parse(rune, /Every (\d+)s in combat/i, 'interval');
    const [rangedMod] = tryParse(rune, /Ranged Champions:[^.]*?(\d+)% effective/i) ?? [100];
    const effectiveness = isRanged(unit) ? rangedMod / 100 : 1;
    return {
      onHit: ({ unit: u, time }) => {
        if (!offCooldown(u, 'grasp', time, interval)) return [];
        return [damage({
          amount: u.stats.totalOf('maxHealth') * (pct / 100) * effectiveness,
          type: 'magic',
          source: 'Grasp of the Undying',
        })];
      },
    };
  },
});

add({
  id: 9923,
  name: 'Hail of Blades',
  assertText: ['Attack Speed', 'true damage'],
  build(unit, rune) {
    const [melee, ranged] = parse(
      rune, /Gain (\d+)% \((\d+)% for ranged champions\) Attack Speed/i, 'attack speed');
    const [attacks] = parse(rune, /up to (\d+) attacks/i, 'attack count');
    const [lo, hi] = parse(rune, /On-Hit Damage:\s*(\d+)\s*-\s*(\d+)/i, 'on-hit damage');
    const [adRatio] = parse(rune, /\(\+([\d.]+) bonus AD/i, 'AD ratio');
    const [apRatio] = parse(rune, /([\d.]+) AP\)/i, 'AP ratio');
    const asBonus = (isRanged(unit) ? ranged : melee) / 100;
    const [cd] = tryParse(rune, /Cooldown:\s*(\d+(?:\.\d+)?)s/i) ?? [10];
    /*
     * The first attack on a champion opens a window of `attacks` empowered
     * attacks, and the rune then waits out its cooldown. Walked in attack order
     * by both the simulator and the ceiling's attack chain.
     */
    const open = (u, key, time) => {
      let w = u.state.buffs.get(key);
      if (w && w.used >= attacks) { u.state.buffs.delete(key); w = null; }
      if (!w) {
        const last = u.state.counters.get(`${key}:start`) ?? -Infinity;
        if (time - last < cd) return null;
        w = { used: 0 };
        u.state.buffs.set(key, w);
        u.state.counters.set(`${key}:start`, time);
      }
      return w;
    };
    return {
      /*
       * The attack speed belongs to the three attacks, not the fight. It was
       * added to the stat block, so Hail of Blades was a permanent 90% attack
       * speed rune -- a level 18 Kha'Zix attacked seven times in ten seconds
       * instead of four.
       *
       * "Allows you to temporarily exceed the Attack Speed limit."
       */
      exceedsAttackSpeedCap: true,
      attackSpeedBonusPct: (ctx) => {
        if (!runeActive(ctx, 'hailOfBladesActive')) return 0;
        const { unit: u, time } = ctx;
        // The ceiling's attack chain is walked before any on-hit fires, so it
        // keeps its own window; the rule is the same.
        if (atCeiling(ctx)) {
          const w = open(u, 'hobChain', time);
          if (!w) return 0;
          w.used += 1;
          return w.used < attacks ? asBonus : 0;
        }
        const w = u.state.buffs.get('hob');
        return w && w.used < attacks ? asBonus : 0;
      },
      onHit: (ctx) => {
        const { unit: u, time } = ctx;
        if (!runeActive(ctx, 'hailOfBladesActive')) return [];
        const w = open(u, 'hob', time);
        if (!w) return [];
        w.used += 1;
        return [damage({
          amount: byLevel(lo, hi, u.level)
            + adRatio * u.stats.bonusOf('attackDamage')
            + apRatio * u.stats.totalOf('abilityPower'),
          type: 'true',
          source: 'Hail of Blades',
        })];
      },
    };
  },
});

add({
  id: 8369,
  name: 'First Strike',
  assertText: ['extra damage against champions'],
  build(unit, rune) {
    const [pct] = parse(rune, /deal (\d+)% extra damage against champions/i, 'amp');
    const [duration] = parse(rune, /First Strike for (\d+) seconds/i, 'duration');
    return {
      /** First Strike amplifies everything for a window at the start of a fight. */
      amps: ({ time }) => (time <= duration ? [pct / 100] : []),
    };
  },
});

add({
  id: 8124,
  name: 'Predator',
  assertText: ['bonus adaptive damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)-(\d+) \(\+[\d.]+ bonus AD\)/i, 'damage range');
    const [adRatio] = parse(rune, /\(\+([\d.]+) bonus AD\)/i, 'AD ratio');
    const [apRatio] = parse(rune, /\(\+([\d.]+) AP\)/i, 'AP ratio');
    return {
      /** Predator fires once when the boot active ends on a damaging hit. */
      onHit: (ctx) => {
        const { unit: u } = ctx;
        if (u.state.counters.get('predator')) return [];
        if (!runeActive(ctx, 'predatorActive')) return [];
        u.state.counters.set('predator', 1);
        return [damage({
          amount: byLevel(lo, hi, u.level)
            + adRatio * u.stats.bonusOf('attackDamage')
            + apRatio * u.stats.totalOf('abilityPower'),
          type: adaptiveType(u),
          source: 'Predator',
        })];
      },
    };
  },
});

add({
  id: 8439,
  name: 'Aftershock',
  assertText: ['magic damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /Damage:\s*(\d+)\s*-\s*(\d+)/i, 'damage range');
    const [hpRatio] = parse(rune, /\(\+(\d+)% of your bonus health\)/i, 'health ratio');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      /** Requires immobilising a champion, so it is off unless declared. */
      onHit: (ctx) => {
        const { unit: u, time } = ctx;
        if (!runeActive(ctx, 'immobilisedTarget')) return [];
        if (!offCooldown(u, 'aftershock', time, cd)) return [];
        return [damage({
          amount: byLevel(lo, hi, u.level)
            + u.stats.bonusOf('maxHealth') * (hpRatio / 100),
          type: 'magic',
          source: 'Aftershock',
        })];
      },
    };
  },
});

/* ══════════════════════════════════════════════════════ minor damage */

add({
  id: 8992,
  name: 'Deathfire Touch',
  assertText: ['magic damage per second'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)\s*-\s*(\d+) based on level/i, 'burn range');
    const [apRatio] = parse(rune, /\(\+([\d.]+)% AP\)/i, 'AP ratio');
    const [adRatio] = parse(rune, /\(\+([\d.]+)% bonus AD\)/i, 'AD ratio');
    return {
      /** A burn refreshed by ability damage; modelled at sustained uptime. */
      tick({ unit: u, time }) {
        if (!offCooldown(u, 'deathfire', time, 0.5)) return [];
        const perSecond = byLevel(lo, hi, u.level)
          + (apRatio / 100) * u.stats.totalOf('abilityPower')
          + (adRatio / 100) * u.stats.bonusOf('attackDamage');
        return [damage({
          amount: perSecond * 0.5, type: 'magic', source: 'Deathfire Touch', tags: ['DoT'],
        })];
      },
    };
  },
});

add({
  id: 8401,
  name: 'Shield Bash',
  assertText: ['bonus adaptive damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)\s*-\s*(\d+) \(\+[\d.]+% Bonus Health\)/i, 'damage range');
    const [hpRatio] = parse(rune, /\(\+([\d.]+)% Bonus Health\)/i, 'health ratio');
    return {
      /** Requires gaining a shield, so it is conditional on the build. */
      onHit: (ctx) => {
        const { unit: u } = ctx;
        if (!runeActive(ctx, 'shieldActive')) return [];
        return [damage({
          amount: byLevel(lo, hi, u.level)
            + u.stats.bonusOf('maxHealth') * (hpRatio / 100),
          type: adaptiveType(u),
          source: 'Shield Bash',
        })];
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════ stat runes */

add({
  id: 9105,
  name: 'Legend: Haste',
  assertText: ['ability haste', 'Legend stack'],
  build(unit, rune) {
    const [perStack, maxStacks] = parse(
      rune, /Gain ([\d.]+) basic ability haste for every Legend stack \(max (\d+) stacks\)/i,
      'haste per stack');
    return {
      onBuild(u) {
        const stacks = Math.min(u.config?.legendStacks ?? maxStacks, maxStacks);
        // "basic ability haste": the ultimate's cooldown does not read it.
        u.stats.add('basicAbilityHaste', perStack * stacks);
      },
    };
  },
});

add({
  id: 9103,
  name: 'Legend: Bloodline',
  assertText: ['Life Steal', 'Legend stack'],
  build(unit, rune) {
    const [perStack, maxStacks] = parse(
      rune, /Gain ([\d.]+)% Life Steal for every Legend stack \(max (\d+) stacks\)/i,
      'life steal per stack');
    const [health] = tryParse(rune, /gain (\d+) max health/i) ?? [0];
    return {
      onBuild(u) {
        const stacks = Math.min(u.config?.legendStacks ?? maxStacks, maxStacks);
        u.stats.add('lifeSteal', (perStack / 100) * stacks);
        if (stacks >= maxStacks) u.stats.add('health', health);
      },
    };
  },
});

add({
  id: 8106,
  name: 'Ultimate Hunter',
  assertText: ['ultimate gains'],
  build(unit, rune) {
    const [base, perStack] = parse(
      rune, /ultimate gains (\d+) Ability Haste, plus an additional (\d+) Ability Haste per/i,
      'ultimate haste');
    const haste = base + perStack * (unit.config?.bountyStacks ?? 0);
    return {
      /** Ultimate-only haste: its own pool, read by the ultimate's cooldown alone. */
      onBuild: (u) => u.stats.add('ultimateHaste', haste),
    };
  },
});

add({
  id: 8210,
  name: 'Transcendence',
  assertText: ['Ability Haste'],
  build(unit, rune) {
    const flat = rune.longDesc.replace(/\s+/g, ' ');
    const rows = [...flat.matchAll(/Level (\d+): \+(\d+) Ability Haste/gi)];
    if (!rows.length) throw new Error('Transcendence: could not read its level table');
    return {
      onBuild(u) {
        for (const [, lvl, haste] of rows) {
          if (u.level >= Number(lvl)) u.stats.add('abilityHaste', Number(haste));
        }
      },
    };
  },
});

add({
  id: 8232,
  name: 'Waterwalking',
  assertText: ['Adaptive Force'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)\s*-\s*(\d+) Adaptive Force/i, 'adaptive force');
    return {
      /** Only active in the river, so it is off unless declared. */
      onBuild(u) {
        if (!runeEnvironment(u, 'inRiver')) return;
        addAdaptiveForce(u, byLevel(lo, hi, u.level));
      },
    };
  },
});

/** Runes granting a flat adaptive bonus per collected stack. */
const adaptiveStacks = (id, name, assertText) => add({
  id, name, assertText: [assertText],
  build(unit, rune) {
    const [ad, ap] = parse(
      rune, /adaptive bonus of ([\d.]+) Attack Damage or ([\d.]+) Ability Power/i,
      'adaptive bonus');
    // The completion bonus, stated either as force or as an explicit pair.
    const [force] = tryParse(rune, /additionally gain (\d+(?:\.\d+)?) adaptive force/i) ?? [0];
    const pair = tryParse(rune,
      /additionally gain an adaptive bonus of (\d+(?:\.\d+)?) Attack Damage,? or (\d+(?:\.\d+)?) Ability Power/i);
    const [cap] = tryParse(rune, /up to (\d+)/i) ?? tryParse(rune, /at (\d+) eyeballs/i) ?? [10];
    return {
      onBuild(u) {
        const stacks = Math.min(u.config?.adaptiveStacks ?? 0, cap);
        if (!stacks) return;
        const physical = adaptiveType(u) === 'physical';
        if (physical) u.stats.add('attackDamage', ad * stacks);
        else u.stats.add('abilityPower', ap * stacks);
        if (stacks < cap) return;
        if (pair) u.stats.add(physical ? 'attackDamage' : 'abilityPower', physical ? pair[0] : pair[1]);
        else addAdaptiveForce(u, force);
      },
    };
  },
});

adaptiveStacks(8120, 'Ghost Poro', 'adaptive bonus');
adaptiveStacks(8136, 'Zombie Ward', 'adaptive bonus');
adaptiveStacks(8138, 'Eyeball Collection', 'adaptive bonus');

add({
  id: 8316,
  name: 'Jack Of All Trades',
  assertText: ['Ability Haste'],
  build(unit, rune) {
    const [perStack] = parse(rune, /Each stack grants you (\d+) Ability Haste/i, 'haste per stack');
    const bonus = tryParse(rune, /Gain (\d+) or (\d+) bonus Adaptive Force at (\d+) and (\d+) stacks/i);
    return {
      onBuild(u) {
        // One stack per distinct stat granted by the build's items.
        const stats = new Set();
        for (const item of u.items) for (const k of Object.keys(item.stats)) stats.add(k);
        u.stats.add('abilityHaste', perStack * stats.size);
        // And Adaptive Force at the two thresholds, which was not modelled.
        if (bonus) {
          const [low, high, lowAt, highAt] = bonus;
          addAdaptiveForce(u, stats.size >= highAt ? high : stats.size >= lowAt ? low : 0);
        }
      },
    };
  },
});

add({
  id: 8429,
  name: 'Conditioning',
  assertText: ['Armor'],
  build(unit, rune) {
    const [armor, mr] = parse(rune, /\+(\d+) Armor and \+(\d+) Magic Resist/i, 'flat resists');
    const [pct] = parse(rune, /increase your Armor and Magic Resist by (\d+)%/i, 'resist amp');
    return {
      // A percentage of total resistances, so it reads them after the flat ones.
      buildOrder: 10,
      onBuild(u) {
        u.stats.add('armor', armor);
        u.stats.add('magicResist', mr);
        u.stats.add('armor', u.stats.totalOf('armor') * (pct / 100));
        u.stats.add('magicResist', u.stats.totalOf('magicResist') * (pct / 100));
      },
    };
  },
});

/** Stat shards and flat-stat runes, parsed straight from their one-line text. */
const flatStat = (id, name, re, apply) => add({
  id, name, assertText: [],
  build(unit, rune) {
    const values = parse(rune, re, `${name} value`);
    return { onBuild: (u) => apply(u, values, rune) };
  },
});

flatStat(5002, 'Armor', /\+(\d+(?:\.\d+)?) Armor/i, (u, [v]) => u.stats.add('armor', v));
flatStat(5003, 'Magic Resist', /\+(\d+(?:\.\d+)?) Magic Resist/i, (u, [v]) => u.stats.add('magicResist', v));
flatStat(5011, 'Health', /\+(\d+(?:\.\d+)?) Health/i, (u, [v]) => u.stats.add('health', v));
flatStat(5010, 'Move Speed', /\+(\d+(?:\.\d+)?)% Move Speed/i, (u, [v]) => u.stats.add('moveSpeedPct', v / 100));
flatStat(5013, 'Tenacity and Slow Resist', /\+(\d+(?:\.\d+)?)% Tenacity/i,
  (u, [v]) => { u.stats.add('tenacity', v / 100); u.stats.add('slowResist', v / 100); });

flatStat(5001, 'Health Scaling', /\+(\d+)-(\d+) Health/i,
  (u, [lo, hi]) => u.stats.add('health', byLevel(lo, hi, u.level)));
flatStat(5012, 'Resist Scaling', /\+(\d+)-(\d+) Armor and Magic Resist/i,
  (u, [lo, hi]) => {
    const v = byLevel(lo, hi, u.level);
    u.stats.add('armor', v);
    u.stats.add('magicResist', v);
  });

flatStat(8347, 'Cosmic Insight', /\+(\d+) Summoner Spell Haste \+(\d+) Item Haste/i,
  () => { /* summoner and item haste do not affect champion damage */ });

/* ══════════════════════════════════════════════════ no combat effect */

const utility = (id, name, notes) => add({
  id, name, assertText: [], build: () => ({ notes }),
});

utility(8009, 'Presence of Mind', 'Restores mana or energy on damaging champions.');
utility(8021, 'Fleet Footwork', 'Energized attacks heal and grant move speed; no damage.');
utility(8105, 'Relentless Hunter', 'Out-of-combat move speed per Bounty Hunter stack.');
utility(8134, 'Ingenious Hunter', 'Item haste; affects item actives rather than damage.');
utility(8135, 'Treasure Hunter', 'Grants gold on Bounty Hunter stacks.');
utility(8137, 'Sixth Sense', 'Reveals nearby wards.');
utility(8140, 'Grisly Mementos', 'Trinket or summoner haste.');
utility(8141, 'Deep Ward', 'Improves wards placed in the enemy jungle.');
utility(8226, 'Manaflow Band', 'Accumulates maximum mana and restores it out of combat.');
utility(8230, "Stormraider's Surge", 'Grants move speed and slow resistance after a burst of damage.');
utility(8234, 'Celerity', 'Amplifies movement bonuses.');
utility(8242, 'Unflinching', 'Grants resistances while crowd controlled.');
utility(8275, 'Nimbus Cloak', 'Move speed after casting a summoner spell.');
utility(8304, 'Magical Footwear', 'Free boots at a fixed time.');
utility(8306, 'Hextech Flashtraption', 'Replaces Flash while on cooldown.');
utility(8313, 'Triple Tonic', 'Grants elixirs at level milestones.');
utility(8321, 'Cash Back', 'Refunds gold on legendary purchases.');
utility(8339, 'Celestial Body', 'Grants health and reduces your damage before ten minutes.');
utility(8345, 'Biscuit Delivery', 'Biscuits restore health and mana and raise maximum health.');
utility(8351, 'Glacial Augment', 'Creates slowing zones on immobilising a champion.');
utility(8352, 'Time Warp Tonic', 'Potions restore part of their health instantly.');
utility(8359, 'Kleptomancy', 'Grants gold and consumables on attacks after a cast.');
utility(8360, 'Unsealed Spellbook', 'Allows swapping summoner spells.');
utility(8410, 'Approach Velocity', 'Move speed towards impaired enemies.');
utility(8430, 'Iron Skin', 'Grants armour, increased briefly after healing or shielding.');
utility(8435, 'Mirror Shell', 'Grants magic resist, increased briefly after healing or shielding.');
utility(8446, 'Demolish', 'Bonus damage to towers only; no champion damage.');
utility(8451, 'Overgrowth', 'Permanently accumulates maximum health from nearby deaths.');
utility(8453, 'Revitalize', 'Amplifies heals and shields on low-health targets.');
utility(8463, 'Font of Life', 'Heals allies when you impair an enemy.');
utility(8465, 'Guardian', 'Shields a guarded ally and yourself.');
utility(8472, 'Chrysalis', 'Converts starting health into adaptive force after takedowns.');
utility(9101, 'Absorb Life', 'Restores health on killing a unit.');
utility(9111, 'Triumph', 'Restores health and grants gold on takedowns.');

/**
 * Runes Riot currently ships with literal zero values ("+0% Attack Speed",
 * "+0-0 Health based on level"). They appear to be an unreleased set; there is
 * nothing to model until Riot publishes real numbers, and inventing values
 * would be worse than reporting the gap. Listed so the coverage report can
 * distinguish "not modelled yet" from "not modellable".
 */
export const UNMODELABLE_RUNES = [
  7000, 8004, 8006, 8007, 8016, 8109, 8114, 8115, 8127, 8205, 8207, 8208,
  8220, 8318, 8319, 8320, 8344, 8414, 8415, 8416, 8454,
];

export const RUNE_SPECS = RUNES;

/* ═══════════════════════════════════ sustain and mitigation from runes */

/**
 * Runes that heal or reduce damage taken. All three were registered as
 * utilities and contributed nothing to survivability, which is a headline
 * metric here rather than an afterthought.
 */
add({
  id: 8139,
  name: 'Taste of Blood',
  assertText: ['Heal'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /Healing:\s*(\d+)\s*-\s*(\d+)/i, 'healing range');
    const [adRatio] = parse(rune, /\+([\d.]+) bonus AD/i, 'AD ratio');
    const [apRatio] = parse(rune, /\+([\d.]+) AP/i, 'AP ratio');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      sustainAmount: ({ unit: u, duration }) => {
        const per = byLevel(lo, hi, u.level)
          + adRatio * u.stats.bonusOf('attackDamage')
          + apRatio * u.stats.totalOf('abilityPower');
        // Once per cooldown across the window.
        return per * Math.max(1, Math.floor((duration ?? 10) / cd));
      },
    };
  },
});

add({
  id: 8444,
  name: 'Second Wind',
  assertText: ['missing health'],
  build(unit, rune) {
    const [pct] = parse(rune, /heal for (\d+)% of your missing health/i, 'heal share');
    return {
      /*
       * A share of missing health, healed over a window. Assumes the trigger
       * has happened, as a rune's condition is; the health it acts on is
       * whatever `selfHealthPct` says, defaulting to full, where it correctly
       * heals nothing.
       */
      sustainAmount: ({ unit: u }) => {
        const hpPct = u.config?.selfHealthPct ?? 1;
        const missing = u.stats.totalOf('maxHealth') * Math.max(0, 1 - hpPct);
        return missing * (pct / 100);
      },
    };
  },
});

add({
  id: 8473,
  name: 'Bone Plating',
  assertText: ['less damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)\s*-\s*(\d+) \(based on level\) less damage/i, 'reduction');
    const [hits] = parse(rune, /next (\d+) spells or attacks/i, 'hit count');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      /** A flat reduction on a few incoming hits, once per cooldown. */
      incomingAttackFlatBlock: byLevel(lo, hi, unit.level) * hits / Math.max(1, cd),
    };
  },
});
