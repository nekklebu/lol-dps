/**
 * The simulator, off the main thread.
 *
 * This imports the project's own engine unchanged, so every number the page
 * shows is produced by the simulator. Scoring a build takes milliseconds; a
 * build search takes a minute, which is why it runs here and not on the page.
 */
import { Registry } from './src/content/registry.js';
import { Unit } from './src/engine/unit.js';
import { Target } from './src/engine/target.js';
import { ENGINE_ASSUMPTIONS } from './src/engine/constants.js';
import { evaluateBuild } from './src/analysis/metrics.js';
import { optimizeBuild, resistsAfterPenetration, isBoots } from './src/analysis/optimize.js';
import { optimizeRunePage, buildRuneIndex } from './src/analysis/runes.js';
import { canonicalItems } from './src/data/items-view.js';
import { COMPOSITIONS, FIGHT_LENGTHS } from './src/analysis/composition.js';
import { describeBuild } from './src/analysis/archetype.js';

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

/**
 * The scenario every row is scored under: a fight length, an enemy team, a
 * level. Single-target figures are taken against the team's priority enemy.
 */
function scenarioOf(ctx) {
  const comp = COMPOSITIONS[ctx.composition] ?? COMPOSITIONS.dummy;
  const enemy = comp.enemies[comp.priority ?? 0];
  return {
    level: ctx.level ?? 18,
    duration: ctx.duration ?? 10,
    comp,
    /*
     * A kill chain: the carry really loses health, dies, and the next health
     * bar steps in, so every effect that reads the target's health sees the
     * health it would really see.
     */
    target: engine.target({
      health: enemy.health, bonusHealth: enemy.bonusHealth ?? 0,
      armor: enemy.armor, magicResist: enemy.magicResist, respawn: true,
    }),
  };
}

const unitOf = (row, sc) => engine.build({
  champion: row.champion,
  level: sc.level,
  maxOrder: row.maxOrder || null,
  items: row.items.filter(Boolean),
  runes: (row.runes ?? []).filter(Boolean),
  config: { duration: sc.duration },
});

const runeNames = (ids) => ids.map((id) => dataset.runes.perks[id]?.name ?? String(id));
const itemNames = (ids) => ids.map((id) => dataset.items[id]?.name ?? String(id));

/** Stat keys the item picker filters and labels by. */
const STAT_TAGS = {
  attackDamage: 'ad', abilityPower: 'ap', attackSpeedPct: 'as', critChance: 'crit',
  health: 'hp', armor: 'armor', magicResist: 'mr', abilityHaste: 'haste',
  lethality: 'lethality', percentArmorPen: 'pen', flatMagicPen: 'pen', percentMagicPen: 'pen',
  lifeSteal: 'vamp', omnivamp: 'vamp', mana: 'mana',
  moveSpeedFlat: 'ms', moveSpeedPct: 'ms',
};

/** An item's passive text, without the stat lines the picker shows separately. */
const passiveLines = (item) => String(item.description ?? '')
  .split('\n').map((l) => l.replace(/\s+/g, ' ').trim())
  .filter((l) => l && !/^[+\-]?\d/.test(l));

/** Everything the controls need: champions, items, rune trees, scenarios. */
function meta() {
  const champions = Object.values(dataset.champions)
    .map((c) => ({
      alias: c.alias, name: c.name, key: c.key, title: c.title ?? '', roles: c.roles ?? [],
      ranged: (c.stats?.attackRange ?? 0) > 300,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const items = canonicalItems(dataset)
    .map((i) => ({
      id: i.id,
      name: i.name,
      gold: i.gold?.total ?? 0,
      boots: isBoots(i),
      stats: i.stats ?? {},
      tags: [...new Set(Object.keys(i.stats ?? {}).map((k) => STAT_TAGS[k]).filter(Boolean))],
      passive: passiveLines(i),
      purchaseIdentities: i.purchaseIdentities ?? [],
      modelled: registry.itemHasBehaviour(i.id),
    }))
    .filter((i) => i.gold >= 800)
    .sort((a, b) => a.name.localeCompare(b.name));

  const trees = [];
  for (const [id, tree] of buildRuneIndex(dataset).byTree) {
    trees.push({
      id,
      name: tree.name,
      keystones: (tree.rows.get(0) ?? []).map((rid) => ({ id: rid, name: dataset.runes.perks[rid].name })),
    });
  }

  const compositions = Object.entries(COMPOSITIONS)
    .map(([key, c]) => ({ key, label: c.label, enemies: c.enemies.map((e) => e.name) }));
  const lengths = Object.entries(FIGHT_LENGTHS)
    .map(([key, l]) => ({ key, label: l.label, seconds: l.seconds }));
  const runeNames = Object.fromEntries(
    Object.values(dataset.runes.perks).map((r) => [r.id, r.name]));
  return { patch: dataset.patch, champions, items, trees, compositions, lengths, runeNames };
}

/** One row's figures under one scenario. */
function evaluate(row, sc) {
  const unit = unitOf(row, sc);
  const m = evaluateBuild(unit, sc.target, {
    duration: sc.duration, registry, composition: sc.comp, fightLength: sc.duration,
  });
  const tf = m.teamfight;

  /*
   * A slot decided by nothing looks arbitrary until it is said plainly: a
   * resistance already stripped to zero, or attack speed already on its cap.
   */
  const resists = resistsAfterPenetration(unit, sc.target);
  const profile = m.damageProfile;
  const cap = Math.max(ENGINE_ASSUMPTIONS.attackSpeedCap, unit.stats.attackSpeedCapOverride);
  const notes = [];
  if (resists.magicResist <= 0.01 && profile.magic > 0.02) notes.push('magic resistance is already at zero, so magic penetration adds nothing');
  if (resists.armor <= 0.01 && profile.physical > 0.02) notes.push('armour is already at zero, so armour penetration adds nothing');
  if (unit.stats.totalAttackSpeed() >= cap - 1e-3) notes.push(`attack speed is at its ${cap} cap, so more of it adds nothing`);

  const s = unit.stats.snapshot();
  return {
    team: tf?.team ?? null,
    carry: tf?.priority ?? null,
    burst: m.burstDamage,
    ttk: m.timeToKill,
    simulated: m.realisedDps * sc.duration,
    ehp: m.survivability.effectiveDamageAbsorbed,
    gold: m.gold,
    duration: sc.duration,
    madeOf: describeBuild(row.items.filter(Boolean), engine).label,
    enemies: tf?.enemies ?? [],
    contribution: (tf?.contribution ?? []).filter((r) => r.team > 0).slice(0, 14),
    profile: { physical: profile.physical, magic: profile.magic, true: profile.true },
    uptime: m.attackUptime,
    ranks: unit.ranks,
    statLine: {
      ad: s.attackDamage, ap: s.abilityPower, as: s.attackSpeed, crit: s.critChance,
      hp: s.maxHealth, armor: s.armor, mr: s.magicResist, haste: s.abilityHaste,
    },
    notes,
  };
}

/** Score every row on the bench under one scenario. */
function bench(rows, ctx) {
  const sc = scenarioOf(ctx);
  return {
    rows: rows.map((r) => {
      try { return { id: r.id, ok: true, metrics: evaluate(r, sc) }; } catch (e) {
        return { id: r.id, ok: false, error: e.message };
      }
    }),
  };
}

/**
 * The builds worth putting on the bench for a champion.
 *
 * Two open searches run, one on the fight in front of the user and one on
 * burst. Each seeds itself from the attack damage, ability power and critical
 * strike pools, so up to eight candidates come back for the price of two
 * searches. Whatever is distinct among them is a version of this champion, and
 * each gets the rune page that suits it so the comparison is fair.
 */
function versions(champion, ctx, objective) {
  const sc = scenarioOf(ctx);
  const common = { engine, champion, target: sc.target, slots: 6, beam: 3, level: sc.level, duration: sc.duration };
  const page = (items, obj) => optimizeRunePage({ ...common, items, objective: obj });

  const seen = new Map();
  /*
   * Three searches: the fight on screen, damage on the carry alone, and burst.
   * The first credits area damage and cleave on the enemies beside the target,
   * which can crowd out the build that kills the carry fastest.
   */
  for (const obj of objective === 'burst' ? ['burst', 'carry', 'damage'] : [objective, 'carry', 'burst']) {
    const runes = page([], obj)?.runes ?? [];
    let res;
    try { res = optimizeBuild({ ...common, objective: obj, runes }); } catch { continue; }

    for (const c of [{ items: res.items }, ...(res.seedBuilds ?? [])]) {
      const items = (c.items ?? []).filter(Boolean);
      const key = [...items].sort((a, b) => a - b).join(',');
      if (items.length < 2 || seen.has(key)) continue;
      const own = page(items, obj)?.runes ?? runes;
      seen.set(key, { items, itemNames: itemNames(items), runes: own, runeNames: runeNames(own) });
    }
  }
  return { versions: [...seen.values()] };
}

/**
 * What a build loses without each item, and what the search puts there instead.
 * Each item is banned in turn and the search re-run on the same slots.
 */
function flexibility(row, ctx, objective) {
  const sc = scenarioOf(ctx);
  const items = row.items.filter(Boolean);
  const common = {
    engine, champion: row.champion, target: sc.target, objective, beam: 3,
    runes: (row.runes ?? []).filter(Boolean),
    slots: items.length,
    requireBoots: items.some((id) => isBoots(dataset.items[id])),
    level: sc.level, maxOrder: row.maxOrder || null, duration: sc.duration,
  };
  const base = optimizeBuild({ ...common, locked: items });

  const rows = [];
  for (const id of items) {
    let res;
    try { res = optimizeBuild({ ...common, banned: [id] }); } catch { continue; }
    rows.push({
      id,
      name: dataset.items[id]?.name ?? String(id),
      cost: base.score > 0 ? (res.score / base.score) - 1 : 0,
      replacedBy: itemNames(res.items.filter((x) => !items.includes(x))),
      items: res.items,
      itemNames: itemNames(res.items),
    });
  }
  rows.sort((a, b) => a.cost - b.cost);
  return { rows };
}

/** The best legal page built around one keystone, for one build. */
function runePage(row, ctx, keystone, objective) {
  const sc = scenarioOf(ctx);
  const page = optimizeRunePage({
    engine, champion: row.champion, target: sc.target, items: row.items.filter(Boolean),
    objective, lockKeystone: keystone, level: sc.level, maxOrder: row.maxOrder || null, duration: sc.duration,
  });
  const runes = page?.runes ?? [];
  return { runes, runeNames: runeNames(runes) };
}

/** Every keystone's best page for one build, strongest first. */
function runePages(row, ctx, objective, top = 8) {
  const sc = scenarioOf(ctx);
  const page = optimizeRunePage({
    engine, champion: row.champion, target: sc.target, items: row.items.filter(Boolean),
    objective, level: sc.level, maxOrder: row.maxOrder || null, duration: sc.duration,
  });
  return {
    pages: (page?.ranked ?? []).slice(0, top).map((r) => ({
      keystone: r.keystone, primaryTree: r.primaryTree, secondaryTree: r.secondaryTree,
      names: r.names, runes: r.runes, behind: r.behind,
    })),
  };
}

const COMMANDS = {
  meta: () => meta(),
  bench: (p) => bench(p.rows, p.ctx),
  versions: (p) => versions(p.champion, p.ctx, p.objective),
  flexibility: (p) => flexibility(p.row, p.ctx, p.objective),
  runePage: (p) => runePage(p.row, p.ctx, p.keystone, p.objective),
  runePages: (p) => runePages(p.row, p.ctx, p.objective, p.top),
};

self.onmessage = async (ev) => {
  const { id, cmd, payload } = ev.data;
  try {
    if (!engine) await boot();
    const run = COMMANDS[cmd];
    if (!run) throw new Error(`unknown command "${cmd}"`);
    self.postMessage({ id, ok: true, result: run(payload ?? {}) });
  } catch (e) {
    self.postMessage({ id, ok: false, error: e?.message ?? String(e) });
  }
};
