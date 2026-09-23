import { Unit } from '../engine/unit.js';
import { evaluateBuild, buildGold } from './metrics.js';
import { championDamageProfile } from './threat.js';
import { canonicalItems, isBoots, canPurchase } from '../data/items-view.js';
import { OBJECTIVES } from './objectives.js';
import { resolveResist } from '../engine/damage.js';
import { ENGINE_ASSUMPTIONS } from '../engine/constants.js';
import { optimizeRunePage, validateRunePage } from './runes.js';

export { OBJECTIVES, validateRunePage, isBoots };

/**
 * Build and rune optimisation.
 *
 * Search is a beam search over *sequential purchases*, which is deliberate: a
 * build is bought one item at a time, so the search order is the build path.
 * Pure greedy would lock in a strong first item that dead-ends; a beam keeps
 * several partial builds alive and lets a weaker first item win if it sets up a
 * better finish.
 *
 * Every score is produced by the simulator and the metric functions, so a
 * recommendation is always traceable to numbers the CLI can print.
 */

/* ───────────────────────────────────────────────────────── candidate pool */

/**
 * Narrow the item pool to what could plausibly help this champion.
 *
 * The filter is grounded in the champion's own auto-derived damage profile, not
 * in a hand-maintained class list: a champion whose kit is 80% magic damage
 * does not get offered crit items, because crit cannot apply to that damage.
 */
export function candidateItems(dataset, registry, alias, opts = {}) {
  const { includeDefensive = true, minGold = 800, level = 18, style = 'auto' } = opts;
  const profile = championDamageProfile(dataset, registry, alias, { level });

  /*
   * Both halves of the shop are open by default, and the objective decides.
   *
   * This used to pick a side from the kit's damage profile, which removed every
   * attack damage item before the search began for a champion dealing 96% magic
   * -- so Yunara, whose autos are physical and whose passive converts critical
   * strikes, could not be given the mixed build that beats either pure one.
   *
   * The filter was there to stop nonsense like an attack damage Lux, and the
   * objective does that better: asked for burst, the open pool picks her
   * Shadowflame and Rabadon's build unchanged, because ability power genuinely
   * wins burst for her. Asked for sustained damage it picks hydras, which
   * genuinely is more damage over ten seconds against one target. That is the
   * metric answering the question put to it rather than a filter deciding in
   * advance what a champion is allowed to build.
   *
   * `style` still narrows deliberately, for asking what one pool alone can do.
   */
  let physical = true;
  let magical = true;
  if (style === 'ad' || style === 'crit') { magical = false; }
  else if (style === 'ap') { physical = false; }
  /*
   * `hybrid` opens both halves of the shop at once. The derived filter picks a
   * side from the kit's damage profile, which for a champion dealing 96% magic
   * removes every attack damage item before the search begins -- so a build
   * mixing on-hit magic with attack speed and critical strike could not be
   * found even when it is the better one.
   */


  const champion = dataset.champions[alias];
  return canonicalItems(dataset).filter((i) => {
    if (i.requiredChampion) return false;
    // Ranged-only items are not in a melee champion's shop, and vice versa.
    if (!canPurchase(i, champion)) return false;
    if (i.gold.total < minGold) return false;
    // Skip components: only items that nothing builds out of, plus boots.
    const isFinished = (i.into ?? []).length === 0;
    if (!isFinished) return false;

    const s = i.stats;
    const offensive = s.attackDamage || s.abilityPower || s.attackSpeedPct
      || s.critChance || s.lethality || s.percentArmorPen || s.flatMagicPen
      || s.percentMagicPen || s.abilityHaste;
    const defensive = s.health || s.armor || s.magicResist;

    if (offensive) {
      // An AD/crit item is useless to a kit that deals no physical damage.
      if ((s.attackDamage || s.critChance || s.lethality || s.percentArmorPen)
          && !physical && !s.abilityPower) return false;
      if ((s.abilityPower || s.flatMagicPen || s.percentMagicPen)
          && !magical && !s.attackDamage) return false;
      /*
       * `crit` narrows further to what a crit carry actually buys: the item has
       * to carry crit itself, or the attack damage and attack speed that crit
       * multiplies. Lethality and armour penetration are AD but belong to the
       * assassin build, and would otherwise fill the slots.
       */
      if (style === 'crit'
        && !(s.critChance || s.attackDamage || s.attackSpeedPct)) return false;
      if (style === 'crit' && !s.critChance && (s.lethality || s.percentArmorPen)) return false;
      return true;
    }
    return includeDefensive && !!defensive;
  });
}

/* ───────────────────────────────────────────────────────────── the search */

/**
 * Beam search over sequential item purchases.
 *
 * @param {object} p
 * @param {object} p.engine        { dataset, registry }
 * @param {string} p.champion
 * @param {object} p.target
 * @param {string} p.objective     key of OBJECTIVES
 * @param {number} p.slots         items to buy (default 6)
 * @param {number} p.beam          partial builds kept per step
 * @param {number[]} p.locked      item ids that must be in the build
 * @param {number[]} p.runes
 */
export function optimizeBuild(p) {
  const {
    engine, champion, target, objective = 'damage', slots = 6, beam = 4,
    locked = [], banned = [], runes = [], level = 18, duration = 10, rotation,
    /** Basic-ability max order every candidate unit derives its ranks from. */
    maxOrder = null,
    candidates: providedCandidates, requireBoots = true, style = 'auto',
    maxGold = Infinity,
    /** Seed the open search from the narrowed pools (see `SEED_STYLES`). */
    multiStart = true,
    /** Extra item sets to refine from, for callers that already searched the narrowed pools. */
    seeds: providedSeeds = [],
    /*
     * Situational context, forwarded to every unit the search builds. The
     * search used to construct them with the window length alone, so a
     * caller asking for a recommendation at a quarter health got one for a
     * champion at full.
     */
    config = {},
  } = p;
  const { dataset, registry } = engine;
  const obj = OBJECTIVES[objective];
  if (!obj) throw new Error(`Unknown objective "${objective}". Have: ${Object.keys(OBJECTIVES).join(', ')}`);

  const all = providedCandidates ?? candidateItems(dataset, registry, champion, { level, style });

  /*
   * Boots occupy a slot of their own. Every real build buys exactly one pair,
   * and the optimizer never chose any on its own because movement speed enters
   * no metric -- so it spent all six slots on damage and returned builds nobody
   * would play. Boots are therefore excluded from the general pool and fill a
   * reserved slot, unless the caller has already locked a pair.
   */
  const bootsPool = all.filter((i) => isBoots(i));
  const lockedBoots = locked.some((id) => isBoots(dataset.items[id]));
  const reserveBootsSlot = requireBoots && !lockedBoots && bootsPool.length > 0;

  const pool = all
    // `banned` is how a caller asks what a build loses without one item.
    .filter((i) => !locked.includes(i.id) && !banned.includes(i.id))
    .filter((i) => !reserveBootsSlot || !isBoots(i));

  const make = (items) => new Unit({
    dataset, registry, champion, level, maxOrder, items, runes, config: { ...config, duration },
  });
  /*
   * Weight effective health by the damage the enemy actually deals. The
   * `metrics` command already did this and the optimizer did not, so a build
   * recommended against a team dealing 80% magic damage valued armour and magic
   * resistance equally -- the one decision a threat analysis exists to inform.
   */
  const split = target.threat ? {
    physicalShare: target.threat.incoming.physical,
    magicShare: target.threat.incoming.magic,
    /*
     * And the penetration they carry, which decides how much a point of
     * resistance is actually worth against this team.
     */
    flatPen: Math.max(target.threat.defenses.avgFlatArmorPen ?? 0,
      target.threat.defenses.avgFlatMagicPen ?? 0),
    percentPen: Math.max(target.threat.defenses.avgPercentArmorPen ?? 0,
      target.threat.defenses.avgPercentMagicPen ?? 0),
  } : {};

  const evaluate = (items) => evaluateBuild(make(items), target, {
    duration, rotation, registry, ...split,
  });

  const baseline = evaluate(locked);
  const scoreOf = (m) => obj.score(m, baseline);

  /*
   * The beam has to scale with the pool. Opening both halves of the shop
   * doubled the candidates to around 110, and at the old default of 4 the
   * search reached a worse build from the larger pool than from a subset of it
   * -- Yunara's burst read 7,897 with every item available against 8,204 with
   * only the attack damage half, which cannot be true of a superset and is the
   * signature of a beam too narrow to hold the right partial build.
   *
   * One kept entry per seven candidates recovers it, and a caller asking for a
   * wider beam still gets one. The cost is a few seconds rather than one.
   */
  const width = Math.max(beam, Math.ceil(pool.length / 7));

  let frontier = [{
    items: [...locked], metrics: baseline, score: scoreOf(baseline), parent: null, added: null,
  }];

  /*
   * A gold budget answers the question the search could not: not "what are the
   * best six items" but "what is the best I can afford right now", which is the
   * decision actually being made in a game. The cheapest pair of boots is held
   * back when the boots slot is reserved, so a budget cannot be spent to the
   * point where the required pair no longer fits.
   */
  const cheapestBoots = reserveBootsSlot
    ? Math.min(...bootsPool.map((i) => i.gold?.total ?? 0)) : 0;
  const affordable = (items) => {
    if (!Number.isFinite(maxGold)) return true;
    return buildGold(make(items)) + cheapestBoots <= maxGold;
  };

  const itemSlots = reserveBootsSlot ? slots - 1 : slots;
  for (let slot = locked.length; slot < itemSlots; slot++) {
    const next = [];
    for (const node of frontier) {
      for (const item of pool) {
        if (node.items.includes(item.id)) continue;
        // One pair of boots is enough.
        if (isBoots(item) && node.items.some((id) => isBoots(dataset.items[id]))) continue;
        // Fatality and its kin: one item per capped group.
        if (!groupsAllow(dataset, node.items, item)) continue;
        const items = [...node.items, item.id];
        if (!affordable(items)) continue;
        let metrics;
        try {
          metrics = evaluate(items);
        } catch {
          continue;
        }
        next.push({ items, metrics, score: scoreOf(metrics), added: item, parent: node });
      }
    }
    if (!next.length) break;
    next.sort((a, b) => b.score - a.score);
    if (!next.length) break;  // nothing else fits the budget
    frontier = next.slice(0, width);
  }

  let best = frontier[0];

  /*
   * Fill the reserved slot with whichever boots most improve the finished
   * build. Chosen last because boots are a small, largely stat-only purchase:
   * which pair is best depends on the rest of the build, not the reverse.
   */
  let chosenBoots = null;
  if (reserveBootsSlot) {
    let bestBoots = null;
    for (const boot of bootsPool) {
      if (!groupsAllow(dataset, best.items, boot)) continue;
      const items = [...best.items, boot.id];
      if (Number.isFinite(maxGold) && buildGold(make(items)) > maxGold) continue;
      let metrics;
      try { metrics = evaluate(items); } catch { continue; }
      const score = scoreOf(metrics);
      if (!bestBoots || score > bestBoots.score) {
        bestBoots = { items, metrics, score, added: boot, parent: best };
      }
    }
    if (bestBoots) { chosenBoots = bestBoots.added; best = bestBoots; }
  }

  /*
   * Refinement. The beam commits to purchase prefixes, so it misses two kinds of
   * build: one whose key item is worthless early and strong late (it never
   * survives the cut at the step it would be bought), and one from a narrow
   * style whose prefixes are crowded out of a wide pool by another style's.
   * Widening the beam fixes neither; 4 through 40 return the same build.
   *
   * So the finished build is repaired in two steps. Each narrowed pool is
   * searched on its own and its answer tried as a starting point, which makes
   * "a bigger pool never scores worse" hold by construction. Then single items
   * are swapped, steepest ascent, until nothing improves. Each swap round is a
   * few hundred evaluations against the beam's tens of thousands, and neither
   * step can move to a lower score.
   *
   * `refineFrom` is the beam's own answer, so the reported gain covers both.
   */
  const refineFrom = best;
  let seeded = false;
  const startingPoints = [...providedSeeds];
  /** Returned as well as used: they are the champion's other builds, already paid for. */
  const seedBuilds = [];
  if (multiStart && style === 'auto' && !providedCandidates) {
    for (const seedStyle of SEED_STYLES) {
      try {
        // A pool too small to fill six slots simply contributes no seed.
        const seed = optimizeBuild({ ...p, style: seedStyle, multiStart: false });
        seedBuilds.push({ style: seedStyle, items: seed.items, score: seed.score });
        startingPoints.push(seed.items);
      } catch { /* not a viable pool for this champion */ }
    }
  }
  for (const candidate of startingPoints) {
    const items = (candidate ?? []).filter(Boolean);
    if (!items.length) continue;
    // A seed that drops a locked item is not a build this caller asked for.
    if (!locked.every((id) => items.includes(id))) continue;
    if (items.some((id) => banned.includes(id))) continue;
    let metrics;
    try { metrics = evaluate(items); } catch { continue; }
    const score = scoreOf(metrics);
    if (score > best.score) {
      best = { items, metrics, score };
      chosenBoots = dataset.items[items.find((id) => isBoots(dataset.items[id]))] ?? chosenBoots;
      seeded = true;
    }
  }

  let swaps = 0;
  for (let round = 0; round < MAX_REFINE_ROUNDS; round++) {
    let move = null;
    for (let i = 0; i < best.items.length; i++) {
      const current = dataset.items[best.items[i]];
      if (locked.includes(best.items[i])) continue;
      /*
       * A boots slot can only be refilled with boots and a normal slot only
       * with a normal item, otherwise a swap could leave the build with two
       * pairs or none -- neither is a build anyone can play.
       */
      const swapIn = isBoots(current) ? bootsPool : pool;
      for (const item of swapIn) {
        if (best.items.includes(item.id)) continue;
        if (banned.includes(item.id)) continue;
        const items = best.items.map((id, j) => (j === i ? item.id : id));
        if (!isBoots(current) && isBoots(item)
          && items.some((id, j) => j !== i && isBoots(dataset.items[id]))) continue;
        if (!groupsAllow(dataset, items.filter((_, j) => j !== i), item)) continue;
        if (!affordable(items)) continue;
        let metrics;
        try { metrics = evaluate(items); } catch { continue; }
        const score = scoreOf(metrics);
        if (score > best.score + 1e-9 && (!move || score > move.score)) {
          move = { items, metrics, score, swappedIn: item, swappedOut: current };
        }
      }
    }
    if (!move) break;
    best = { items: move.items, metrics: move.metrics, score: move.score };
    if (isBoots(move.swappedIn)) chosenBoots = move.swappedIn;
    swaps++;
  }

  /*
   * A seeded or swapped build has no purchase lineage, so rebuild one greedily
   * (locked items first, then whichever item most improves what is bought) and
   * hand the path code the node chain it expects.
   */
  if (swaps || seeded) {
    const remaining = best.items.filter((id) => !locked.includes(id));
    let node = { items: [...locked], metrics: baseline, score: scoreOf(baseline), added: null, parent: null };
    while (remaining.length) {
      let pick = null;
      for (const id of remaining) {
        const items = [...node.items, id];
        let metrics;
        try { metrics = evaluate(items); } catch { continue; }
        const score = scoreOf(metrics);
        if (!pick || score > pick.score) pick = { id, items, metrics, score };
      }
      if (!pick) break;
      node = {
        items: pick.items, metrics: pick.metrics, score: pick.score,
        added: dataset.items[pick.id], parent: node,
      };
      remaining.splice(remaining.indexOf(pick.id), 1);
    }
    best = node;
  }

  const baselineScore = scoreOf(baseline);

  /*
   * Reconstruct the purchase order from the winning node's own lineage. Reading
   * "best node at each step" instead would report a path that does not lead to
   * the recommended build, because the winner can descend from a beam entry
   * that was never top-ranked at an intermediate step.
   */
  const path = [];
  for (let node = best; node && node.added; node = node.parent) {
    path.unshift({
      step: node.items.length,
      item: node.added.name,
      itemId: node.added.id,
      gold: buildGold(make(node.items)),
      score: node.score,
      metrics: node.metrics,
      /**
       * Whether this item's unique passive is actually simulated. An unmodelled
       * passive contributes nothing, so the search systematically undervalues
       * passive-heavy items and overvalues stat-heavy ones. Surfacing this per
       * item is the difference between a recommendation you can trust and one
       * that merely looks authoritative.
       */
      modelled: registry.items.has(node.added.id),
      hasPassive: /<passive>|<active>/i.test(node.added.rawDescription ?? ''),
      /*
       * What this purchase actually bought, against this target. A step can
       * gain nothing at all: once a build's penetration has already reduced a
       * resistance to zero, further penetration is worth literally zero, and
       * the search will then pick an arbitrary item among equals. Reporting the
       * gain makes that visible instead of presenting a dead slot as a
       * recommendation.
       */
      gain: node.score - (node.parent?.score ?? baselineScore),
    });
  }

  /*
   * The walk back from the best node stops at the root, which already holds
   * the locked items, so `recommend --locked X,Y` printed a path starting at
   * step 3 with X and Y appearing only in the final line. They are part of the
   * build and belong in the table; each row shows the build as it stands once
   * that locked item is in, and carries no gain because it was never a choice.
   */
  for (let i = locked.length - 1; i >= 0; i--) {
    const item = dataset.items[locked[i]];
    if (!item) continue;
    const prefix = locked.slice(0, i + 1);
    let metrics = null;
    try { metrics = evaluate(prefix); } catch { metrics = null; }
    if (!metrics) continue;
    path.unshift({
      step: prefix.length,
      item: item.name,
      itemId: item.id,
      gold: buildGold(make(prefix)),
      score: scoreOf(metrics),
      metrics,
      modelled: registry.items.has(item.id),
      hasPassive: /<passive>|<active>/i.test(item.rawDescription ?? ''),
      locked: true,
    });
  }

  const unmodelledPicks = path.filter((s) => s.hasPassive && !s.modelled);
  return {
    /** What each narrowed pool reached on the way. */
    seedBuilds,
    /** What refinement recovered after the beam. Non-zero means the beam missed a build. */
    refinement: {
      swaps,
      gain: scoreOf(best.metrics) - refineFrom.score,
      seeded,
      percent: refineFrom.score > 0
        ? (scoreOf(best.metrics) / refineFrom.score) - 1 : 0,
    },
    objective,
    objectiveLabel: obj.label,
    champion: dataset.champions[champion].name,
    baseline,
    best: best.metrics,
    /** This build's score on its own objective, so callers can compare two. */
    score: scoreOf(best.metrics),
    items: best.items,
    itemNames: best.items.map((id) => dataset.items[id].name),
    path,
    unmodelledPicks,
    boots: chosenBoots ? { id: chosenBoots.id, name: chosenBoots.name } : null,
    /*
     * What the target's resistances actually are once the finished build's
     * penetration is applied. A zero here means every further point of
     * penetration in this build is worth nothing, which is the usual reason a
     * late slot shows no gain -- so the number is reported rather than left for
     * the reader to infer from a flat column.
     */
    targetAfterPen: resistsAfterPenetration(make(best.items), target),
    /*
     * Runners-up, finished the same way as the winner: the frontier holds
     * pre-boots builds, so each gets the chosen boots and is re-scored before
     * it is compared against a six-item build.
     */
    alternatives: frontier.slice(1, beam).map((n) => {
      const items = chosenBoots ? [...n.items, chosenBoots.id] : [...n.items];
      let metrics = n.metrics;
      try { metrics = evaluate(items); } catch { /* keep the pre-boots figure */ }
      return {
        items,
        itemNames: items.map((id) => dataset.items[id].name),
        score: scoreOf(metrics),
        metrics,
      };
    }),
    poolSize: pool.length,
    maxGold,
  };
}

/**
 * The target's effective armour and magic resistance against a finished build,
 * after that build's reduction and penetration are applied.
 */
export function resistsAfterPenetration(unit, target) {
  const bonus = unit.stats.snapshotBonus?.() ?? {
    percentArmorPen: unit.stats.totalOf('percentArmorPen'),
    flatArmorPen: unit.stats.totalOf('flatArmorPen'),
    lethality: unit.stats.totalOf('lethality'),
    percentMagicPen: unit.stats.totalOf('percentMagicPen'),
    flatMagicPen: unit.stats.totalOf('flatMagicPen'),
  };
  // `armor` and `magicResist` are methods on Target, not fields: reading them
  // as properties yields the function and then NaN.
  const baseArmor = typeof target.armor === 'function' ? target.armor() : (target.armor ?? 0);
  const baseMR = typeof target.magicResist === 'function'
    ? target.magicResist() : (target.magicResist ?? 0);
  const armor = resolveResist(baseArmor, {
    flatReduction: target.armorFlatReduction ?? 0,
    percentReduction: target.armorPercentReduction ?? 0,
    percentPen: bonus.percentArmorPen ?? 0,
    flatPen: (bonus.flatArmorPen ?? 0) + (bonus.lethality ?? 0) * ENGINE_ASSUMPTIONS.lethalityToFlatPen,
  });
  const magicResist = resolveResist(baseMR, {
    flatReduction: target.mrFlatReduction ?? 0,
    percentReduction: target.mrPercentReduction ?? 0,
    percentPen: bonus.percentMagicPen ?? 0,
    flatPen: bonus.flatMagicPen ?? 0,
  });
  return { armor, magicResist, baseArmor, baseMagicResist: baseMR };
}

/*
 * Boots, including one Riot does not tag as such. Gunmetal Greaves carries
 * `NonbootsMovement` while costing 1100 gold and granting the same 45 flat move
 * speed as every other pair, so the tag alone let it be bought alongside real
 * boots -- the "one pair" rule was leaky for exactly one item. Every item in
 * the canonical list granting 40 or more flat move speed is a pair of boots, so
 * that is the test.
 */
/**
 * Whether a build may add this item without breaking an exclusivity group.
 *
 * Riot caps each item group with `mMaxGroupOwnable`; the armour-penetration
 * family -- Terminus, Lord Dominik's Regards, Mortal Reminder, Black Cleaver,
 * Last Whisper, Serylda's Grudge -- shares one capped at a single item, which
 * their tooltips call Fatality. The search knew nothing about it and was
 * recommending pairs of them, so those builds could not be bought at all.
 */
export function groupsAllow(dataset, items, candidate) {
  for (const { group, max } of candidate.itemGroups ?? []) {
    let held = 0;
    for (const id of items) {
      if ((dataset.items[id]?.itemGroups ?? []).some((g) => g.group === group)) held += 1;
    }
    if (held >= max) return false;
  }
  return true;
}

/** Safety stop for the swap pass; it converges in two or three rounds. */
const MAX_REFINE_ROUNDS = 12;

/** Narrowed pools the open search seeds from. Each is a subset of the open pool. */
const SEED_STYLES = ['ad', 'ap', 'crit'];

/* ────────────────────────────────────────────────────────────────── runes */

/**
 * Choose runes from the modelled pool, respecting tree structure.
 *
 * Only runes with a behaviour spec are considered: an unmodelled rune would
 * score as zero improvement and be rejected for the wrong reason, which would
 * quietly bias every recommendation. The result says how many were eligible so
 * the omission is visible rather than implied.
 */
export function optimizeRunes(p) {
  // Delegates to the rune page builder, which enforces Riot's tree structure.
  return optimizeRunePage(p);
}

/**
 * Full recommendation: runes and a build path against a specific threat.
 * Runs the rune pass first (runes are free and always present) and then the
 * build path on top of them.
 */
export function recommend(p) {
  /*
   * Runes and items depend on each other, so the two passes run until they stop
   * changing rather than in a fixed order.
   *
   * The old sequence was runes, then items, then boots, then runes again --
   * which meant the boots were chosen under one rune page and kept after the
   * page changed. Nothing ever checked whether a different boot suited the
   * final page, and on a build against the attack speed cap that is the whole
   * decision: either the keystone supplies the attack speed and the boots spend
   * on penetration, or the boots supply it and the keystone spends on damage.
   * Both reach the cap, and they finish within a fraction of a percent of each
   * other, so which one is found should not depend on which pass ran first.
   *
   * Re-running the build pass re-runs its boots pass with it, so every boot is
   * always chosen under the page it will actually be played with. It settles in
   * one or two rounds; the cap is there so a tie can never cycle.
   */
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const objective = OBJECTIVES[p.objective ?? 'damage'] ?? OBJECTIVES.damage;
  const scoreBuild = (b) => objective.score(b.best, b.baseline);

  let runes = optimizeRunes(p);
  let build = optimizeBuild({ ...p, runes: runes.runes });

  /*
   * Keep the best pair seen, not the last one.
   *
   * Each pass improves its own half against the other half held still, which
   * does not guarantee the pair improves: re-picking the page for one build and
   * then the build for that page can land lower than where it started. On
   * Yunara it did, by 21 realised DPS. Rounds are proposals; this is the
   * scoreboard.
   */
  let best = { runes, build };
  for (let round = 0; round < 3; round++) {
    const nextRunes = optimizeRunes({ ...p, items: build.items });
    if (same(nextRunes.runes, runes.runes)) break;
    runes = nextRunes;

    const nextBuild = optimizeBuild({ ...p, runes: runes.runes });
    const settled = same(nextBuild.items, build.items);
    build = nextBuild;
    if (scoreBuild(build) > scoreBuild(best.build)) best = { runes, build };
    if (settled) break;
  }

  return best;
}

