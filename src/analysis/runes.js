import { Unit } from '../engine/unit.js';
import { evaluateBuild } from './metrics.js';
import { OBJECTIVES } from './objectives.js';

/**
 * Rune page construction, modelling the real system rather than treating runes
 * as a flat pool.
 *
 * Riot ships the structure in `perkstyles`, and it is strict:
 *
 *   row 0     keystone                    (kKeyStone)
 *   rows 1-3  minor runes                 (kMixedRegularSplashable)
 *   rows 4-6  stat shards                 (kStatMod, identical in every tree)
 *
 * A legal page is:
 *   - one primary tree: its keystone, plus one rune from each of rows 1, 2, 3
 *   - one secondary tree, different from the primary: exactly two runes, from
 *     two *different* rows among 1-3, and never a keystone
 *   - three stat shards, one from each of rows 4, 5 and 6
 *
 * Treating runes as an unconstrained pool produced pages with two keystones,
 * three trees, no shards and missing rows -- sets that cannot be equipped, so
 * any damage number attached to them was meaningless.
 */

/** Rows 4-6 are stat shards; they are the same list in every tree. */
const SHARD_ROWS = [4, 5, 6];
const KEYSTONE_ROW = 0;
const MINOR_ROWS = [1, 2, 3];

/** Index every rune by the tree and row Riot places it in. */
export function buildRuneIndex(dataset) {
  const byTree = new Map();
  const placement = new Map();

  for (const style of Object.values(dataset.runes.styles)) {
    const rows = new Map();
    style.slots.forEach((slot, row) => {
      const ids = (slot.perks ?? []).filter((id) => dataset.runes.perks[id]);
      rows.set(row, ids);
      for (const id of ids) {
        // A rune can occupy more than one row: Adaptive Force appears in both
        // shard rows 4 and 5, and Health Scaling in rows 5 and 6.
        if (!placement.has(id)) placement.set(id, []);
        placement.get(id).push({ style: style.id, row, type: slot.type });
      }
    });
    byTree.set(style.id, { id: style.id, name: style.name, rows });
  }
  return { byTree, placement };
}

/**
 * Runes that exist in the dataset but sit in no tree are not selectable in a
 * game -- Predator is one. They were previously eligible because placement was
 * treated as optional.
 */
export function selectableRunes(dataset, registry) {
  const { placement } = buildRuneIndex(dataset);
  return [...registry.runes.keys()].filter(
    (id) => dataset.runes.perks[id] && placement.has(id));
}

/** Where a rune sits, preferring a non-shard row when it appears in several. */
export function placementOf(placement, id, preferRow = null) {
  const spots = placement.get(id) ?? [];
  if (preferRow !== null) {
    const exact = spots.find((s) => s.row === preferRow);
    if (exact) return exact;
  }
  return spots.find((s) => !SHARD_ROWS.includes(s.row)) ?? spots[0] ?? null;
}

/**
 * Build the best legal page for one primary/secondary tree pairing.
 *
 * Within a pairing each slot is independent, so the best rune per slot is
 * chosen directly rather than searched -- the constraint that made a greedy
 * pool search illegal is exactly what makes a per-slot choice correct here.
 */
function bestPageForPair(ctx, primary, secondary) {
  const {
    engine, champion, target, items, level, maxOrder, duration, rotation, obj, baseline,
    modelled, config,
  } = ctx;
  const { byTree } = ctx.index;
  const canUse = (id) => modelled.has(id);

  const make = (runes) => new Unit({
    dataset: engine.dataset, registry: engine.registry, champion, level, maxOrder, items, runes, config,
  });
  /*
   * `-Infinity` is reserved for a rune that genuinely cannot be evaluated --
   * a modelling gap in the content layer, which is a real answer about that
   * rune. A ReferenceError or a TypeError is not that: it is a bug in this
   * file, and swallowing it makes the two indistinguishable.
   *
   * That is how the previous defect survived. `make` read `p.config` from a
   * scope with no `p`, so every call threw into this catch and every rune
   * scored -Infinity. No candidate ever beat another, `pickBest` took whichever
   * came first in each row, and the optimiser returned a legal-looking page it
   * had never actually scored -- with the objective making no difference to the
   * result. Letting programmer errors through means the next one fails loudly
   * on the first call instead of hiding behind a plausible page.
   */
  const evaluated = new Map();
  const score = (runes) => {
    const key = [...runes].sort((a, b) => a - b).join(',');
    if (evaluated.has(key)) return evaluated.get(key);
    let value;
    try {
      value = obj.score(
        evaluateBuild(make(runes), target, {
          duration, rotation, registry: engine.registry,
        }),
        baseline);
    } catch (e) {
      if (e instanceof ReferenceError || e instanceof TypeError || e instanceof SyntaxError) throw e;
      value = -Infinity;
    }
    evaluated.set(key, value);
    return value;
  };

  const chosen = [];

  /**
   * Pick the best candidate for a slot, and take it even when it does not
   * improve the score.
   *
   * Every slot on a rune page is free: leaving one empty is not an option in
   * game. Requiring an improvement produced pages that skipped Precision's
   * first row entirely (its options are sustain, not damage) and took one stat
   * shard instead of three -- pages no player could equip, and which understated
   * the build by whatever those slots were worth.
   */
  /**
   * The pool behind each chosen slot, so a slot can be re-picked later, and
   * the row each slot currently occupies.
   *
   * A secondary slot stores `null` for its pool: it ranges over all three
   * minor rows rather than the one it happens to hold, because *which* two
   * rows the secondary uses is itself a greedy choice and has to be revisable.
   */
  const slotPools = [];
  const slotRows = [];
  const secondarySlots = [];
  const pickBest = (candidates, { mustPick = true, row = null } = {}) => {
    let best = null;
    for (const id of candidates) {
      if (!canUse(id) || chosen.includes(id)) continue;
      const s = score([...chosen, id]);
      if (!best || s > best.score) best = { id, score: s };
    }
    if (!best) return null;
    if (mustPick || best.score > score(chosen)) {
      chosen.push(best.id);
      slotPools.push(candidates);
      slotRows.push(row);
      return best.id;
    }
    return null;
  };

  // Primary: keystone, then one rune from each minor row.
  const keystones = byTree.get(primary).rows.get(KEYSTONE_ROW) ?? [];
  if (ctx.lockKeystone) {
    // Another tree's keystone is not a legal page, so that pairing is skipped.
    if (!keystones.includes(ctx.lockKeystone)) return null;
    chosen.push(ctx.lockKeystone);
    slotPools.push(keystones);
    // Keep the row ledger aligned: every other slot indexes into it, and a
    // missing entry shifted the secondary rows and produced illegal pages.
    slotRows.push(KEYSTONE_ROW);
  } else {
    pickBest(keystones, { row: KEYSTONE_ROW });
  }
  for (const row of MINOR_ROWS) pickBest(byTree.get(primary).rows.get(row) ?? [], { row });

  // Secondary: two runes from two different minor rows, never a keystone.
  const secondaryRows = MINOR_ROWS.map((row) => ({
    row, ids: byTree.get(secondary).rows.get(row) ?? [],
  }));
  const usedSecondaryRows = new Set();
  for (let i = 0; i < 2; i++) {
    let best = null;
    for (const { row, ids } of secondaryRows) {
      if (usedSecondaryRows.has(row)) continue;
      for (const id of ids) {
        if (!canUse(id) || chosen.includes(id)) continue;
        const s = score([...chosen, id]);
        if (!best || s > best.score) best = { id, row, score: s };
      }
    }
    if (best) {
      secondarySlots.push(chosen.length);
      chosen.push(best.id);
      slotPools.push(null);
      slotRows.push(best.row);
      usedSecondaryRows.add(best.row);
    }
  }

  /*
   * Shards: exactly one per shard row, and the same shard may legitimately be
   * taken in more than one row -- Adaptive Force sits in rows 4 and 5, and
   * taking both is a normal page. So shards are chosen per row and duplicates
   * are allowed, unlike the unique rune slots above.
   */
  const shards = [];
  const shardPools = [];
  /*
   * The row each chosen shard actually came from, rather than its position in
   * the list. A row with no usable candidate shifts every later shard down one
   * place, and reporting `SHARD_ROWS[i]` then labelled them with rows they do
   * not occupy.
   */
  const shardRows = [];
  for (const row of SHARD_ROWS) {
    const candidates = byTree.get(primary).rows.get(row) ?? [];
    let best = null;
    for (const id of candidates) {
      if (!canUse(id)) continue;
      const s = score([...chosen, ...shards, id]);
      if (!best || s > best.score) best = { id, row, score: s };
    }
    if (best) { shards.push(best.id); shardPools.push(candidates); shardRows.push(row); }
  }

  /*
   * Coordinate ascent over the finished page.
   *
   * Each slot above is scored against a page that does not exist yet: the
   * keystone is chosen before a single minor rune supports it, so a keystone
   * that is strongest alone wins over one that is strongest in company. That
   * picked Press the Attack over Hail of Blades on a build whose finished page
   * prefers Hail of Blades by a clear margin.
   *
   * Re-picking every slot against the complete page, until nothing moves,
   * removes the ordering bias. A swap is only taken on a strict improvement,
   * so the page score rises monotonically and the pass cannot cycle; the cap
   * bounds the work rather than guarding against a loop.
   */
  const refineOnce = () => {
    let moved = false;
    /*
     * The page only changes when a swap is accepted, so the incumbent score is
     * carried rather than recomputed for each slot in turn. Re-deriving it nine
     * times a pass was 41% of the optimiser's evaluations, and each one is a
     * fresh `Unit` and a full metrics pass.
     */
    let current = score([...chosen, ...shards]);
    for (let i = 0; i < chosen.length; i++) {
      /*
       * Slot 0 is the keystone. When it is locked the page is being built
       * *around* it -- that is the whole point of ranking keystones -- so this
       * pass must not swap it back to the unconstrained optimum, which is what
       * made every keystone return the same page and the same score.
       */
      if (ctx.lockKeystone && i === 0) continue;
      /*
       * A secondary slot ranges over all three minor rows, not merely the row
       * it happens to hold. Which two rows the secondary uses was decided
       * greedily against a half-built page -- the very bias this pass exists to
       * remove -- so leaving the row fixed would only half-correct it. The
       * other secondary slot's row stays off limits, because no page may take
       * two runes from one row.
       */
      const isSecondary = secondarySlots.includes(i);
      const blocked = isSecondary
        ? slotRows[secondarySlots.find((j) => j !== i)] : null;
      const pool = isSecondary
        ? secondaryRows.flatMap(({ row, ids }) => (
          row === blocked ? [] : ids.map((id) => ({ id, row }))))
        : (slotPools[i] ?? []).map((id) => ({ id, row: slotRows[i] }));

      let best = { id: chosen[i], row: slotRows[i], score: current };
      for (const { id, row } of pool) {
        if (!canUse(id)) continue;
        if (chosen.some((c, j) => j !== i && c === id)) continue;
        const trial = [...chosen];
        trial[i] = id;
        const s = score([...trial, ...shards]);
        if (s > best.score) best = { id, row, score: s };
      }
      if (best.id !== chosen[i]) {
        chosen[i] = best.id;
        slotRows[i] = best.row;
        current = best.score;
        moved = true;
      }
    }
    for (let i = 0; i < shards.length; i++) {
      const pool = shardPools[i] ?? [];
      let best = { id: shards[i], score: current };
      for (const id of pool) {
        if (!canUse(id)) continue;
        const trial = [...shards];
        trial[i] = id;
        const s = score([...chosen, ...trial]);
        if (s > best.score) best = { id, score: s };
      }
      if (best.id !== shards[i]) {
        shards[i] = best.id;
        current = best.score;
        moved = true;
      }
    }
    return moved;
  };
  for (let pass = 0; pass < 4 && refineOnce(); pass++) { /* until stable */ }

  const runes = [...chosen, ...shards];
  return { runes, shardRows, score: score(runes), primary, secondary };
}

/**
 * Search every legal primary/secondary tree pairing and keep the best page.
 * Five trees give twenty ordered pairings, which is small enough to evaluate
 * exhaustively rather than approximate.
 */
export function optimizeRunePage(p) {
  const {
    engine, champion, target, items = [], objective = 'damage',
    level = 18, duration = 10, rotation, maxOrder = null,
  } = p;
  const { dataset, registry } = engine;
  const obj = OBJECTIVES[objective];
  if (!obj) throw new Error(`Unknown objective "${objective}"`);

  const index = buildRuneIndex(dataset);
  const modelled = new Set(selectableRunes(dataset, registry));

  /*
   * Situational context, named once. It has to reach the scorer as well as the
   * baseline and the final build: the scorer reads it to construct every
   * candidate unit, and reaching for the caller's argument object from that
   * scope threw on every single call. Three hand-written copies of
   * `{ ...(p.config ?? {}), duration }` are what let the three drift apart in
   * the first place.
   */
  const config = { ...(p.config ?? {}), duration };
  const build = (runes) => new Unit({ dataset, registry, champion, level, maxOrder, items, runes, config });

  const baseline = evaluateBuild(build([]), target, { duration, rotation, registry });

  const ctx = {
    engine, champion, target, items, level, maxOrder, duration, rotation,
    obj, baseline, modelled, index, config,
    /*
     * Force a keystone and build the best legal page around it. Ranking
     * keystones honestly requires that: a keystone is only as good as the page
     * it can be played in, so they are compared as whole pages rather than one
     * rune swapped into somebody else's tree.
     */
    lockKeystone: p.lockKeystone ?? null,
  };

  const trees = [...index.byTree.keys()];

  /*
   * Every keystone gets its own page, and the best page wins.
   *
   * The keystone used to be picked greedily first, against a page that did not
   * exist yet, and the refinement pass could not escape that choice because
   * moving the keystone alone makes the page worse before it makes it better.
   * Building each page *around* a fixed keystone finds pages the greedy search
   * could not reach: on Kled it turned up a Press the Attack page worth 1,761
   * against the 1,737 the unconstrained search settled for.
   *
   * It costs roughly three times the evaluations, which a search already
   * measured in seconds can afford.
   */
  const candidates = ctx.lockKeystone ? [ctx.lockKeystone] : [...index.placement]
    .filter(([, places]) => places.some((pl) => pl.row === KEYSTONE_ROW))
    .map(([id]) => id)
    .filter((id) => modelled.has(id));

  let best = null;
  /** The best page for each keystone, kept so callers can rank them. */
  const perKeystone = [];
  for (const keystone of candidates) {
    let top = null;
    for (const primary of trees) {
      for (const secondary of trees) {
        if (primary === secondary) continue;
        const page = bestPageForPair({ ...ctx, lockKeystone: keystone }, primary, secondary);
        if (page && (!top || page.score > top.score)) top = page;
      }
    }
    if (!top) continue;
    perKeystone.push(top);
    if (!best || top.score > best.score) best = top;
  }

  if (!best) return null;

  const metrics = evaluateBuild(build(best.runes), target, { duration, rotation, registry });

  return {
    objective,
    /*
     * Every keystone's best page, strongest first, with how far behind the
     * leader each one is. A keystone two percent off is a real choice a player
     * might make for reasons the simulator cannot see; one twenty percent off
     * is not. Reporting only the winner hid that difference entirely.
     */
    ranked: [...perKeystone]
      .sort((a, b) => b.score - a.score)
      .map((page) => ({
        runes: page.runes,
        keystone: dataset.runes.perks[page.runes[0]]?.name ?? '?',
        primaryTree: index.byTree.get(page.primary).name,
        secondaryTree: index.byTree.get(page.secondary).name,
        names: page.runes.map((id) => dataset.runes.perks[id].name),
        score: page.score,
        behind: best.score > 0 ? (page.score / best.score) - 1 : 0,
      })),
    runes: best.runes,
    runeNames: best.runes.map((id) => dataset.runes.perks[id].name),
    primaryTree: index.byTree.get(best.primary).name,
    secondaryTree: index.byTree.get(best.secondary).name,
    layout: best.runes.map((id, i) => {
      const shardIndex = i - (best.runes.length - best.shardRows.length);
      const preferRow = shardIndex >= 0 ? best.shardRows[shardIndex] : null;
      const place = placementOf(index.placement, id, preferRow);
      return {
        id,
        name: dataset.runes.perks[id].name,
        // Shard rows are identical in every tree, so naming one is misleading.
        tree: SHARD_ROWS.includes(place.row)
          ? 'any' : index.byTree.get(place.style).name,
        row: place.row,
        kind: place.row === KEYSTONE_ROW ? 'keystone'
          : SHARD_ROWS.includes(place.row) ? 'shard' : 'minor',
        /*
         * Which half of the page this rune occupies. A page is keystone plus
         * three minors in the primary tree, then two minors in the secondary --
         * a rule `kind` alone cannot express, since it calls all five minors
         * the same thing and leaves the 3/2 split invisible in the output.
         */
        side: SHARD_ROWS.includes(place.row) ? 'shard'
          : place.style === best.primary ? 'primary' : 'secondary',
      };
    }),
    baseline,
    best: metrics,
    eligible: modelled.size,
    totalRunes: Object.keys(dataset.runes.perks).length,
  };
}

/**
 * Validate that a page could actually be equipped.
 *
 * Both halves of "equippable" are checked. The upper bounds -- two keystones,
 * three trees, two runes from one row -- reject a page that takes too much; the
 * counts below reject one that takes too little. Only the first half existed,
 * so an empty array, a lone keystone, and six minors with no keystone and no
 * shards all validated clean. That is not a theoretical gap: the module's own
 * docstring names "no shards and missing rows" as a failure this is here to
 * catch, and a caller using it to decide which pages are legal rivals was
 * quietly admitting keystone-less pages as though a player could equip them.
 */
export function validateRunePage(dataset, runeIds) {
  const { placement } = buildRuneIndex(dataset);
  const problems = [];
  const trees = new Set();
  const keystones = [];
  const rowsByTree = new Map();
  let shardCount = 0;

  for (const id of runeIds) {
    const place = placementOf(placement, id);
    if (!place) {
      problems.push(`${dataset.runes.perks[id]?.name ?? id} belongs to no tree`);
      continue;
    }
    if (!SHARD_ROWS.includes(place.row)) trees.add(place.style);
    if (place.row === KEYSTONE_ROW) keystones.push(id);
    // Shard rows are slots rather than exclusive choices, so they are not
    // subject to the one-per-row rule that governs keystone and minor rows.
    if (SHARD_ROWS.includes(place.row)) { shardCount += 1; continue; }
    const key = `${place.style}:${place.row}`;
    rowsByTree.set(key, (rowsByTree.get(key) ?? 0) + 1);
  }

  if (keystones.length > 1) problems.push(`${keystones.length} keystones; only one is allowed`);
  if (trees.size > 2) problems.push(`${trees.size} trees used; only two are allowed`);
  for (const [key, count] of rowsByTree) {
    if (count > 1) problems.push(`${count} runes taken from row ${key}`);
  }

  // A page is keystone + three primary minors + two secondary minors + three
  // shards. Anything short of that is a page no player could equip either.
  const minors = [...rowsByTree.values()].reduce((a, b) => a + b, 0) - keystones.length;
  if (keystones.length < 1) problems.push('no keystone; a page must take exactly one');
  if (trees.size < 2) problems.push(`${trees.size} trees used; a page must take two`);
  if (minors !== 5) problems.push(`${minors} minor runes; a page takes five (three primary, two secondary)`);
  if (shardCount !== SHARD_ROWS.length) {
    problems.push(`${shardCount} stat shards; a page takes ${SHARD_ROWS.length}, one per shard row`);
  }
  return problems;
}
