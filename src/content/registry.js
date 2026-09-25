import { applyDataGaps } from './data-gaps.js';
import { STEROIDS, steroidState, steroidEffect } from './steroids.js';
import { CONFIDENCE } from './schema.js';
import { ITEM_SPECS } from './items/index.js';
import { RUNE_SPECS, UNMODELABLE_RUNES } from './runes/index.js';
import { ABILITY_SPECS } from './abilities/index.js';
import { ABILITY_VARIANTS, ABILITY_EXTRA_HITS } from './abilities/variants.js';

const BEHAVIOUR_KEYS = [
  'onHit', 'amps', 'tick', 'onBuild', 'onAbilityHit', 'onAbilityCast', 'onDamage',
  'onHitMultiplier', 'extraTargets', 'attackSpeedBonusPct', 'onHitHealing',
  'incomingAttackReduction', 'incomingCritReduction', 'incomingAttackFlatBlock',
  'enemyAttackSpeedReduction', 'cooldownReductionOnHit', 'sustainAmount',
  'executeBelow', 'onKill', 'attackGap',
];

import { canonicalItems, itemsWithPassive } from '../data/items-view.js';

/**
 * Binds hand-written behaviour specs to the live dataset.
 *
 * The registry is also the honesty layer: it knows which items/runes/abilities
 * have a real behavioural model and which are running on stats alone, and
 * reports that through `coverage()` so a result is never silently incomplete.
 */
/**
 * Riot's description text carries stray double spaces and newlines
 * ("7% extra  damage against champions"), so assertions are matched against a
 * whitespace-normalised copy. Otherwise a spec fails for a typographic reason
 * rather than a balance one, which would train the reader to ignore warnings.
 */
const flatten = (s = '') => s.replace(/\s+/g, ' ').trim().toLowerCase();

export class Registry {
  constructor(dataset) {
    this.dataset = dataset;
    /** Values Riot's data leaves out, filled by hand; `verify` lists them. */
    this.dataGaps = applyDataGaps(dataset);
    this.items = new Map(ITEM_SPECS.map((s) => [s.id, s]));
    this.runes = new Map(RUNE_SPECS.map((s) => [s.id, s]));
    /*
     * Merged per slot, not keyed per champion.
     *
     * Keying by champion meant a second `add('gwen', ...)` anywhere in the spec
     * files silently deleted the first: nine champions lost abilities that way
     * in one sitting, Darius his Q and R, Blitzcrank his R, Gwen her Q and R,
     * with nothing failing. Later declarations still win for the *same* slot,
     * which is the documented override pattern, but a champion can now be
     * described in more than one place without losing the rest of their kit.
     */
    this.abilities = new Map();
    for (const spec of ABILITY_SPECS) {
      const prev = this.abilities.get(spec.champion);
      this.abilities.set(spec.champion, prev
        ? { ...prev, ...spec, abilities: { ...prev.abilities, ...spec.abilities } }
        : spec);
    }
    this.warnings = [];
    this.#validate();
  }

  /**
   * Fail loudly when a spec no longer matches the patch: a renamed data value,
   * a removed item, or description text that no longer supports the model.
   */
  #validate() {
    for (const [id, spec] of this.items) {
      const item = this.dataset.items[id];
      if (!item) {
        this.warnings.push({ kind: 'item', id, issue: 'item no longer exists this patch' });
        continue;
      }
      for (const key of spec.requires ?? []) {
        if (item.dataValues[key] === undefined) {
          this.warnings.push({
            kind: 'item', id, name: item.name,
            issue: `required data value "${key}" is missing this patch`,
          });
        }
      }
      for (const text of spec.assertText ?? []) {
        if (!flatten(item.description).includes(flatten(text))) {
          this.warnings.push({
            kind: 'item', id, name: item.name,
            issue: `description no longer contains "${text}" - behaviour may have changed`,
          });
        }
      }
    }
    for (const [id, spec] of this.runes) {
      const rune = this.dataset.runes.perks[id];
      if (!rune) {
        this.warnings.push({ kind: 'rune', id, issue: 'rune no longer exists this patch' });
        continue;
      }
      for (const text of spec.assertText ?? []) {
        if (!flatten(rune.longDesc).includes(flatten(text))) {
          this.warnings.push({
            kind: 'rune', id, name: rune.name,
            issue: `description no longer contains "${text}" - values may have changed`,
          });
        }
      }
    }
    for (const [alias, spec] of this.abilities) {
      const champ = this.dataset.champions[alias];
      if (!champ) {
        this.warnings.push({ kind: 'abilities', id: alias, issue: 'champion not in dataset' });
        continue;
      }
      for (const [slot, ability] of Object.entries(spec.abilities)) {
        const spell = slot === 'p' ? champ.passive : champ.spells.find((s) => s.slot === slot);
        if (!spell) {
          this.warnings.push({ kind: 'abilities', id: `${alias}.${slot}`, issue: 'slot not found' });
          continue;
        }
        for (const hit of ability.hits ?? []) {
          /*
           * A hit may name a data value rather than a calculation: two dozen
           * abilities ship their percent-health half that way. It drifts the
           * same and is checked the same, against the other list.
           */
          if (hit.dataValue) {
            if (spell.dataValues?.[hit.dataValue] === undefined) {
              this.warnings.push({
                kind: 'abilities', id: `${alias}.${slot}`, name: champ.name,
                issue: `data value "${hit.dataValue}" no longer exists - ability likely reworked`,
              });
            }
            continue;
          }
          /* A form's calculation is checked alongside the base one. */
          const names = [hit.calc, ...Object.values(hit.forms ?? {})
            .map((v) => (typeof v === 'string' ? v : v?.calc))].filter(Boolean);
          // A hit may read its calculation from another slot's spell.
          const source = hit.from
            ? (hit.from === 'p' ? champ.passive : champ.spells.find((s) => s.slot === hit.from))
            : spell;
          for (const name of names) {
            if (source?.calcs?.[name]) continue;
            this.warnings.push({
              kind: 'abilities', id: `${alias}.${slot}`, name: champ.name,
              issue: `calculation "${name}" no longer exists - ability likely reworked`,
            });
          }
        }
      }
    }
  }

  /** Instantiate every effect that applies to a built unit. */
  effectsFor(unit) {
    const out = [];
    for (const item of unit.items) {
      const spec = this.items.get(item.id);
      if (!spec?.build) continue;
      try {
        const effect = spec.build(unit, item.dataValues, item);
        if (effect) out.push({ name: item.name, source: `item:${item.id}`, ...effect });
      } catch (e) {
        this.warnings.push({ kind: 'item', id: item.id, name: item.name, issue: e.message });
      }
    }
    /*
     * Champion kit effects. A passive can contribute an amplifier or a periodic
     * aura exactly as an item does -- Yunara's crit magic damage scales with
     * ability power, and Mordekaiser's Darkness Rise is a damage aura. Neither
     * can be expressed as a `hits` entry, and without this hook both were
     * silently contributing nothing.
     */
    const kit = this.abilities.get(unit.champion.alias);
    for (const [slot, ability] of Object.entries(kit?.abilities ?? {})) {
      if (!ability.effect) continue;
      try {
        const effect = ability.effect(unit);
        if (effect) {
          out.push({
            name: `${unit.champion.name} ${slot.toUpperCase()}`,
            source: `champion:${unit.champion.alias}.${slot}`,
            ...effect,
          });
        }
      } catch (e) {
        this.warnings.push({
          kind: 'abilities', id: `${unit.champion.alias}.${slot}`, issue: e.message,
        });
      }
    }

    for (const slot of ['p', 'q', 'w', 'e', 'r']) {
      const spec = this.abilitySpec(unit.champion.alias, slot);
      if (!spec?.steroid) continue;
      const effect = steroidEffect(unit, slot, spec.steroid, spec.steroid.state);
      if (effect) {
        out.push({
          name: `${unit.champion.name} ${slot.toUpperCase()} steroid`,
          source: `champion:${unit.champion.alias}.${slot}.steroid`,
          ...effect,
        });
      }
    }

    for (const rune of unit.runes) {
      const spec = this.runes.get(rune.id);
      if (!spec?.build) continue;
      try {
        const effect = spec.build(unit, rune);
        if (effect) out.push({ name: rune.name, source: `rune:${rune.id}`, ...effect });
      } catch (e) {
        this.warnings.push({ kind: 'rune', id: rune.id, name: rune.name, issue: e.message });
      }
    }
    return out;
  }

  /**
   * Ability semantics for a slot, or a derived default when unmodelled.
   *
   * Memoised because it is read on hot paths rather than at setup: `ammoOf`
   * consults it for every slot on every simulation step, so a 10-second
   * simulation was deriving 2410 specs -- re-running the variant filters and
   * rebuilding the hit arrays each time -- to read a `charges` key that one
   * champion in the dataset declares.
   */
  abilitySpec(alias, slot) {
    const key = `${alias}:${slot}`;
    if (this.#specCache.has(key)) return this.#specCache.get(key);
    const built = this.#withSteroid(alias, slot, this.#buildAbilitySpec(alias, slot));
    this.#specCache.set(key, built);
    return built;
  }

  #specCache = new Map();

  /*
   * A self-buff from `content/steroids.js`, merged in rather than declared on
   * the slot, so it never replaces the damage the slot already has. A timed
   * one opens its own state window -- or rides the slot's existing one -- so
   * the ability is cast even when it deals nothing.
   */
  #withSteroid(alias, slot, spec) {
    const cfg = STEROIDS[`${alias}.${slot}`];
    if (!cfg) return spec;
    const base = spec ?? { hits: [], confidence: CONFIDENCE.MODELED };
    // Permanent and stacking steroids open no window of their own.
    if (cfg.permanent || cfg.stacksFrom) return { ...base, steroid: cfg };
    const state = base.entersState?.name ?? steroidState(slot);
    return {
      ...base,
      steroid: { ...cfg, state },
      entersState: base.entersState ?? { name: state, durationFrom: cfg.duration },
    };
  }

  #buildAbilitySpec(alias, slot) {
    const spec = this.abilities.get(alias);
    /*
     * Follow-up hits apply to hand-specced slots as well as derived ones. Jax's
     * third-strike swing, Blitzcrank's field and Viktor's aftershock all sit on
     * slots that already had a spec, so declaring them and only wiring the
     * derived path left them exactly as they were.
     */
    const extraHits = (ABILITY_EXTRA_HITS[alias]?.[slot] ?? []).map((h) => ({
      calc: h.calc,
      type: h.type,
      instances: 1,
      canCrit: false,
      ...(h.variants ? { alternatives: h.variants } : {}),
    }));

    let hand = spec?.abilities?.[slot];
    /*
     * A spec marked `derivesDamage` is a *partial*: it describes how the
     * ability is gated or triggered and leaves the damage to the derived path.
     * Without it, declaring Bel'Veth's six directional charges silently
     * deleted her Q damage, because a hand spec makes the derived path
     * unreachable and `hand.hits` was simply undefined.
     *
     * The marker is explicit rather than inferred from a missing `hits` key.
     * An effect-only spec has no `hits` either -- Mordekaiser's Darkness Rise
     * and Yunara's crit magic damage are both written that way -- and treating
     * those as partials would hang auto-derived damage off a slot that already
     * contributes through its `effect` hook, counting the same damage twice
     * with nothing in the output to say so.
     */
    const partial = hand?.derivesDamage ? hand : null;
    if (partial) {
      hand = null;
      this.#checkCharges(alias, slot, partial);
    }

    if (hand) {
      /*
       * Hand specs name the base calculation; its empowered or alternate-form
       * twin is attached here so the same spec covers both without every one
       * having to list them. They are alternatives, so the evaluator takes the
       * higher rather than adding them.
       */
      const champSpell = slot === 'p'
        ? this.dataset.champions[alias]?.passive
        : this.dataset.champions[alias]?.spells?.find((sp) => sp.slot === slot);
      const declared = ABILITY_VARIANTS[alias]?.[slot] ?? {};
      /*
       * A variant the spec already lands as a hit of its own is not an
       * alternative to anything: Elise's Venomous Bite is declared beside
       * Neurotoxin because she casts both, and offering it as Neurotoxin's
       * alternative as well would count the higher of the two twice.
       */
      const ownCalcs = new Set((hand.hits ?? []).map((h) => h.calc).filter(Boolean));
      const variants = [
        ...(champSpell?.damageCalcs?.filter((c) => c.formVariantOf && !ownCalcs.has(c.name)) ?? []),
        ...Object.entries(declared).flatMap(([base, alts]) =>
          alts.map((name) => ({ name, formVariantOf: base }))),
      ];
      if (variants.length && hand.hits?.length) {
        return {
          ...hand,
          confidence: CONFIDENCE.MODELED,
          hits: [...hand.hits.map((h) => {
            const alt = variants.filter((v) => v.formVariantOf === h.calc).map((v) => v.name);
            return alt.length ? { ...h, alternatives: [...(h.alternatives ?? []), ...alt] } : h;
          }), ...extraHits],
        };
      }
      return extraHits.length
        ? { ...hand, confidence: CONFIDENCE.MODELED, hits: [...(hand.hits ?? []), ...extraHits] }
        : { ...hand, confidence: CONFIDENCE.MODELED };
    }

    // Fall back to the auto-derived formula data: every calculation the tooltip
    // marks as damage fires once, cannot crit, and applies no on-hit effects.
    // Correct for a large share of abilities and explicitly low-confidence.
    const champ = this.dataset.champions[alias];
    const spell = slot === 'p' ? champ?.passive : champ?.spells?.find((s) => s.slot === slot);
    const primary = spell?.damageCalcs?.[0];
    /*
     * A partial still has to survive a slot the derived path cannot fill. 140
     * of the 692 spell slots in the dataset publish no damage calculations at
     * all, and returning null for those threw the declared mechanics away --
     * so an ability whose charges had been spelled out by hand went straight
     * back to being rate-limited by the lockout cooldown those charges exist
     * to correct, silently and only on the slots nobody was looking at.
     */
    if (!spell || !primary) {
      if (!partial) return null;
      return { ...partial, hits: extraHits, confidence: CONFIDENCE.DERIVED };
    }

    /*
     * Second casts the derived path would otherwise drop: it takes only the
     * first calculation, so half of Lee Sin's Q and both of Akali's recasts
     * went uncounted.
     */

    /*
     * A transforming champion is in one form at a time, so the forms are
     * alternatives rather than additions. Potential damage is defined as the
     * most a kit can produce, which makes the higher form the right answer for
     * it; `alternatives` carries the other so the evaluator can take the
     * maximum rather than summing or ignoring it.
     */
    /*
     * Declared variants apply to derived slots too. Most champions with an
     * empowered casting have no hand spec for that slot, so applying the table
     * only to hand specs left Evelynn, Fizz, Kayn and Aatrox exactly as they
     * were.
     */
    const declaredAlts = ABILITY_VARIANTS[alias]?.[slot]?.[primary.name] ?? [];
    const alternatives = [
      ...spell.damageCalcs
        .filter((c) => c.formVariantOf === primary.name)
        .map((c) => c.name),
      ...declaredAlts,
    ];
    return {
      ...partial,
      hits: [{
        calc: primary.name,
        type: primary.type,
        instances: 1,
        canCrit: false,
        ...(alternatives.length ? { alternatives } : {}),
      }, ...extraHits],
      confidence: CONFIDENCE.DERIVED,
      derivedFrom: spell.damageCalcs.map((c) => c.name),
    };
  }

  /**
   * A partial that names a data value for its recharge has to be able to find
   * it.
   *
   * Read raw, a renamed or dropped data value yields a recharge of zero --
   * charges that never come back, for the rest of that fight and every fight
   * after it, with nothing said. `dv()` in src/content/schema.js exists to turn
   * exactly that into a loud error; this applies the same rule to the one such
   * lookup that happens outside a spec's own `build`. It runs once per slot
   * because `abilitySpec` is memoised.
   */
  #checkCharges(alias, slot, partial) {
    const from = partial.charges?.rechargeFrom;
    if (!from) return;
    const champ = this.dataset.champions[alias];
    const spell = slot === 'p' ? champ?.passive : champ?.spells?.find((s) => s.slot === slot);
    const arr = spell?.dataValues?.[from];
    if (Array.isArray(arr) && arr.length) return;
    this.warnings.push({
      kind: 'abilities',
      id: `${alias}.${slot}`,
      issue: `Data value "${from}" not present this patch, so the charge recharge `
        + 'rate is unknown and the ability will never regain a charge',
    });
  }

  /**
   * What is and is not modelled, so a user can see exactly how much of a result
   * rests on hand-written behaviour versus raw stats.
   */
  /**
   * Whether an item's spec actually does something, as opposed to registering a
   * note explaining that it does not.
   */
  itemHasBehaviour(id) {
    const spec = this.items.get(id);
    if (!spec?.build) return false;
    let built;
    try { built = spec.build(this.#probeUnit(), this.dataset.items[id]?.dataValues ?? {}, this.dataset.items[id]); }
    catch { return true; }  // it needed a real unit, so it has behaviour
    if (!built) return false;
    return BEHAVIOUR_KEYS.some((k) => built[k] !== undefined);
  }

  #probeUnit() {
    // A minimal stand-in: specs that read it meaningfully will throw, which is
    // itself evidence of behaviour.
    return {
      champion: { stats: { attackRange: 550 } },
      stats: { totalOf: () => 0, bonusOf: () => 0, add: () => {}, base: {} },
      config: {}, state: { buffs: new Map(), counters: new Map() },
    };
  }

  coverage() {
    // Canonical Summoner's Rift items only: see src/data/items-view.js for why
    // the map flags alone are not enough to exclude mode variants.
    const items = canonicalItems(this.dataset);
    const needsSpec = itemsWithPassive(this.dataset);
    const modeled = needsSpec.filter((i) => this.items.has(i.id));

    /*
     * A spec that only carries a `notes` string is a documented stub: it is
     * registered, it counts as modelled, and it contributes nothing to any
     * number. Reporting those together with real behaviour put item coverage at
     * 162/162 while 85 of them did nothing -- the report was measuring whether
     * a file mentioned the item, not whether the item worked.
     *
     * Worse, 44 of those stubs carry a note saying the magnitude is not
     * published while the item ships formula calculations that give it, which
     * is a claim the data disproves.
     */
    const withBehaviour = modeled.filter((i) => this.itemHasBehaviour(i.id));
    const stubs = modeled.filter((i) => !this.itemHasBehaviour(i.id));
    const stubsWithCalcs = stubs
      .filter((i) => Object.keys(this.dataset.items[i.id]?.calcs ?? {}).length > 0)
      .map((i) => i.name);
    const champions = Object.values(this.dataset.champions);
    const modeledChamps = champions.filter((c) => this.abilities.has(c.alias));
    // Exclude runes Riot ships with literal zero values: they cannot be
    // modelled, so counting them as gaps would misreport the coverage.
    const unmodellable = new Set(UNMODELABLE_RUNES);
    const runesNeeding = Object.values(this.dataset.runes.perks)
      .filter((r) => !unmodellable.has(r.id));
    const modeledRunes = runesNeeding.filter((r) => this.runes.has(r.id));

    /*
     * Champions with a second form. Riot names their spells compound ("Neurotoxin
     * / Venomous Bite") and puts the second form's damage either in an
     * unclassified calculation on the same spell (Gnar's MegaTotalDamage) or in
     * a separate bin entry the extractor does not reach (Elise's
     * EliseSpiderQCast). Either way only one form is counted, so half the kit is
     * missing and nothing said so.
     */
    const dualForm = champions.filter((c) => Object.values(c.spells ?? {})
      .filter((sp) => / \/ /.test(sp.name ?? '')).length >= 2)
      .filter((c) => {
        /*
         * Covered when the slot carries a second damage source: either a form
         * variant merged from the other form's bin entry, or a recast on the
         * same spell, which is Lee Sin's case and not a gap at all.
         */
        const covered = Object.values(c.spells ?? {}).some((sp) => (sp.damageCalcs ?? [])
          .some((d) => d.formVariantOf || /recast|empowered/i.test(d.name ?? d)));
        return !covered;
      })
      .map((c) => c.name);

    return {
      patch: this.dataset.patch,
      dualForm,
      items: {
        total: items.length,
        withPassive: needsSpec.length,
        modeled: modeled.length,
        withBehaviour: withBehaviour.length,
        stubs: stubs.map((i) => i.name),
        stubsWithCalcs,
        unmodeled: needsSpec.filter((i) => !this.items.has(i.id)).map((i) => i.name),
      },
      champions: {
        total: champions.length,
        modeled: modeledChamps.length,
        unmodeled: champions.filter((c) => !this.abilities.has(c.alias)).map((c) => c.name),
        /*
         * A champion with no spec is not necessarily a gap. Soraka's passive is
         * a movement aura, Zilean's grants experience, Singed's and Jayce's are
         * movement speed -- a spec for any of them would be an empty one, and
         * counting them as missing understated coverage in the same way that
         * counting stubs as modelled overstated it.
         */
        noDamagePassive: champions
          .filter((c) => !this.abilities.has(c.alias))
          .filter((c) => !(c.passive?.damageCalcs ?? []).length)
          // A damage-named calculation the classifier did not type is still a
          // gap: Zyra's PlantDamage is unclassified, not absent.
          .filter((c) => !(c.passive?.unclassifiedCalcs ?? [])
            .some((n) => /damage|dmg|burn/i.test(n)))
          .map((c) => c.name),
      },
      runes: {
        total: runesNeeding.length,
        modeled: modeledRunes.length,
        unmodeled: runesNeeding.filter((r) => !this.runes.has(r.id)).map((r) => r.name),
      },
      warnings: this.warnings,
    };
  }
}
