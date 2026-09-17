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
  const { engine, champion, target, items, level, duration, rotation, obj, baseline, modelled } = ctx;
  const { byTree } = ctx.index;
  const canUse = (id) => modelled.has(id);

  const make = (runes) => new Unit({
    dataset: engine.dataset, registry: engine.registry, champion, level, items, runes,
    config: { ...(p.config ?? {}), duration },
  });
  const score = (runes) => {
    try {
      return obj.score(
        evaluateBuild(make(runes), target, {
          duration, rotation, registry: engine.registry,
        }),
        baseline);
    } catch {
      return -Infinity;
    }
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
  const pickBest = (candidates, { mustPick = true } = {}) => {
    let best = null;
    for (const id of candidates) {
      if (!canUse(id) || chosen.includes(id)) continue;
      const s = score([...chosen, id]);
      if (!best || s > best.score) best = { id, score: s };
    }
    if (!best) return null;
    if (mustPick || best.score > score(chosen)) {
      chosen.push(best.id);
      return best.id;
    }
    return null;
  };

  // Primary: keystone, then one rune from each minor row.
  pickBest(byTree.get(primary).rows.get(KEYSTONE_ROW) ?? []);
  for (const row of MINOR_ROWS) pickBest(byTree.get(primary).rows.get(row) ?? []);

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
      chosen.push(best.id);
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
  for (const row of SHARD_ROWS) {
    const candidates = byTree.get(primary).rows.get(row) ?? [];
    let best = null;
    for (const id of candidates) {
      if (!canUse(id)) continue;
      const s = score([...chosen, ...shards, id]);
      if (!best || s > best.score) best = { id, row, score: s };
    }
    if (best) shards.push(best.id);
  }

  const runes = [...chosen, ...shards];
  return { runes, shardRows: shards.map((id, i) => SHARD_ROWS[i]), score: score(runes), primary, secondary };
}

/**
 * Search every legal primary/secondary tree pairing and keep the best page.
 * Five trees give twenty ordered pairings, which is small enough to evaluate
 * exhaustively rather than approximate.
 */
export function optimizeRunePage(p) {
  const {
    engine, champion, target, items = [], objective = 'damage',
    level = 18, duration = 10, rotation,
  } = p;
  const { dataset, registry } = engine;
  const obj = OBJECTIVES[objective];
  if (!obj) throw new Error(`Unknown objective "${objective}"`);

  const index = buildRuneIndex(dataset);
  const modelled = new Set(selectableRunes(dataset, registry));

  const baseline = evaluateBuild(
    new Unit({ dataset, registry, champion, level, items, runes: [], config: { ...(p.config ?? {}), duration } }),
    target, { duration, rotation, registry });

  const ctx = {
    engine, champion, target, items, level, duration, rotation,
    obj, baseline, modelled, index,
  };

  const trees = [...index.byTree.keys()];
  let best = null;
  for (const primary of trees) {
    for (const secondary of trees) {
      if (primary === secondary) continue;
      const page = bestPageForPair(ctx, primary, secondary);
      if (!best || page.score > best.score) best = page;
    }
  }

  const finalUnit = new Unit({
    dataset, registry, champion, level, items, runes: best.runes, config: { ...(p.config ?? {}), duration },
  });
  const metrics = evaluateBuild(finalUnit, target, { duration, rotation, registry });

  return {
    objective,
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

/** Validate that a page could actually be equipped. */
export function validateRunePage(dataset, runeIds) {
  const { placement } = buildRuneIndex(dataset);
  const problems = [];
  const trees = new Set();
  const keystones = [];
  const rowsByTree = new Map();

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
    if (SHARD_ROWS.includes(place.row)) continue;
    const key = `${place.style}:${place.row}`;
    rowsByTree.set(key, (rowsByTree.get(key) ?? 0) + 1);
  }

  if (keystones.length > 1) problems.push(`${keystones.length} keystones; only one is allowed`);
  if (trees.size > 2) problems.push(`${trees.size} trees used; only two are allowed`);
  for (const [key, count] of rowsByTree) {
    if (count > 1) problems.push(`${count} runes taken from row ${key}`);
  }
  return problems;
}
