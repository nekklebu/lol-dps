import { ENGINE_ASSUMPTIONS } from './constants.js';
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
    this.ranks = ranks ?? ENGINE_ASSUMPTIONS.ranksAtLevel(level);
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

    /** Runtime state the content layer reads and writes during a sim. */
    this.state = { buffs: new Map(), counters: new Map(), stacks: new Map() };
    /** Effects contributed by items, runes and the champion's own kit. */
    this.effects = registry ? registry.effectsFor(this) : [];
    for (const e of this.effects) e.onBuild?.(this);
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
    if (!spell?.cooldown?.length) return 0;
    const rank = this.rankOf(slot);
    const i = spell.cooldown.length >= 7 ? rank : rank - 1;
    const base = spell.cooldown[Math.max(0, Math.min(i, spell.cooldown.length - 1))] ?? 0;
    return this.stats.cooldown(base);
  }

  /**
   * Evaluate a named calculation on one of this unit's spells.
   * `target` lets %max-HP and %missing-HP formulas resolve against the victim.
   */
  evaluate(slot, calcName, { target = null, onGap = null, overrides = {} } = {}) {
    const spell = this.spell(slot);
    if (!spell) return null;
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
    const cd = this.cooldownOf(slot);
    const byCooldown = Math.max(1, cd > 0 ? Math.floor(duration / cd) + 1 : 1);
    return Math.max(1, Math.min(
      byCooldown,
      this.chargeLimitedCasts(slot, { duration }),
      this.castsAffordable(slot, { duration })));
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
  abilityDataValueDamage(slot, name, { target = null } = {}) {
    const spell = this.spell(slot);
    const values = spell?.dataValues?.[name];
    if (!Array.isArray(values) || !values.length) return null;
    const rank = this.ranks?.[slot] ?? 1;
    const raw = values[Math.min(values.length >= 7 ? rank : rank - 1, values.length - 1)];
    if (!Number.isFinite(raw)) return null;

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
  autoAttackDamage() {
    return this.stats.totalOf('attackDamage');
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
