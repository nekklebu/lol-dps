import { ENGINE_ASSUMPTIONS, normalizeMaxOrder } from './constants.js';
import { attackSpeedCapFor } from '../content/attack-speed-caps.js';
import { Stats } from './stats.js';
import { evalCalculation } from '../data/calc.js';

/**
 * A concrete champion build: champion + level + skill ranks + items + runes,
 * resolved into a stat block and a set of evaluable abilities.
 *
 * Item and rune *stats* come straight from the dataset, so they are correct for
 * whatever patch was built. Item and rune *behaviour* comes from the content
 * registry (src/content), which references Riot's own data values by name so
 * balance changes to those numbers flow through without a code edit.
 */
/**
 * At or below this, a published cooldown is a cast lockout rather than a rate.
 * The roster has a clean gap: of the 672 abilities that publish a cooldown at
 * all, 651 sit above 1 second, 6 sit at exactly 1.0 and 15 sit below it.
 *
 * The boundary is inclusive because exactly 1.0 is where Riot parks a lockout
 * it does not otherwise express. Bel'Veth is the whole of the difference: Void
 * Surge has six directional cooldowns and Endless Banquet needs a Void Coral,
 * and neither is published. Endless Banquet ships as a flat 1.0; Void Surge
 * ships [4, 4, 3.25, 2.5, 1.75, 1, 1] and reaches the lockout only at rank 5.
 * Read literally, both gave eleven casts in ten seconds -- more casting than
 * the window holds. The four other abilities sitting at exactly 1.0 are gated
 * by mana or charges, which are published, so they are unaffected: Kog'Maw's
 * Living Artillery really is castable every second and stays that way.
 *
 * Because the lockout can be a property of one *rank* rather than the whole
 * ability, `isResourceGated` tests the cooldown at the rank being evaluated
 * rather than the minimum across the array.
 */
const MIN_REAL_COOLDOWN = 1;

/**
 * A percentage basis Riot states in the tooltip but flags nowhere.
 *
 * `mDisplayAsPercent` is the reliable signal and it does not always ship. Amumu's
 * Despair reads "@TotalHealthDamage@% max Health magic damage" and the
 * calculation evaluates to 2.845 -- two point eight percent of the target's
 * health, counted as two point eight damage. Against a 2,400 health target that
 * is 68 a tick read as 3, and the same shape hides in Jax's E, Galio's Q,
 * Briar's W and Viego's R.
 *
 * The percent sign sits right after the placeholder in Riot's own text, so the
 * basis is derived from there rather than hand-listed per champion. Anything the
 * text does not state is left alone and still reports as a gap.
 *
 * These carry a scale that `mDisplayAsPercent` calculations do not. A flagged
 * calculation evaluates to a fraction -- Aatrox's passive is 0.10 for ten
 * percent -- while one the tooltip merely writes a `%` after evaluates in
 * percent units, so Amumu's 2.845 is 2.845% and needs the hundredth.
 */
const PERCENT_TEXT = /@([A-Za-z0-9_]+)(\*100)?@\s*%?\s*(?:of\s+)?(?:their\s+|the\s+)?(?:target's\s+)?(maximum|max|current|missing)\s+Health/gi;
const BASIS = {
  maximum: 'maxHealth', max: 'maxHealth',
  current: 'currentHealth', missing: 'missingHealth',
};
const percentTextCache = new WeakMap();

function percentBasisFromText(spell, calcName) {
  if (!spell?.description) return null;
  let map = percentTextCache.get(spell);
  if (!map) {
    map = new Map();
    const re = new RegExp(PERCENT_TEXT.source, 'gi');
    let m;
    while ((m = re.exec(spell.description))) {
      const basis = BASIS[m[3].toLowerCase()];
      /*
       * `@Calc*100@%` means the number is already a fraction and the tooltip
       * multiplies it for display; `@Calc@%` means it is in percent units.
       * Riot writes both, so the placeholder decides the scale rather than a
       * guess about magnitude.
       */
      if (basis) map.set(m[1], { percentOf: basis, scale: m[2] ? 1 : 0.01 });
    }
    percentTextCache.set(spell, map);
  }
  return map.get(calcName) ?? null;
}

export class Unit {
  constructor({
    dataset,
    champion,
    level = 18,
    ranks = null,
    /** Basic-ability max order ('qwe', 'wqe', ...) ranks are derived from; see `ranksAtLevel`. */
    maxOrder = null,
    items = [],
    runes = [],
    shards = [],
    registry = null,
    config = {},
  }) {
    this.dataset = dataset;
    this.champion = typeof champion === 'string' ? dataset.champions[champion] : champion;
    if (!this.champion) throw new Error(`Unknown champion: ${champion}`);
    this.level = level;
    /*
     * Ranks follow the level unless given. A level 1 champion previously had
     * rank 5 abilities, so every evaluation below 18 -- every lane matchup, every
     * comparison at a power spike -- used damage the champion could not yet
     * deal.
     */
    this.maxOrder = normalizeMaxOrder(maxOrder);
    this.ranks = ranks ?? ENGINE_ASSUMPTIONS.ranksAtLevel(level, this.maxOrder, {
      // A four-rank ultimate is the one a champion starts with (Elise, Karma, Nidalee).
      ultimateAtOne: this.spell('r')?.maxRank === 4,
      basicMax: this.spell('q')?.maxRank ?? 5,
      ultimateRanks: this.spell('r')?.maxRank ?? 3,
    });
    this.registry = registry;
    this.constants = dataset.constants ?? {};
    /**
     * Situational context specs read: fight length, own health, stack counts.
     * This was previously never populated, so every `config?.x ?? default`
     * silently took its default -- including the assumption that every stacking
     * effect is at maximum stacks regardless of how long the fight lasts.
     */
    this.config = { duration: 10, ...config };

    this.items = items.map((i) => this.#resolveItem(i));
    this.runes = runes.map((r) => this.#resolveRune(r)).filter(Boolean);
    this.shards = shards;

    this.stats = new Stats(this.champion, level, this.constants);
    this.#applyItemStats();
    this.#applyShards();
    this.#applyChampionModifiers();

    /*
     * Stats supplied directly rather than by an item, rune or shard: "this
     * build plus 400 ability power". They are part of the build's definition,
     * so they belong in config and survive the rebuilds that metrics perform
     * for a different window or ceiling. Mutating `unit.stats` after
     * construction does not, and is silently discarded by those rebuilds.
     */
    for (const [stat, amount] of Object.entries(this.config.extraStats ?? {})) {
      if (Number.isFinite(amount)) this.stats.add(stat, amount);
    }

    // A kit that plays under its own attack speed cap, before any effect runs.
    this.stats.attackSpeedCapOverride = attackSpeedCapFor(this.champion.alias);

    /** Runtime state the content layer reads and writes during a sim. */
    this.state = {
      buffs: new Map(), counters: new Map(), stacks: new Map(),
      /** When this unit's damaging casts landed, for effects that stack on them. */
      abilityCastTimes: [],
    };
    /** Effects contributed by items, runes and the champion's own kit. */
    this.effects = registry ? registry.effectsFor(this) : [];
    /*
     * Build-time stat effects run in dependency order, not purchase order.
     * Rabadon's multiplies *total* ability power and Riftmaker converts *bonus*
     * health, so each has to run after everything it reads. In purchase order
     * a Deathcap bought before an Archangel's Staff missed the staff's ability
     * power, and the same six items scored differently depending on which slot
     * each sat in. `buildOrder` is 0 for flat grants, 10 for percentage
     * increases to a stat, 15 for mana-to-health, 20 for conversions between
     * stats and 30 for Rabadon's; the sort is stable within a phase.
     */
    const ordered = this.effects
      .map((e, i) => ({ e, i }))
      .sort((a, b) => ((a.e.buildOrder ?? 0) - (b.e.buildOrder ?? 0)) || a.i - b.i);
    for (const { e } of ordered) e.onBuild?.(this);
  }

  /**
   * Whether a slot has a point in it. `ranksAtLevel` leaves the ultimate at
   * rank 0 until level 6 and two basic abilities at rank 0 on level 1, and every
   * rank lookup clamps to the first entry of its array -- so an unlearned
   * ability used to be cast at rank 1. A level 1 Annie fired her ultimate.
   */
  isLearned(slot) {
    return slot === 'p' || this.rankOf(slot) > 0;
  }

  /**
   * Seconds until the next attack after the one that just landed. Normally
   * one over attack speed; a kit can override a gap outright -- Jhin reloads
   * for `ReloadTime` after his fourth shot, whatever his attack speed.
   */
  attackGapAt(ctx) {
    // Asked first either way: windowed attack speed walks its state per attack.
    const as = this.attackSpeedAt(ctx);
    for (const e of this.effects) {
      const g = e.attackGap?.({ unit: this, ...ctx });
      if (g > 0) return g;
    }
    return as > 0 ? 1 / as : Infinity;
  }

  /**
   * Seconds after the cast a hit lands. A recast is declared as a hit with a
   * `delay`: a number, or `{ dataValue, times }` read from the spell, so
   * Needlework's second and third casts land one and two `LockoutTime`s after
   * the first rather than all in the same instant.
   */
  hitInstances(slot, hit) {
    /*
     * How many times a hit lands per cast: a number, or the name of a
     * calculation Riot ships for it. Bel'Veth's Royal Maelstrom counts its
     * strikes as `TotalStrikes`, 6 plus one per 40% bonus attack speed, and a
     * fixed count could not follow her attack speed.
     */
    const n = hit.instances ?? 1;
    if (typeof n !== 'string') return n;
    // A calculation, or a plain data value (Ahri's RMaxCasts, Akshan's NumberOfBullets).
    const v = this.specNumber(hit.from ?? slot, n, 1);
    return Number.isFinite(v) && v > 0 ? Math.floor(v + 1e-9) : 1;
  }

  /**
   * Full on-hit applications one cast of a hit is worth, or 0 when it applies
   * none of its own. An ability that applies on-hit at reduced strength per
   * instance declares the sum: Katarina's Death Lotus is fifteen daggers at
   * 25-35% each. A number, or a function of the unit.
   */
  onHitApplications(slot, hit) {
    const a = hit.onHitApplications;
    if (typeof a === 'function') return Math.max(0, a(this, slot) || 0);
    return Math.max(0, a ?? 0);
  }

  hitDelay(slot, hit) {
    const d = hit.delay;
    if (!d) return 0;
    if (typeof d === 'number') return d;
    return this.atRank(this.spell(slot)?.dataValues?.[d.dataValue], slot) * (d.times ?? 1);
  }

  /**
   * How a hit's damage divides by type. Most hits are one type; a hit that
   * names a `trueConversion` data value deals that share as true damage and
   * the rest as its own type. Gwen's Snip Snip! converts half of every snip
   * that lands with its centre, and dealt all of it as magic damage, so magic
   * resist was mitigating damage it never touches.
   */
  hitParts(slot, hit) {
    const share = hit.trueConversion
      ? this.atRank(this.spell(slot)?.dataValues?.[hit.trueConversion], slot) : 0;
    if (!(share > 0) || hit.type === 'true') return [{ type: hit.type, share: 1 }];
    const c = Math.min(1, share);
    return [{ type: hit.type, share: 1 - c }, { type: 'true', share: c }];
  }

  /**
   * A spec parameter that is either a number or the name of a data value on
   * the slot's spell, so a cooldown or stack count follows the patch rather
   * than being typed in. `fallback` when neither gives a usable number.
   */
  specNumber(slot, value, fallback) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const spell = this.spell(slot);
      let v = this.atRank(spell?.dataValues?.[value], slot);
      /*
       * Older spells keep some values in numbered slots instead of named data
       * values: Kai'Sa's Supercharge writes "@Effect5Amount*100@% Attack Speed
       * for @Effect2Amount@ seconds".
       */
      const eff = /^Effect(\d+)Amount$/.exec(value);
      if (!(Number.isFinite(v) && v !== 0) && eff) v = this.atRank(spell?.effectAmounts?.[Number(eff[1]) - 1], slot);
      // Or a calculation: Poppy's `ActualCooldown`, Aatrox's `PCooldown`, by level.
      if (!(Number.isFinite(v) && v !== 0) && spell?.calcs?.[value]) v = this.evaluate(slot, value, { target: null });
      if (Number.isFinite(v) && v !== 0) return v;
    }
    return fallback;
  }

  /**
   * How long an attack-proc gate stays shut after it fires: a number, a data
   * value or calculation name, or `{ from, to, by }` interpolated on a stat
   * share (Quinn's Harrier, 7 seconds down to 2.56 at full critical strike).
   */
  /** A hit's multiplier: a number, or a data value name (Nautilus's ExtraWavePenalty). */
  hitScale(slot, hit) {
    if (typeof hit.scale === 'string') return this.specNumber(hit.from ?? slot, hit.scale, 1);
    return hit.scale ?? 1;
  }

  gateCooldown(slot, gate) {
    const cd = gate?.cooldown ?? gate?.perTargetCooldown;
    if (cd && typeof cd === 'object') {
      const from = this.specNumber(slot, cd.from, 0);
      const to = this.specNumber(slot, cd.to, from);
      const share = Math.max(0, Math.min(1, this.stats.totalOf(cd.by) || 0));
      return from - (from - to) * share;
    }
    return this.specNumber(slot, cd, 0);
  }

  /**
   * What a hit crits for when Riot ships its own figure, or null for the
   * attacker's usual multiplier. Lucian's Lightslinger shot crits for 175% plus
   * bonus critical damage -- `CritDamage` over `TotalDamage` in his data --
   * where his attacks crit for 200%, so reading the attack's multiplier
   * overstated every critting double-shot.
   */
  critMultiplierOf(slot, hit) {
    if (!hit.critCalc) return null;
    const base = this.evaluate(hit.from ?? slot, hit.calc, { target: null });
    const crit = this.evaluate(hit.from ?? slot, hit.critCalc, { target: null });
    return base > 0 && crit > 0 ? (crit / base) * this.stats.critDamageMod : null;
  }

  /**
   * Attack speed for the attack that has just landed, with windowed bonuses
   * (Hail of Blades, Opening Barrage, Hexcharged) folded in. A bonus from an
   * effect that is allowed past the cap -- Hail of Blades says so outright --
   * lifts the cap for that attack.
   */
  /** Flat attack damage a timed self-buff adds to attacks at this moment (Vayne's Final Hour). */
  attackDamageBonusAt(ctx) {
    let ad = 0;
    for (const e of this.effects) ad += e.attackDamageBonusAt?.({ unit: this, ...ctx }) ?? 0;
    return ad;
  }

  attackSpeedAt(ctx) {
    let pct = 0;
    let uncapped = false;
    for (const e of this.effects) {
      const v = e.attackSpeedBonusPct?.({ unit: this, ...ctx }) ?? 0;
      if (!(v > 0)) continue;
      pct += v;
      if (e.exceedsAttackSpeedCap) uncapped = true;
    }
    if (!(pct > 0)) return this.stats.totalAttackSpeed();
    return this.stats.attackSpeedWith(pct, uncapped ? { cap: Infinity } : undefined);
  }

  #resolveItem(i) {
    const id = typeof i === 'object' ? i.id : i;
    const item = this.dataset.items[id] ?? this.dataset.items[String(id)];
    if (!item) throw new Error(`Unknown item id: ${id}`);
    return item;
  }

  #resolveRune(r) {
    const id = typeof r === 'object' ? r.id : r;
    return this.dataset.runes.perks[id] ?? this.dataset.runes.perks[String(id)] ?? null;
  }

  #applyItemStats() {
    for (const item of this.items) this.stats.addAll(item.stats);
  }

  #applyShards() {
    for (const s of this.shards) {
      if (typeof s === 'object') this.stats.addAll(s);
    }
  }

  /**
   * Champion-specific stat rules declared by a passive spec, read from Riot's
   * own data values rather than hardcoded (Yasuo/Yone `CritDamageMod`).
   */
  #applyChampionModifiers() {
    const spec = this.registry?.abilities?.get(this.champion.alias)?.abilities?.p;
    if (!spec) return;
    const dv = this.champion.passive?.dataValues ?? {};
    if (spec.critDamageMod && Array.isArray(dv[spec.critDamageMod])) {
      const arr = dv[spec.critDamageMod];
      const v = arr[arr.length >= 7 ? 1 : 0];
      if (typeof v === 'number' && v > 0) this.stats.critDamageMod = v;
    }
    this.autoAttackSplitSpec = spec.autoAttackSplit ?? null;
  }

  /**
   * How an auto-attack's damage divides by type. Yone's passive publishes
   * `MagicDamageSplit: 0.5`: half of every attack is magic damage, which
   * changes both his mitigation and his damage profile.
   */
  autoAttackSplit() {
    const spec = this.autoAttackSplitSpec;
    if (!spec) return [{ type: 'physical', share: 1 }];
    const dv = this.champion.passive?.dataValues ?? {};
    const arr = dv[spec.dataValue];
    const share = Array.isArray(arr) ? arr[arr.length >= 7 ? 1 : 0] : 0;
    if (!(share > 0)) return [{ type: 'physical', share: 1 }];
    return [
      { type: 'physical', share: 1 - share },
      { type: spec.type ?? 'magic', share },
    ];
  }

  spell(slot) {
    if (slot === 'p') return this.champion.passive;
    return this.champion.spells.find((s) => s.slot === slot) ?? null;
  }

  rankOf(slot) {
    if (slot === 'p') return 1;
    const r = this.ranks[slot] ?? 1;
    const spell = this.spell(slot);
    return Math.min(r, spell?.maxRank ?? 5);
  }

  /** Cooldown of a slot after ability haste. */
  cooldownOf(slot) {
    const spell = this.spell(slot);
    /*
     * An ability gated by something other than a cooldown can name how often
     * it really comes back (`cooldownFrom`): Ashe's Ranger's Focus publishes
     * none, and cannot restack while its own buff runs. Haste does not touch it.
     */
    const gate = this.registry?.abilitySpec(this.champion.alias, slot)?.cooldownFrom;
    const published = spell?.cooldown?.length ? this.atRank(spell.cooldown, slot) : 0;
    if (gate && !(published > 0)) return this.specNumber(slot, gate, 0);
    if (!spell?.cooldown?.length) return 0;
    const rank = this.rankOf(slot);
    const i = spell.cooldown.length >= 7 ? rank : rank - 1;
    const base = spell.cooldown[Math.max(0, Math.min(i, spell.cooldown.length - 1))] ?? 0;
    // Haste that applies to some abilities only (Imperial Mandate's, on immobilizing ones).
    let extraHaste = 0;
    for (const e of this.effects ?? []) extraHaste += e.abilityHasteFor?.({ unit: this, slot }) ?? 0;
    const hasted = this.stats.cooldown(base, { ultimate: slot === 'r', extraHaste });
    /*
     * A refund on landing (`refundOnHit`): a share of the cooldown (Fiora's
     * Lunge, Gragas's Body Slam) or seconds off it (Ezreal's Mystic Shot).
     * Every cast is taken to land, as the ceiling takes every ability to.
     */
    const spec = this.registry?.abilitySpec(this.champion.alias, slot);
    // A per-target lockout longer than the cooldown (Sejuani's Permafrost on a champion).
    const floor = spec?.cooldownFloor ? this.specNumber(slot, spec.cooldownFloor, 0) : 0;
    const refund = spec?.refundOnHit;
    if (!refund) return Math.max(hasted, floor);
    const share = this.specNumber(slot, refund.share, 0);
    const seconds = this.specNumber(slot, refund.seconds, 0);
    /*
     * `perAttack` seconds off with every attack (Olaf's Reckless Swing): the
     * cooldown runs down at 1 + perAttack x attacks a second while he attacks.
     */
    const perAttack = this.specNumber(slot, refund.perAttack, 0);
    const rate = 1 + perAttack * this.stats.totalAttackSpeed();
    return Math.max(0.25, floor, (hasted * (1 - share) - seconds) / rate);
  }

  /**
   * Evaluate a named calculation on one of this unit's spells.
   * `target` lets %max-HP and %missing-HP formulas resolve against the victim.
   */
  evaluate(slot, calcName, { target = null, onGap = null, overrides = {} } = {}) {
    const spell = this.spell(slot);
    if (!spell || !this.isLearned(slot)) return null;
    const calc = spell.calcs?.[calcName];
    if (!calc) return null;

    const selfStat = this.stats.accessor();
    const targetStat = target?.accessor?.();

    const ctx = {
      rank: this.rankOf(slot),
      level: this.level,
      dataValues: spell.dataValues,
      effectAmounts: spell.effectAmounts,
      calcs: spell.calcs,
      abilityResource: this.stats.totalOf('mana'),
      cooldown: this.cooldownOf(slot),
      onGap,
      buffStacks: (name) => this.state.stacks.get(name) ?? overrides.stacks?.[name],
      buffElapsed: (name) => overrides.elapsed?.[name] ?? 0,
      conditionMet: (req) => overrides.conditions?.[req?.mBuffName] ?? undefined,
      /**
       * Health-family stats resolve against the *target*; everything else
       * against the caster. This is what makes %max-HP abilities correct.
       */
      /*
       * Riot's calculations say whose stat to read, so that flag is honoured
       * rather than guessed at. The previous rule sent every health stat to the
       * target whenever one was present, which is correct for the handful of
       * item calculations that ask for it and wrong for the 155 abilities that
       * scale on the caster's own health.
       */
      stat: (name, formula, fromTarget) => (
        fromTarget && targetStat ? targetStat(name, formula) : selfStat(name, formula)),
      /** A data value on a different spell of the same champion. */
      foreignDataValue: (source, key) => this.champion.foreignDataValues?.[source]?.[key],
    };
    return evalCalculation(calc, ctx);
  }

  /**
   * Damage produced by a named calculation, resolving percentage-based
   * calculations against the target.
   *
   * Some calculations evaluate to a ratio rather than a damage number (Vayne's
   * Silver Bolts yields 0.04, meaning 4% of the target's maximum health). The
   * extractor records `isPercent`/`percentOf` from the tooltip, and this is
   * where that ratio becomes damage.
   */
  abilityDamage(slot, calcName, {
    target = null, onGap = null, percentOf = null, maxCalc = null, lerpBy = null,
    alternatives = [], ceiling = false,
  } = {}) {
    /*
     * Alternatives are mutually exclusive castings of the same ability: a form,
     * a Fury-empowered strike, a card colour. Only the ceiling takes the higher
     * of them, because `potential damage` is defined as the most a kit can
     * produce. The simulator keeps the base, since a champion is not empowered
     * on every cast, and the gap between the two numbers is exactly how much of
     * the build depends on being empowered.
     */
    if (ceiling && alternatives.length) {
      const options = [calcName, ...alternatives]
        .map((n) => this.abilityDamage(slot, n, { target, onGap, percentOf, maxCalc, lerpBy }))
        .filter((v) => Number.isFinite(v));
      return options.length ? Math.max(...options) : null;
    }
    let raw = this.evaluate(slot, calcName, { target, onGap });
    if (raw === null) return null;

    /*
     * Several kits scale a hit between a minimum and a maximum by some property
     * of the target -- "increased based on enemy missing Health". Riot ships
     * these as two separate calculations with no link between them, so the spec
     * names both and the interpolation happens here.
     */
    if (maxCalc && lerpBy && target) {
      const hi = this.evaluate(slot, maxCalc, { target, onGap });
      if (hi !== null) {
        const t = lerpBy === 'missingHealth'
          ? (target.missingHealthPct?.() ?? 0)
          : lerpBy === 'currentHealth'
            ? 1 - (target.missingHealthPct?.() ?? 0)
            : 0;
        raw += (hi - raw) * Math.min(1, Math.max(0, t));
      }
    }

    const spell = this.spell(slot);
    const derived = spell?.damageCalcs?.find((c) => c.name === calcName);
    /*
     * A spec may supply `percentOf` explicitly. Champion passives need this:
     * Riot ships them as prose with no damage-type markup, so the extractor
     * cannot derive a percentage basis for them even when the calculation
     * carries `mDisplayAsPercent` (Aatrox's passive evaluates to 0.10, meaning
     * 10% of the target's maximum health).
     */
    const textual = percentBasisFromText(spell, calcName);
    const isPercent = derived?.isPercent
      || !!spell?.calcs?.[calcName]?.mDisplayAsPercent
      || !!textual;
    const meta = {
      isPercent,
      percentOf: percentOf ?? derived?.percentOf ?? textual?.percentOf ?? null,
      scale: textual && !derived?.isPercent
        && !spell?.calcs?.[calcName]?.mDisplayAsPercent ? textual.scale : 1,
    };
    if (!meta.isPercent) return raw;

    if (!meta.percentOf) {
      onGap?.(`"${calcName}" is a percentage but its basis could not be derived`);
      return raw;
    }
    if (!target) {
      onGap?.(`"${calcName}" scales with target ${meta.percentOf} but no target was given`);
      return 0;
    }
    const basis = target.accessor()(meta.percentOf, 'total');
    return raw * basis * meta.scale;
  }

  /**
   * How many stacks of a per-attack effect can realistically accrue in this
   * fight, given its length and this champion's attack speed.
   *
   * Assuming maximum stacks regardless of window is what let Conqueror -- worth
   * twelve stacks of adaptive force only after many seconds of sustained
   * damage -- win a three-second burst comparison on an assassin who cannot
   * stack it at all.
   */
  /**
   * How many times an ability's resource cost allows it to be cast in a window.
   *
   * Cooldowns are not the only limit on casting and for several champions they
   * are not the binding one: Teemo's Noxious Trap and Rengar's abilities carry a
   * published cooldown of 0.25s because the real gate is charges or ferocity,
   * and treating that as the limit let them cast 41 times in ten seconds.
   *
   * A cost paid from mana is a limit the data does express, so it is applied.
   * `Infinity` means unconstrained -- no cost, or a resource the model does not
   * track, in which case the caller decides what to do.
   */
  /**
   * Read a per-rank array at this slot's rank.
   *
   * Riot ships two shapes and every rank lookup has to pick the right one: a
   * 7-entry array indexed by rank directly (index 0 unused), and a 6-entry
   * array indexed by `rank - 1`. Every one of the 568 cost arrays in the
   * dataset is the 6-entry shape, and `castsAffordable` indexed them by rank --
   * so it charged every costed ability the *next* rank's mana, at every rank,
   * and understated the cast budget for the entire roster.
   *
   * Clamping at zero matters because a slot legitimately sits at rank 0:
   * `ranksAtLevel` leaves R unlearned until level 6, and a bare `rank - 1`
   * indexed off the front of the array.
   */
  atRank(arr, slot) {
    if (!Array.isArray(arr) || !arr.length) return 0;
    const rank = this.rankOf(slot);
    const i = arr.length >= 7 ? rank : rank - 1;
    return arr[Math.max(0, Math.min(i, arr.length - 1))] ?? 0;
  }

  /** A slot's charge system, or null when it has none. */
  ammoOf(slot) {
    const spell = this.spell(slot);
    const at = (arr) => this.atRank(arr, slot);
    let max = at(spell?.maxAmmo);
    let recharge = at(spell?.ammoRechargeTime);
    /*
     * Some charge systems ship as ordinary data values instead of ammo.
     * Bel'Veth's Void Surge is six independent directional cooldowns published
     * as `PerSideCooldown`, with only the 1s lockout between dashes in the
     * cooldown field -- read literally that is eleven casts in ten seconds,
     * more casting than the window physically holds. A spec may name the data
     * value that carries the real recharge; the count comes from the spec
     * because Riot does not publish it anywhere.
     */
    if (!(max > 0)) {
      const charges = this.registry?.abilitySpec(this.champion.alias, slot)?.charges;
      if (charges?.max > 0) {
        max = charges.max;
        /*
         * A named data value that has gone away is patch drift, not a recharge
         * of zero. `Registry.abilitySpec` records that as a warning when it
         * resolves the spec, so it surfaces instead of silently pinning the
         * ability at its starting charges for the rest of the fight; the
         * fallback here stays conservative rather than inventing a rate.
         */
        recharge = charges.rechargeFrom
          ? at(spell?.dataValues?.[charges.rechargeFrom]) : 0;
      }
    }
    if (!(max > 0)) return null;
    return { max, recharge };
  }

  chargeLimitedCasts(slot, { duration = this.config.duration } = {}) {
    const ammo = this.ammoOf(slot);
    if (!ammo) return Infinity;
    // Start full, then regain one per recharge period inside the window.
    return ammo.max + (ammo.recharge > 0 ? Math.floor(duration / ammo.recharge) : 0);
  }

  castsAffordable(slot, { duration = this.config.duration } = {}) {
    const spell = this.spell(slot);
    const cost = this.atRank(spell?.cost, slot);
    if (!(cost > 0)) return Infinity;
    if ((this.champion.resource ?? '').toLowerCase() !== 'mana') return Infinity;
    const pool = this.stats.totalOf('mana');
    if (!(pool > 0)) return Infinity;
    // Regeneration over the window is part of the budget.
    const regen = this.stats.totalOf('manaRegen') * duration;
    return Math.max(1, Math.floor((pool + regen) / cost));
  }

  /**
   * True when an ability's published cooldown is not the thing that actually
   * limits it. A sub-second cooldown with no cost is gated by a resource this
   * model does not track -- Rengar's ferocity, Rumble's heat, Yasuo's flow, or
   * a charge system. Fifteen of 672 abilities are in this state.
   */
  isResourceGated(slot) {
    const spell = this.spell(slot);
    /*
     * The cooldown at the rank being evaluated, not the minimum across the
     * whole array. Void Surge ships a genuine 4-second cooldown at rank 1 and
     * only reaches the 1-second lockout at rank 5, so taking the minimum
     * declared it lockout-gated at every rank -- clamping a rank-1 cast budget
     * the data expresses perfectly well, in exactly the sub-18 evaluations
     * (lane matchups, power spikes) that `ranksAtLevel` exists to get right.
     */
    const published = this.atRank(spell?.cooldown, slot);
    if (!(published > 0) || published > MIN_REAL_COOLDOWN) return false;
    // Charges are published, so the real rate is known and this is not a gap.
    if (Number.isFinite(this.chargeLimitedCasts(slot))) return false;
    const cost = (spell?.cost ?? []).filter((v) => v > 0);
    return cost.length === 0;
  }

  /**
   * How many casts of a slot fit in a window.
   *
   * Three limits, and the cooldown is only one of them:
   *
   *  - the cooldown itself;
   *  - the mana it costs, which was not modelled at all, so a mage's ceiling
   *    ignored their mana pool entirely;
   *  - whether the published cooldown is real. Rengar's abilities and Teemo's
   *    Noxious Trap ship a 0.25s cooldown because ferocity and charges are the
   *    actual gate, which let them cast 41 times in ten seconds and put them at
   *    the top of the roster by a factor of three.
   *
   * It lives here rather than inline in the ceiling because the ceiling is not
   * the only caller: a regression test asserts an invariant over it for the
   * whole roster, and a copy of the formula there is a copy that can drift into
   * silently guarding code that no longer runs.
   */
  castsInWindow(slot, { duration = this.config.duration } = {}) {
    if (this.isResourceGated(slot)) return 1;
    const cd = this.attackRefundedCooldown(slot, this.cooldownOf(slot));
    const byCooldown = Math.max(1, cd > 0 ? Math.floor(duration / cd) + 1 : 1);
    return Math.max(1, Math.min(
      byCooldown,
      this.chargeLimitedCasts(slot, { duration }),
      this.castsAffordable(slot, { duration })));
  }

  /**
   * A basic ability's cooldown once attacks that refund it are counted, so the
   * ceiling sees Navori Flickerblade the way the simulation already does.
   *
   * Cooldown falls at one second per second and each attack removes a share of
   * what is left, so with attack rate `a` and refund `f`:
   *
   *   dR/dt = -(1 + a*f*R)   =>   T = ln(1 + a*f*C) / (a*f)
   *
   * which tends to C as f tends to zero. Ultimates are excluded, as in the item's text.
   */
  attackRefundedCooldown(slot, cd) {
    if (slot === 'r' || !(cd > 0) || !this.effects?.length) return cd;
    let frac = 0;
    for (const e of this.effects) {
      if (!e.cooldownReductionOnHit) continue;
      const v = e.cooldownReductionOnHit({ unit: this, target: null, time: 0, attackIndex: 1 });
      if (v > frac) frac = v;
    }
    if (!(frac > 0)) return cd;
    const k = this.stats.totalAttackSpeed() * Math.min(frac, 0.95);
    if (!(k > 0)) return cd;
    return Math.log(1 + k * cd) / k;
  }

  /**
   * Damage an ability ships as a *data value* rather than a calculation.
   *
   * Two dozen abilities put their percent-health half here -- Rek'Sai's
   * ultimate at 35% maximum health, Garen's execute at 45% missing health,
   * Jinx's rocket, Camille's ultimate. `abilityDamage` only evaluates
   * calculations, so none of it was reachable and that half of each ability
   * simply did not exist.
   *
   * The basis and the scale come from Riot's own tooltip, the same way a
   * calculation's do.
   */
  abilityDataValueDamage(slot, name, { target = null, percentOf = null } = {}) {
    const spell = this.spell(slot);
    const values = spell?.dataValues?.[name];
    if (!Array.isArray(values) || !values.length || !this.isLearned(slot)) return null;
    // The same rank lookup as every other per-rank array, which caps at maxRank.
    const raw = this.atRank(values, slot);
    if (!Number.isFinite(raw)) return null;

    /*
     * A basis the spec states outright, for a fraction the tooltip writes in a
     * way the text reader does not follow (Yone's "@MaxHealthDamage*50@%").
     */
    if (percentOf) return target ? raw * target.accessor()(percentOf, 'total') : 0;
    const meta = percentBasisFromText(spell, name);
    if (!meta) return raw;
    if (!target) return 0;
    return raw * meta.scale * target.accessor()(meta.percentOf, 'total');
  }

  reachableStacks(maxStacks, perEvent = 1, { duration = this.config.duration } = {}) {
    const attacks = Math.max(1, Math.floor(duration * this.stats.totalAttackSpeed()));
    return Math.max(0, Math.min(maxStacks, attacks * perEvent));
  }

  /**
   * Stacks averaged across the window, for a ramping buff applied as a static
   * stat.
   *
   * `reachableStacks` answers "how many by the end", which is the right
   * question for a cap and the wrong one for a buff that is live for the whole
   * fight. Applying the endpoint from the first attack gave Lethal Tempo six
   * stacks of attack speed on the opening auto of a three-second window -- the
   * exact ramp the rune is built around, modelled as instant, which let it win
   * burst comparisons it should lose badly.
   *
   * A stack is gained per attack, so attack `i` is worth `min(i * perEvent,
   * maxStacks)`. Over a long fight this converges on the maximum, which is why
   * it barely moves sustained damage and moves burst a lot.
   */
  averageStacks(maxStacks, perEvent = 1, { duration = this.config.duration } = {}) {
    const attacks = Math.max(1, Math.floor(duration * this.stats.totalAttackSpeed()));
    let sum = 0;
    for (let i = 1; i <= attacks; i++) sum += Math.min(i * perEvent, maxStacks);
    return Math.max(0, sum / attacks);
  }

  /**
   * Evaluate a named calculation on one of this build's items.
   *
   * 137 items ship `mItemCalculations` -- formula ASTs in the same shape as
   * champion spells. Before this, item passive magnitudes were read off
   * descriptions that have the number stripped out, so several were declared
   * unmodellable and one was hand-entered. They are all derivable.
   *
   * Item calculations have no ranks, so rank is fixed at 1; they do scale with
   * champion level, the holder's stats, and whether the holder is ranged.
   */
  itemDamage(itemId, calcName, { target = null, onGap = null } = {}) {
    const item = this.items.find((i) => i.id === itemId)
      ?? this.dataset.items[itemId];
    const calc = item?.calcs?.[calcName];
    if (!calc) return null;

    const selfStat = this.stats.accessor();
    const targetStat = target?.accessor?.();

    return evalCalculation(calc, {
      rank: 1,
      level: this.level,
      dataValues: item.dataValues ?? {},
      effectAmounts: [],
      calcs: item.calcs,
      abilityResource: this.stats.totalOf('mana'),
      isRanged: (this.champion.stats.attackRange ?? 0) > 300,
      epicItemCount: this.items.filter((i) => (i.gold?.total ?? 0) >= 2200).length,
      onGap,
      buffStacks: () => 0,
      buffElapsed: () => 0,
      conditionMet: () => false,
      /*
       * Riot's calculations say whose stat to read, so that flag is honoured
       * rather than guessed at. The previous rule sent every health stat to the
       * target whenever one was present, which is correct for the handful of
       * item calculations that ask for it and wrong for the 155 abilities that
       * scale on the caster's own health.
       */
      stat: (name, formula, fromTarget) => (
        fromTarget && targetStat ? targetStat(name, formula) : selfStat(name, formula)),
    });
  }

  /** Base attack damage per auto-attack, before crit and on-hit. */
  autoAttackDamage(ctx = {}) {
    /*
     * A kit whose attack is not one hit of attack damage says what it is:
     * Graves's shotgun is `SingleBulletDamage` plus three `MultiBulletDamage`
     * pellets, twice his attack damage at eighteen and less than it at one;
     * during Ranger's Focus, Ashe's attacks deal `EmpoweredDamage` instead.
     */
    const found = this.#attackFrom(ctx);
    if (found) {
      let sum = 0;
      for (const h of found.cfg.hits) {
        sum += (this.evaluate(h.from ?? found.slot, h.calc, { target: null }) ?? 0) * (h.instances ?? 1);
      }
      return sum;
    }
    return this.stats.totalOf('attackDamage');
  }

  /**
   * What an attack crits for: the attacker's multiplier, unless the kit ships
   * its own (Graves's `CritDamageMult`, half the usual bonus).
   */
  attackCritMultiplier(ctx = {}) {
    const found = this.#attackFrom(ctx);
    if (found?.cfg.critCalc) {
      const bonus = this.evaluate(found.slot, found.cfg.critCalc, { target: null });
      /*
       * Hits a critical strike adds to the attack, as a share of it: Graves's
       * crit fires as many more pellets as his critical multiplier.
       */
      const sum = (hits) => (hits ?? []).reduce((n, h) => n
        + (this.evaluate(found.slot, h.calc, { target: null }) ?? 0) * this.hitInstances(found.slot, h), 0);
      const base = sum(found.cfg.hits);
      const more = found.cfg.critExtraHits && base > 0 ? 1 + sum(found.cfg.critExtraHits) / base : 1;
      if (Number.isFinite(bonus)) return (1 + bonus) * more * this.stats.critDamageMod;
    }
    return this.stats.critMultiplier();
  }

  /**
   * The slot whose `attackFrom` shapes the attack at `ctx.time`: always, or
   * only inside the state it names (`onlyInState`), which needs a time.
   */
  #attackFrom(ctx = {}) {
    for (const slot of ['p', 'q', 'w', 'e', 'r']) {
      const cfg = this.registry?.abilitySpec(this.champion.alias, slot)?.attackFrom;
      if (!cfg) continue;
      if (cfg.onlyInState) {
        const windows = this.state?.stateWindows?.[cfg.onlyInState] ?? [];
        const t = ctx.time;
        if (!Number.isFinite(t) || !windows.some(([a, b]) => t >= a - 1e-9 && t <= b + 1e-9)) continue;
      }
      return { slot, cfg };
    }
    return null;
  }

  /** Seconds between auto-attacks. */
  attackInterval() {
    return 1 / this.stats.totalAttackSpeed();
  }

  /**
   * Time from attack start to damage landing. Riot stores a per-champion offset
   * from a 0.3 baseline; the window shortens as attack speed rises.
   */
  windupTime() {
    const w = this.champion.attackWindup ?? 0.3;
    return w / this.stats.totalAttackSpeed();
  }

  describe() {
    return {
      champion: this.champion.name,
      level: this.level,
      ranks: this.ranks,
      items: this.items.map((i) => i.name),
      runes: this.runes.map((r) => r.name),
      stats: this.stats.snapshot(),
      effects: this.effects.map((e) => e.name),
    };
  }
}
