import { defineRune, damage, isRanged, runeActive, atCeiling } from '../schema.js';
import { ENGINE_ASSUMPTIONS } from '../../engine/constants.js';

/**
 * Rune behaviour specs.
 *
 * Runes ship no structured values -- only prose -- so every number here is
 * *parsed out of the live description* rather than hardcoded. If Riot retunes
 * Press the Attack from 8% to 6%, the parse picks it up automatically; if they
 * reword a rune so the pattern no longer matches, `parse()` throws and the
 * registry reports it instead of silently using a stale constant.
 */

/**
 * Normalise whitespace before matching. Riot's rune text carries stray double
 * spaces ("7% extra  damage against champions") and newlines between stat
 * lines, both of which silently break an otherwise correct pattern.
 */
const flatten = (s = '') => s.replace(/\s+/g, ' ').trim();

/** Pull a required pattern out of a rune description, or fail loudly. */
export function parse(rune, re, label) {
  const m = flatten(rune.longDesc).match(re);
  if (!m) {
    throw new Error(
      `${rune.name}: could not read ${label} from the live description ` +
      `(rune reworded or retuned) -- got: "${flatten(rune.longDesc).slice(0, 90)}..."`);
  }
  return m.slice(1).map(Number);
}

/** Optional parse: returns null rather than throwing. */
export function tryParse(rune, re) {
  const m = flatten(rune.longDesc).match(re);
  return m ? m.slice(1).map(Number) : null;
}

/** Level-scaling values are written as "40 - 160 (based on level)". */
export const byLevel = (from, to, level) => from + (to - from) * ((level - 1) / 17);

/**
 * Adaptive force -> stats. Riot's own rune text fixes the ratio: Absolute Focus
 * reads "up to 18 Attack Damage or 30 Ability Power", Gathering Storm
 * "48 AP or 29 AD" -- consistently AP = AD * 5/3.
 */
export const ADAPTIVE_AP_PER_AD = 5 / 3;

/**
 * Adaptive damage resolves to physical when the holder has at least as much
 * bonus AD as ability power, magic otherwise. Ties favour physical.
 */
export function adaptiveType(unit) {
  return unit.stats.bonusOf('attackDamage') >= unit.stats.totalOf('abilityPower')
    ? 'physical' : 'magic';
}

/** Shared helper for runes gated behind an internal cooldown. */
export const offCooldown = (unit, key, time, cd) => {
  const last = unit.state.counters.get(key) ?? -Infinity;
  if (time - last < cd) return false;
  unit.state.counters.set(key, time);
  return true;
};

const RUNES = [];
const add = (spec) => { RUNES.push(defineRune(spec)); };

/* ══════════════════════════════════════════════════════════════ keystones */

add({
  id: 8005,
  name: 'Press the Attack',
  assertText: ['3 consecutive basic attacks', 'amplifies your damage dealt'],
  build(unit, rune) {
    const [from, to] = parse(rune, /(\d+)\s*-\s*(\d+)\s*bonus adaptive damage/i, 'damage range');
    const [ampPct] = parse(rune, /amplifies your damage dealt by (\d+(?:\.\d+)?)%/i, 'amp');
    const hit = byLevel(from, to, unit.level);
    const amp = ampPct / 100;
    return {
      onHit: ({ unit: u, attackIndex }) => {
        if (attackIndex % 3 !== 0) return [];
        u.state.buffs.set('pta', { amp });
        return [damage({ amount: hit, type: adaptiveType(u), source: 'Press the Attack' })];
      },
      /*
       * The amplification lasts until you leave combat, so it has no expiry --
       * but it only exists once three attacks have landed, and potential damage
       * deals every ability before the first attack is counted. That ordering
       * left the ceiling with no amplification on ability damage at all, on the
       * keystone most builds here recommend. At the ceiling the three attacks
       * are assumed, as the rune's condition is; the simulator still earns it.
       */
      amps: (ctx) => {
        if (atCeiling(ctx)) return [amp];
        return ctx.unit.state.buffs.has('pta') ? [amp] : [];
      },
    };
  },
});

add({
  id: 8008,
  name: 'Lethal Tempo',
  assertText: ['Attack Speed for', 'bonus adaptive damage'],
  build(unit, rune) {
    const [melee, ranged, , maxStacks] = parse(
      rune,
      /\[(\d+(?:\.\d+)?)% Melee \|\| (\d+(?:\.\d+)?)% Ranged\] Attack Speed for (\d+) seconds, up to (\d+)/i,
      'attack speed per stack');
    const dmg = parse(
      rune,
      /\[(\d+)\s*-\s*(\d+) Melee \|\| (\d+)\s*-\s*(\d+) Ranged\] bonus adaptive damage/i,
      'on-attack damage');
    const ranged_ = isRanged(unit);
    const perStack = (ranged_ ? ranged : melee) / 100;
    const [lo, hi] = ranged_ ? [dmg[2], dmg[3]] : [dmg[0], dmg[1]];

    return {
      onBuild(u) {
        // Lethal Tempo gains one stack per attack and the buff is live for the
        // whole fight, so what matters is the average across it, not the count
        // standing at the end.
        u.stats.add('attackSpeedPct', perStack * u.averageStacks(maxStacks, 1));
      },
      /**
       * At max stacks, every attack deals bonus adaptive damage, increased by
       * 1% per 1% bonus attack speed.
       */
      onHit: ({ unit: u, attackIndex }) => {
        /*
         * Only once the stacks are actually there. Lethal Tempo gains one stack
         * per attack, so the bonus cannot apply before the maxStacks-th attack
         * -- a mechanical gate, not a situational one, and so it holds even at
         * the ceiling. Firing it from the first attack handed a full-ramp bonus
         * to three-second burst windows the rune never reaches.
         */
        if ((attackIndex ?? Infinity) < maxStacks) return [];
        const base = byLevel(lo, hi, u.level);
        const bonusAs = u.stats.bonusOf('attackSpeed') / u.stats.base.attackSpeedRatio;
        return [damage({
          amount: base * (1 + Math.max(0, bonusAs)),
          type: adaptiveType(u),
          source: 'Lethal Tempo',
        })];
      },
    };
  },
});

add({
  id: 8112,
  name: 'Electrocute',
  assertText: ['3 separate attacks or abilities'],
  build(unit, rune) {
    const [lo, hi, adRatio, apRatio] = parse(
      rune, /Damage:\s*(\d+)\s*-\s*(\d+)\s*\(\+([\d.]+) bonus AD,\s*\+([\d.]+) AP\)/i, 'damage');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      onHit: ({ unit: u, target, time, attackIndex }) => {
        if (attackIndex % 3 !== 0) return [];
        if (!offCooldown(u, 'electrocute', time, cd)) return [];
        const amount = byLevel(lo, hi, u.level)
          + adRatio * u.stats.bonusOf('attackDamage')
          + apRatio * u.stats.totalOf('abilityPower');
        return [damage({ amount, type: adaptiveType(u), source: 'Electrocute' })];
      },
    };
  },
});

add({
  id: 8128,
  name: 'Dark Harvest',
  assertText: ['below 50% health', 'per soul'],
  build(unit, rune) {
    const [base, perSoul] = parse(
      rune, /damage:\s*(\d+)\s*\(\+(\d+) damage per soul\)/i, 'base damage');
    const [adRatio] = parse(rune, /\(\+([\d.]+) bonus AD\)/i, 'AD ratio');
    const [apRatio] = parse(rune, /\(\+([\d.]+) AP\)/i, 'AP ratio');
    const [threshold] = parse(rune, /below (\d+)% health/i, 'health threshold');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      onHit: (ctx) => {
        const { unit: u, target, time } = ctx;
        const hpPct = target.maxHealth > 0 ? target.currentHealth / target.maxHealth : 1;
        // Assumed executable: that is what the rune is taken for.
        if (!runeActive(ctx, 'darkHarvestExecutable') && hpPct >= threshold / 100) return [];
        if (!offCooldown(u, 'darkHarvest', time, cd)) return [];
        const souls = u.config?.darkHarvestSouls ?? 0;
        const amount = base + perSoul * souls
          + adRatio * u.stats.bonusOf('attackDamage')
          + apRatio * u.stats.totalOf('abilityPower');
        return [damage({ amount, type: adaptiveType(u), source: 'Dark Harvest' })];
      },
    };
  },
});

add({
  id: 8229,
  name: 'Arcane Comet',
  assertText: ['Adaptive Damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /Adaptive Damage:\s*(\d+)\s*-\s*(\d+)/i, 'damage range');
    const [apRatio, adRatio] = parse(
      rune, /\(\+([\d.]+) AP and \+([\d.]+) bonus AD\)/i, 'ratios');
    // "Cooldown: 20 - 8s" -- shortens with level, and it is a real gate: Comet
    // does not fire on every ability, so an ungated hook would have counted one
    // proc per cast once the hook was given a call site.
    const [cdLo, cdHi] = parse(rune, /Cooldown:\s*(\d+)\s*-\s*(\d+)s/i, 'cooldown');
    return {
      onAbilityHit: ({ unit: u, time }) => {
        if (!offCooldown(u, 'arcaneComet', time, byLevel(cdLo, cdHi, u.level))) return [];
        return [damage({
          amount: byLevel(lo, hi, u.level)
            + adRatio * u.stats.bonusOf('attackDamage')
            + apRatio * u.stats.totalOf('abilityPower'),
          type: adaptiveType(u),
          source: 'Arcane Comet',
        })];
      },
    };
  },
});

add({
  id: 8010,
  name: 'Conqueror',
  assertText: ['stacks of Conqueror', 'Adaptive Force per stack'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /gaining ([\d.]+)-([\d.]+) Adaptive Force per stack/i, 'adaptive force');
    const [maxStacks] = parse(rune, /Stacks up to (\d+) times/i, 'max stacks');
    const perStack = byLevel(lo, hi, unit.level);
    return {
      onBuild(u) {
        /*
         * Conqueror accrues per damaging event: two stacks for melee, one per
         * basic attack for ranged. Assuming maximum stacks regardless of fight
         * length let it win three-second burst comparisons on champions who
         * cannot realistically stack it at all.
         */
        const perEvent = isRanged(u) ? 1 : 2;
        const stacks = u.config?.conquerorStacks
          ?? u.averageStacks(maxStacks, perEvent);
        const force = perStack * stacks;
        if (adaptiveType(u) === 'physical') u.stats.add('attackDamage', force);
        else u.stats.add('abilityPower', force * ADAPTIVE_AP_PER_AD);
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════════ minor damage */

add({
  id: 8143,
  name: 'Sudden Impact',
  assertText: ['True Damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /bonus (\d+)\s*-\s*(\d+) True Damage/i, 'damage range');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      onHit: (ctx) => {
        const { unit: u, time } = ctx;
        if (!runeActive(ctx, 'suddenImpactActive')) return [];
        if (!offCooldown(u, 'suddenImpact', time, cd)) return [];
        return [damage({
          amount: byLevel(lo, hi, u.level), type: 'true', source: 'Sudden Impact',
        })];
      },
    };
  },
});

add({
  id: 8126,
  name: 'Cheap Shot',
  assertText: ['bonus true damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /deals (\d+)\s*-\s*(\d+) bonus true damage/i, 'damage range');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      /** Requires the target to be impaired; off unless the caller says so. */
      onHit: (ctx) => {
        const { unit: u, time } = ctx;
        if (!runeActive(ctx, 'targetImpaired')) return [];
        if (!offCooldown(u, 'cheapShot', time, cd)) return [];
        return [damage({ amount: byLevel(lo, hi, u.level), type: 'true', source: 'Cheap Shot' })];
      },
    };
  },
});

add({
  id: 8237,
  name: 'Scorch',
  assertText: ['bonus magic damage'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)\s*-\s*(\d+) bonus magic damage/i, 'damage range');
    const [cd] = parse(rune, /Cooldown:\s*(\d+)s/i, 'cooldown');
    return {
      onAbilityHit: ({ unit: u, time }) => {
        if (!offCooldown(u, 'scorch', time, cd)) return [];
        return [damage({ amount: byLevel(lo, hi, u.level), type: 'magic', source: 'Scorch' })];
      },
    };
  },
});

/* ═════════════════════════════════════════════════════════════════ amps */

add({
  id: 8014,
  name: 'Coup de Grace',
  assertText: ['more damage to champions who have less than'],
  build(unit, rune) {
    const [pct, threshold] = parse(
      rune, /Deal (\d+(?:\.\d+)?)% more damage to champions who have less than (\d+)%/i,
      'amp and threshold');
    return {
      amps: (ctx) => {
        if (runeActive(ctx, 'coupDeGraceInRange')) return [pct / 100];
        const hpPct = ctx.target.maxHealth > 0
          ? ctx.target.currentHealth / ctx.target.maxHealth : 1;
        return hpPct < threshold / 100 ? [pct / 100] : [];
      },
    };
  },
});

add({
  id: 8017,
  name: 'Cut Down',
  assertText: ['more damage to champions who have more than'],
  build(unit, rune) {
    const [pct, threshold] = parse(
      rune, /Deal (\d+(?:\.\d+)?)% more damage to champions who have more than (\d+)%/i,
      'amp and threshold');
    return {
      amps: (ctx) => {
        if (runeActive(ctx, 'cutDownInRange')) return [pct / 100];
        const hpPct = ctx.target.maxHealth > 0
          ? ctx.target.currentHealth / ctx.target.maxHealth : 1;
        return hpPct > threshold / 100 ? [pct / 100] : [];
      },
    };
  },
});

add({
  id: 8299,
  name: 'Last Stand',
  assertText: ['increased damage to champions while you are below'],
  build(unit, rune) {
    const [lo, hi] = parse(rune, /(\d+)%\s*-\s*(\d+)%\s*increased damage/i, 'amp range');
    const [startPct, maxPct] = parse(
      rune, /below (\d+)% health[\s\S]*?Max damage gained at (\d+)% health/i, 'health window');
    return {
      amps: (ctx) => {
        // Takes the maximum of the range, reached at low health.
        if (runeActive(ctx, 'lastStandInRange')) return [hi / 100];
        const hpPct = ctx.unit.config?.selfHealthPct ?? 1;
        if (hpPct >= startPct / 100) return [];
        const t = Math.min(1, (startPct / 100 - hpPct) / ((startPct - maxPct) / 100));
        return [(lo + (hi - lo) * t) / 100];
      },
    };
  },
});

add({
  id: 8224,
  name: 'Axiom Arcanist',
  assertText: ['Ultimate has'],
  build(unit, rune) {
    const [pct] = parse(rune, /Ultimate has (\d+(?:\.\d+)?)% increased damage/i, 'ult amp');
    return {
      /** Applies only to ultimate damage; the sim tags ability sources. */
      amps: ({ source }) => (source?.startsWith('R ') ? [pct / 100] : []),
    };
  },
});

/* ═══════════════════════════════════════════════════════════ stat runes */

add({
  id: 9104,
  name: 'Legend: Alacrity',
  assertText: ['attack speed', 'Legend stack'],
  build(unit, rune) {
    const [base] = parse(rune, /Gain (\d+(?:\.\d+)?)% attack speed/i, 'base attack speed');
    const [perStack, maxStacks] = parse(
      rune, /additional (\d+(?:\.\d+)?)% for every Legend stack \(max (\d+) stacks\)/i,
      'per-stack attack speed');
    return {
      onBuild(u) {
        const stacks = u.config?.legendStacks ?? maxStacks;
        u.stats.add('attackSpeedPct', (base + perStack * Math.min(stacks, maxStacks)) / 100);
      },
    };
  },
});

add({
  id: 8233,
  name: 'Absolute Focus',
  assertText: ['above', 'adaptive bonus'],
  build(unit, rune) {
    const [ad, ap] = parse(
      rune, /up to (\d+(?:\.\d+)?) Attack Damage or (\d+(?:\.\d+)?) Ability Power/i, 'adaptive bonus');
    const atL1 = tryParse(rune, /Grants (\d+(?:\.\d+)?) Attack Damage or (\d+(?:\.\d+)?) Ability Power at level 1/i);
    const [threshold] = parse(rune, /above (\d+)% health/i, 'health threshold');
    return {
      onBuild(u) {
        const hpPct = u.config?.selfHealthPct ?? 1;
        if (hpPct < threshold / 100) return;
        const adAt1 = atL1 ? atL1[0] : 0;
        const apAt1 = atL1 ? atL1[1] : 0;
        if (adaptiveType(u) === 'physical') u.stats.add('attackDamage', byLevel(adAt1, ad, u.level));
        else u.stats.add('abilityPower', byLevel(apAt1, ap, u.level));
      },
    };
  },
});

add({
  id: 8236,
  name: 'Gathering Storm',
  assertText: ['Every 10 min'],
  build(unit, rune) {
    return {
      /**
       * Scales with game time, not level. `gameMinutes` selects the tier; the
       * per-tier values are read from the rune's own table.
       */
      onBuild(u) {
        // Defaults to the clock implied by the champion's level: a rune bought
        // for late-game scaling must not be scored as though the game just began.
        const minutes = u.config?.gameMinutes ?? ENGINE_ASSUMPTIONS.minutesAtLevel(u.level);
        const tier = Math.floor(minutes / 10);
        if (tier < 1) return;
        const rows = [...flatten(rune.longDesc).matchAll(/(\d+) min:\s*\+?\s*(\d+) AP or (\d+) AD/gi)];
        const row = rows[Math.min(tier, rows.length) - 1];
        if (!row) return;
        if (adaptiveType(u) === 'physical') u.stats.add('attackDamage', Number(row[3]));
        else u.stats.add('abilityPower', Number(row[2]));
      },
    };
  },
});

/* ─────────────────────────────────────────────────────────── stat shards */

add({
  id: 5005,
  name: 'Attack Speed',
  assertText: ['Attack Speed'],
  build(unit, rune) {
    const [pct] = parse(rune, /\+(\d+(?:\.\d+)?)% Attack Speed/i, 'attack speed shard');
    return { onBuild: (u) => u.stats.add('attackSpeedPct', pct / 100) };
  },
});

add({
  id: 5007,
  name: 'Ability Haste',
  assertText: ['Ability Haste'],
  build(unit, rune) {
    const [haste] = parse(rune, /\+(\d+(?:\.\d+)?) Ability Haste/i, 'haste shard');
    return { onBuild: (u) => u.stats.add('abilityHaste', haste) };
  },
});

add({
  id: 5008,
  name: 'Adaptive Force',
  assertText: ['Adaptive Force'],
  build(unit, rune) {
    const [force] = parse(rune, /\+(\d+(?:\.\d+)?) Adaptive Force/i, 'adaptive shard');
    return {
      onBuild(u) {
        if (adaptiveType(u) === 'physical') u.stats.add('attackDamage', force);
        else u.stats.add('abilityPower', force * ADAPTIVE_AP_PER_AD);
      },
    };
  },
});

export const RUNE_SPECS = RUNES;
