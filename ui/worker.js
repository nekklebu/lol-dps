/**
 * The simulator, off the main thread.
 *
 * This imports the project's own engine unchanged -- the same modules the CLI
 * runs -- so every number the page shows is produced by the simulator rather
 * than precomputed or approximated. A full build search takes seconds, which is
 * exactly why it belongs in a worker: the controls stay live while it runs.
 */
import { Registry } from './src/content/registry.js';
import { Unit } from './src/engine/unit.js';
import { Target } from './src/engine/target.js';
import { evaluateBuild } from './src/analysis/metrics.js';
import { optimizeBuild, recommend, resistsAfterPenetration }
  from './src/analysis/optimize.js';
import { optimizeRunePage, buildRuneIndex } from './src/analysis/runes.js';
import { canonicalItems } from './src/data/items-view.js';

let dataset = null;
let registry = null;
let engine = null;

async function boot() {
  dataset = await (await fetch('./dataset.json')).json();
  registry = new Registry(dataset);
  engine = {
    dataset,
    registry,
    patch: dataset.patch,
    build: (o) => new Unit({ dataset, registry, ...o }),
    target: (o) => new Target({ constants: dataset.constants, ...o }),
  };
}

const targetOf = (t) => engine.target({
  health: t.health, armor: t.armor, magicResist: t.magicResist, immortal: true,
});

const unitOf = (s, ctx) => engine.build({
  champion: s.champion,
  level: ctx.level,
  items: s.items.filter(Boolean),
  runes: s.runes.filter(Boolean),
  config: { duration: ctx.duration },
});

/** Everything the controls need to render: champions, items, the rune trees. */
function meta() {
  const champions = Object.values(dataset.champions)
    .map((c) => ({ alias: c.alias, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const items = canonicalItems(dataset)
    .map((i) => ({
      id: i.id,
      name: i.name,
      gold: i.gold?.total ?? 0,
      boots: (i.tags ?? []).includes('Boots') || (i.stats?.moveSpeedFlat ?? 0) >= 40,
    }))
    .filter((i) => i.gold >= 800)
    .sort((a, b) => a.name.localeCompare(b.name));

  const index = buildRuneIndex(dataset);
  const trees = [];
  for (const [id, tree] of index.byTree) {
    const rows = {};
    for (const [row, ids] of tree.rows) {
      rows[row] = ids.map((rid) => ({
        id: rid,
        name: dataset.runes.perks[rid].name,
        modelled: registry.runes.has(rid),
      }));
    }
    trees.push({ id, name: tree.name, rows });
  }
  return { patch: dataset.patch, champions, items, trees };
}

/** One scenario's full metric set, plus the rows behind the potential figure. */
function evaluate(s, ctx) {
  const target = targetOf(ctx.target);
  const unit = unitOf(s, ctx);
  const m = evaluateBuild(unit, target, { duration: ctx.duration, registry });
  return {
    /*
     * What the target has left once this build's penetration is applied. A zero
     * here is the whole reason a slot can look arbitrary: with nothing left to
     * strip, another point of penetration is worth exactly nothing, and the
     * search picks among items that all score the same.
     */
    resists: resistsAfterPenetration(unit, target),
    potential: m.potentialDps,
    realised: m.realisedDps,
    burst: m.burstDamage,
    ehp: m.survivability.effectiveDamageAbsorbed,
    gold: m.gold,
    uptime: m.attackUptime,
    uptimeReason: m.attackUptimeReason,
    profile: m.damageProfile,
    stats: m.stats,
    breakdown: m.potentialBreakdown
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 14)
      .map((r) => ({
        source: r.source, type: r.type, total: r.total,
        targets: r.targets, kind: r.aoeKind,
      })),
  };
}

/**
 * Every keystone measured alone on one build.
 *
 * Alone is the point: a keystone swapped into a page built around a different
 * tree is not a better page, it is an illegal one, so the comparison isolates
 * the keystone instead of the page around it.
 */
function keystones(s, ctx, objective) {
  const target = targetOf(ctx.target);
  const index = buildRuneIndex(dataset);
  const score = (runes) => {
    const unit = engine.build({
      champion: s.champion, level: ctx.level,
      items: s.items.filter(Boolean), runes, config: { duration: ctx.duration },
    });
    const m = evaluateBuild(unit, target, { duration: ctx.duration, registry });
    return { potential: m.potentialDps, realised: m.realisedDps, burst: m.burstDamage };
  };

  const none = score([]);
  const key = objective === 'burst' ? 'burst' : objective === 'dps' ? 'realised' : 'potential';
  const rows = [];
  for (const [id, places] of index.placement) {
    const row0 = places.find((p) => p.row === 0);
    if (!row0) continue;
    let m = null;
    try { m = score([id]); } catch { m = null; }
    if (!m) continue;
    rows.push({
      id,
      name: dataset.runes.perks[id].name,
      tree: index.byTree.get(row0.style).name,
      treeId: row0.style,
      ...m,
      gain: none[key] > 0 ? (m[key] - none[key]) / none[key] : 0,
    });
  }
  rows.sort((a, b) => b[key] - a[key]);
  return { rows, none, key };
}

/**
 * The genuinely different ways to build this champion for one objective.
 *
 * Searching each item style separately and showing five columns is mostly
 * noise: on Kled's burst, four of the five styles converge on the same six
 * items. So identical builds are collapsed into one result carrying every style
 * that produced it, and what comes back is the list of real choices rather than
 * a fixed number of columns.
 *
 * The rune page is optimised once and shared, deliberately -- the question is
 * which items suit the champion, and moving the runes alongside them would
 * confound it.
 */
function styles(scenario, ctx, objective) {
  const target = targetOf(ctx.target);
  const base = optimizeBuild({
    engine, champion: scenario.champion, target, runes: [],
    objective, style: 'auto', slots: 6, beam: 3,
    level: ctx.level, duration: ctx.duration,
  });
  const page = optimizeRunePage({
    engine, champion: scenario.champion, target, items: base.items,
    objective, level: ctx.level, duration: ctx.duration,
  });
  const runes = page?.runes ?? [];

  const byBuild = new Map();
  for (const style of ['auto', 'ad', 'ap', 'crit', 'hybrid']) {
    let res;
    try {
      res = optimizeBuild({
        engine, champion: scenario.champion, target, runes,
        objective, style, slots: 6, beam: 3,
        level: ctx.level, duration: ctx.duration,
      });
    } catch { continue; }
    const key = [...res.items].sort((a, b) => a - b).join(',');
    if (!byBuild.has(key)) {
      byBuild.set(key, { items: res.items, itemNames: res.itemNames, styles: [] });
    }
    byBuild.get(key).styles.push(style);
  }

  const builds = [];
  for (const entry of byBuild.values()) {
    const m = evaluate({ champion: scenario.champion, items: entry.items, runes }, ctx);
    builds.push({ ...entry, metrics: m });
  }
  const key = objective === 'burst' ? 'burst'
    : objective === 'dps' ? 'realised'
      : objective === 'survivability' ? 'ehp' : 'potential';
  builds.sort((a, b) => b.metrics[key] - a.metrics[key]);
  return { runes, runeNames: page?.runeNames ?? [], builds, rankedBy: key };
}

/** Every keystone's best page for this build, strongest first. */
function runePages(scenario, ctx, objective, top = 5) {
  const page = optimizeRunePage({
    engine, champion: scenario.champion, target: targetOf(ctx.target),
    items: scenario.items.filter(Boolean), objective,
    level: ctx.level, duration: ctx.duration,
  });
  if (!page) return { pages: [] };
  return {
    pages: page.ranked.slice(0, top).map((r) => ({
      keystone: r.keystone,
      primaryTree: r.primaryTree,
      secondaryTree: r.secondaryTree,
      names: r.names,
      runes: r.runes,
      behind: r.behind,
    })),
  };
}

self.onmessage = async (ev) => {
  const { id, cmd, payload } = ev.data;
  try {
    if (!engine) await boot();
    let result;
    if (cmd === 'meta') result = meta();
    else if (cmd === 'evaluate') result = evaluate(payload.scenario, payload.ctx);
    else if (cmd === 'keystones') result = keystones(payload.scenario, payload.ctx, payload.objective);
    else if (cmd === 'styles') result = styles(payload.scenario, payload.ctx, payload.objective);
    else if (cmd === 'runePages') result = runePages(payload.scenario, payload.ctx, payload.objective, payload.top);
    else if (cmd === 'optimizeRunes') {
      const page = optimizeRunePage({
        engine, champion: payload.scenario.champion, target: targetOf(payload.ctx.target),
        items: payload.scenario.items.filter(Boolean), objective: payload.objective,
        level: payload.ctx.level, duration: payload.ctx.duration,
      });
      result = { runes: page.runes, layout: page.layout };
    } else if (cmd === 'optimizeBuild') {
      const res = optimizeBuild({
        engine, champion: payload.scenario.champion, target: targetOf(payload.ctx.target),
        runes: payload.scenario.runes.filter(Boolean),
        objective: payload.objective, style: payload.style ?? 'auto',
        locked: payload.locked ?? [], slots: 6, beam: 4,
        level: payload.ctx.level, duration: payload.ctx.duration,
      });
      result = { items: res.items, path: res.path.map((p) => ({ item: p.item, gold: p.gold })) };
    } else if (cmd === 'recommend') {
      const res = recommend({
        engine, champion: payload.scenario.champion, target: targetOf(payload.ctx.target),
        objective: payload.objective, style: payload.style ?? 'auto',
        locked: payload.locked ?? [], slots: 6, beam: 4,
        level: payload.ctx.level, duration: payload.ctx.duration,
      });
      result = { items: res.build.items, runes: res.runes.runes };
    } else throw new Error(`unknown command "${cmd}"`);

    self.postMessage({ id, ok: true, result });
  } catch (e) {
    self.postMessage({ id, ok: false, error: e?.message ?? String(e) });
  }
};
