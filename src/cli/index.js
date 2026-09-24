#!/usr/bin/env node
import { createEngine, loadDataset } from '../index.js';
import { buildDataset } from '../data/build-dataset.js';
import { verify } from '../../tools/verify.js';
import { isMain } from '../data/is-main.js';
import { ENGINE_ASSUMPTIONS, normalizeMaxOrder } from '../engine/constants.js';
import { printAudit } from './audit.js';
import { inactiveConditions, exclusiveConflicts } from './conditions.js';
import { resolveCanonicalItem } from '../data/items-view.js';
import { evaluateBuild, potentialDamage, expectedTargets } from '../analysis/metrics.js';
import { analyseThreat, threatTarget, championDamageProfile } from '../analysis/threat.js';
import { optimizeBuild, optimizeRunes, recommend, OBJECTIVES, candidateItems } from '../analysis/optimize.js';

/* --------------------------------------------------------------- arg parse */

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [key, inline] = a.slice(2).split('=');
      const next = argv[i + 1];
      if (inline !== undefined) out.flags[key] = inline;
      else if (next && !next.startsWith('--')) { out.flags[key] = next; i++; }
      else out.flags[key] = true;
    } else out._.push(a);
  }
  return out;
}

const list = (v) => (v === undefined || v === true ? [] : String(v).split(',').map((s) => s.trim()).filter(Boolean));
const num = (v, d) => (v === undefined || v === true ? d : Number(v));
/** `--max wqe`: the basic-ability max order ranks are derived from, or null for an even spread. */
const maxOrderFlag = (args) => (args.flags.max === undefined || args.flags.max === true
  ? null : normalizeMaxOrder(args.flags.max));

/* ------------------------------------------------------------- formatting */

const pad = (s, n) => String(s).padEnd(n);
const rpad = (s, n) => String(s).padStart(n);
const fmt = (n, d = 1) => Number(n).toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Resolve an item by id or name against the canonical Summoner's Rift list. */
const resolveItem = (dataset, token) => resolveCanonicalItem(dataset, token);

function resolveChampion(dataset, token) {
  const needle = token.toLowerCase().replace(/[^a-z]/g, '');
  if (dataset.champions[needle]) return needle;
  const found = Object.values(dataset.champions).find(
    (c) => c.name.toLowerCase().replace(/[^a-z]/g, '') === needle);
  if (found) return found.alias;
  const partial = Object.values(dataset.champions).filter(
    (c) => c.name.toLowerCase().includes(token.toLowerCase()));
  if (partial.length === 1) return partial[0].alias;
  throw new Error(`No champion matching "${token}"`);
}

function resolveRune(dataset, token) {
  if (/^\d+$/.test(token)) return Number(token);
  const needle = token.toLowerCase();
  const found = Object.values(dataset.runes.perks).find(
    (r) => r.name.toLowerCase() === needle || r.name.toLowerCase().includes(needle));
  if (!found) throw new Error(`No rune matching "${token}"`);
  return found.id;
}

/* ---------------------------------------------------------------- commands */

async function cmdData(args) {
  const d = await buildDataset(args._[1]);
  console.log(`Built dataset for patch ${d.patch}`);
  console.log(`  champions ${Object.keys(d.champions).length}` +
    ` | items ${Object.keys(d.items).length}` +
    ` | runes ${Object.keys(d.runes.perks).length}`);
  console.log(`  -> ${d.file}`);
}

function buildUnitFromFlags(engine, args) {
  const { dataset } = engine;
  const alias = resolveChampion(dataset, args._[1]);
  const items = list(args.flags.items).map((t) => resolveItem(dataset, t));
  const runes = list(args.flags.runes).map((t) => resolveRune(dataset, t));
  const level = num(args.flags.level, 18);
  /*
   * Left null so the engine derives ranks from the level. Passing 5/5/5/3
   * unconditionally, as this did, gave a level 1 champion rank 5 abilities.
   */
  let ranks = null;
  if (args.flags.ranks) {
    const [q, w, e, r] = String(args.flags.ranks).split('/').map(Number);
    ranks = { q, w, e, r };
  }
  const config = { duration: num(args.flags.duration, 10) };
  if (args.flags['attack-uptime'] !== undefined) {
    config.attackUptime = num(args.flags['attack-uptime'], 1);
  }
  Object.assign(config, parseConfigFlag(args.flags.config));
  return engine.build({ champion: alias, level, ranks, maxOrder: maxOrderFlag(args), items, runes, config });
}

/**
 * Resolve `--vs`, which accepts one champion (a lane matchup) or several (a
 * whole enemy team). With several, the target carries the team's average
 * defenses and the threat analysis drives defensive recommendations.
 */
/**
 * The bare practice dummy, and the enemy a recommendation is made against.
 *
 * They are not the same target and should not be. `sim` and `metrics` answer
 * "what does this do", which is measured against the training dummy the
 * ground-truth numbers were taken from. `optimize` and `recommend` answer
 * "what should I buy", and that question is meaningless against 50 magic
 * resist: a single Void Staff strips it to zero, after which every magic
 * penetration item in the shop scores identically and the slot is decided by a
 * tiebreak. It is why Spellslinger's Shoes lost to Void Staff here while real
 * builds run the boots as their only penetration item -- at 100 magic resist
 * the simulator agrees with the players, 3,960 burst against 3,499.
 *
 * The itemised figures are the roster's own: a level 18 champion averages 107
 * armour and 58 magic resist with nothing bought, and the median resistance
 * item in this patch carries 75 armour or 55 magic resist. One item each,
 * rounded. Nothing here is invented -- `lol-dps threat` will print the real
 * numbers for a real team, and `--vs` beats any default.
 */
const DUMMY_TARGET = { health: 2400, armor: 100, magicResist: 50 };
const ITEMISED_TARGET = { health: 2400, armor: 180, magicResist: 110 };

function buildTargetFromFlags(engine, args, defaults = DUMMY_TARGET) {
  const vs = list(args.flags.vs);
  const level = num(args.flags['target-level'], 18);

  if (vs.length === 1) {
    const alias = resolveChampion(engine.dataset, vs[0]);
    return engine.target({
      champion: engine.dataset.champions[alias],
      level,
      items: list(args.flags['vs-items'])
        .map((t) => engine.dataset.items[resolveItem(engine.dataset, t.trim())]),
      ...targetMode(args),
    });
  }
  if (vs.length > 1) {
    const aliases = vs.map((v) => resolveChampion(engine.dataset, v));
    const enemyItems = list(args.flags['vs-items'])
      .map((t) => resolveItem(engine.dataset, t.trim()));
    const threat = analyseThreat(engine.dataset, engine.registry, aliases,
      { level, items: enemyItems });
    const target = threatTarget(engine.dataset, threat, targetMode(args));
    target.threat = threat;
    return target;
  }
  return engine.target({
    health: num(args.flags.hp, defaults.health),
    armor: num(args.flags.armor, defaults.armor),
    magicResist: num(args.flags.mr, defaults.magicResist),
    /*
     * Bonus health matters: Giant Slayer, Titanic Hydra and Eclipse all scale
     * on it. A synthetic dummy has none unless told otherwise, which silently
     * zeroes those effects, so it is exposed rather than assumed.
     */
    bonusHealth: num(args.flags['bonus-hp'], 0),
    ...targetMode(args),
  });
}

/**
 * How the target's health behaves. By default a kill chain: health drains,
 * each kill is followed by a fresh health bar, and every health-dependent
 * effect sees the health the target really has. `--kill` stops at the first
 * kill; `--dummy` is the practice-tool dummy that never loses health.
 */
function targetMode(args) {
  if (args.flags.dummy) return { immortal: true };
  if (args.flags.kill) return {};
  return { respawn: true };
}

async function cmdSim(args) {
  const engine = await createEngine(args.flags.patch);
  const unit = buildUnitFromFlags(engine, args);
  const target = buildTargetFromFlags(engine, args);
  const rotation = list(args.flags.rotation).length
    ? list(args.flags.rotation)
    : ['q', 'w', 'e', 'r'];

  const res = engine.simulate({
    unit, target,
    duration: num(args.flags.duration, 10),
    rotation,
    useAutoAttacks: args.flags['no-auto'] !== true,
    mode: args.flags.random ? 'random' : 'expected',
  });

  if (args.flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const s = res.stats;
  console.log(`\n${res.champion}  level ${s.level}  |  patch ${res.patch}`);
  console.log(`build: ${unit.items.map((i) => i.name).join(', ') || '(none)'}`);
  if (unit.runes.length) console.log(`runes: ${unit.runes.map((r) => r.name).join(', ')}`);
  console.log(`ranks: ${['q', 'w', 'e', 'r'].map((k) => `${k.toUpperCase()}${unit.ranks[k] ?? 0}`).join(' ')}` +
    (unit.maxOrder ? `  (max ${unit.maxOrder.join('')})` : ''));
  console.log(`\nstats: ${fmt(s.attackDamage, 0)} AD | ${fmt(s.abilityPower, 0)} AP | ` +
    `${s.attackSpeed.toFixed(3)} AS | ${(s.critChance * 100).toFixed(0)}% crit @ ` +
    `${(s.critDamage * 100).toFixed(0)}% | ${fmt(s.abilityHaste, 0)} haste`);
  const t = res.target;
  console.log(`target: ${t.name}  ${fmt(t.maxHealth, 0)} HP | ${fmt(t.armor, 0)} armor | ` +
    `${fmt(t.magicResist, 0)} MR` + (t.armorPercentReduction
      ? `  (shredded ${(t.armorPercentReduction * 100).toFixed(0)}%)` : ''));

  console.log(`attack uptime: ${(res.attackUptime * 100).toFixed(0)}%  `
    + `(${res.attackUptimeReason})`);

  console.log(`\nDPS ${fmt(res.dps)}   total ${fmt(res.totalDamage, 0)} over ` +
    `${res.duration.toFixed(1)}s   ${res.attacks} attacks` +
    (res.timeToKill ? `   killed in ${res.timeToKill.toFixed(2)}s` : ''));

  console.log(`\n${pad('source', 28)}${rpad('damage', 10)}${rpad('share', 8)}${rpad('hits', 6)}  type`);
  console.log('-'.repeat(60));
  for (const b of res.breakdown) {
    console.log(pad(b.source, 28) + rpad(fmt(b.damage, 0), 10) +
      rpad((b.share * 100).toFixed(1) + '%', 8) + rpad(b.hits, 6) + '  ' + (b.type ?? ''));
  }

  const inactive = inactiveConditions(unit, target, unit.config ?? {});
  if (inactive.length) {
    console.log('\nnot active in this simulation (potential damage assumes them met):');
    for (const n of inactive) console.log(`  - ${n}`);
  }
  const conflicts = exclusiveConflicts(unit);
  if (conflicts.length) {
    console.log('\nmutually exclusive, so potential damage overstates this build:');
    for (const c of conflicts) console.log(`  - ${c}`);
  }
  if (res.gaps?.length) {
    console.log('\ndata gaps:');
    for (const g of res.gaps) console.log(`  - ${g}`);
  }

  const warn = engine.registry.warnings;
  if (warn.length) {
    console.log(`\n${warn.length} spec drift warning(s) -- run "lol-dps verify"`);
  }
  console.log();
}

async function cmdCompare(args) {
  const engine = await createEngine(args.flags.patch);
  const { dataset } = engine;
  const alias = resolveChampion(dataset, args._[1]);
  const builds = String(args.flags.builds ?? '').split('|').map((b) => b.trim()).filter(Boolean);
  if (builds.length < 2) {
    throw new Error('compare needs at least two builds: --builds "IE,Botrk | IE,LDR"');
  }
  const target = buildTargetFromFlags(engine, args);
  const rotation = list(args.flags.rotation).length ? list(args.flags.rotation) : ['q', 'w', 'e', 'r'];
  const runes = list(args.flags.runes).map((t) => resolveRune(dataset, t));
  const level = num(args.flags.level, 18);

  const rows = builds.map((spec) => {
    const items = spec.split(',').map((t) => resolveItem(dataset, t.trim()));
    const unit = engine.build({ champion: alias, level, maxOrder: maxOrderFlag(args), items, runes });
    const res = engine.simulate({
      unit, target, duration: num(args.flags.duration, 10), rotation,
      useAutoAttacks: args.flags['no-auto'] !== true,
    });
    /*
     * The full metric set, not just simulated DPS. Comparing two builds on
     * DPS alone hides the two things that usually decide between them: what
     * each could reach at its ceiling, and what each survives.
     */
    const metrics = evaluateBuild(unit, target, {
      duration: num(args.flags.duration, 10), rotation, registry: engine.registry,
      ...(target.threat ? {
        physicalShare: target.threat.incoming.physical,
        magicShare: target.threat.incoming.magic,
      } : {}),
    });
    return {
      label: unit.items.map((i) => i.name).join(', '),
      dps: res.dps,
      total: res.totalDamage,
      gold: unit.items.reduce((a, i) => a + i.gold.total, 0),
      metrics,
      res,
    };
  });

  rows.sort((a, b) => b.metrics.realisedDps - a.metrics.realisedDps);
  const best = rows[0].dps;
  console.log(`\n${dataset.champions[alias].name}  level ${level}  |  patch ${dataset.patch}`);
  console.log(`vs ${rows[0].res.target.name}: ${fmt(rows[0].res.target.maxHealth, 0)} HP, ` +
    `${fmt(rows[0].res.target.armor, 0)} armor, ${fmt(rows[0].res.target.magicResist, 0)} MR\n`);
  console.log(pad('build', 54) + rpad('potential', 11) + rpad('realised', 10)
    + rpad('burst', 9) + rpad('eHP', 9) + rpad('gold', 8) + rpad('vs best', 9));
  console.log('-'.repeat(110));
  for (const r of rows) {
    const m = r.metrics;
    console.log(pad(r.label.slice(0, 52), 54)
      + rpad(fmt(m.potentialDps, 0), 11)
      + rpad(fmt(m.realisedDps, 0), 10)
      + rpad(fmt(m.burstDamage, 0), 9)
      + rpad(fmt(m.survivability.effectiveDamageAbsorbed, 0), 9)
      + rpad(fmt(r.gold, 0), 8)
      + rpad(((r.dps / best - 1) * 100).toFixed(1) + '%', 9));
  }
  console.log(`\n  sorted by realised DPS; `
    + `"vs best" compares that column.`);
  console.log();
}

async function cmdAbility(args) {
  const engine = await createEngine(args.flags.patch);
  const alias = resolveChampion(engine.dataset, args._[1]);
  const champ = engine.dataset.champions[alias];
  const level = num(args.flags.level, 18);
  const unit = engine.build({ champion: alias, level, maxOrder: maxOrderFlag(args) });

  console.log(`\n${champ.name}  level ${level}  |  patch ${engine.dataset.patch}`);
  console.log(`base: ${fmt(unit.stats.totalOf('attackDamage'), 1)} AD | ` +
    `${unit.stats.totalAttackSpeed().toFixed(3)} AS (ratio ${champ.stats.attackSpeedRatio}) | ` +
    `${fmt(unit.stats.totalOf('armor'), 0)} armor | ${fmt(unit.stats.totalOf('magicResist'), 0)} MR\n`);

  const slots = args._[2] ? [args._[2].toLowerCase()] : ['p', 'q', 'w', 'e', 'r'];
  for (const slot of slots) {
    const spell = unit.spell(slot);
    if (!spell) continue;
    const spec = engine.registry.abilitySpec(alias, slot);
    console.log(`${slot.toUpperCase()}  ${spell.name ?? ''}  ` +
      `[${spec?.confidence ?? 'none'}]`);
    if (spell.aoe && slot !== 'p') {
      const targets = expectedTargets(spell.aoe, {
        maxTargets: num(args.flags['max-targets'], 5),
        anchorRadius: num(args.flags['aoe-anchor'], 250),
        anchorTargets: num(args.flags['aoe-targets'], 2.5),
      });
      console.log(`    area: ${spell.aoe.kind}, ~${targets.toFixed(2)} targets ` +
        `-- ${spell.aoe.reason}`);
    }
    /*
     * Calculations whose name plainly describes damage but which the
     * classifier did not type as damage, so nothing evaluates them. Most are
     * tooltip aggregates or monster caps that would double-count if included,
     * but some are real -- Caitlyn's headshot bonus, Twisted Fate's per-card
     * damage -- and an ability reporting "no damage calculations" while
     * carrying one reads as settled when it is not.
     */
    const unmodelledDamage = (spell.unclassifiedCalcs ?? [])
      .filter((c) => /damage|dmg|burn|strike|blast|bolt/i.test(c));

    if (!spell.damageCalcs.length && !(spec?.hits ?? []).length) {
      console.log('    no damage calculations'
        + (unmodelledDamage.length
          ? ` (${unmodelledDamage.length} damage-named calculation(s) unclassified:`
            + ` ${unmodelledDamage.slice(0, 4).join(', ')})`
          : '') + '\n');
      continue;
    }
    /*
     * A hit may name a data value rather than a calculation -- two dozen
     * abilities keep their percent-health or flat half there. Listing only
     * calculations printed those rows as "undefined".
     */
    const rows = new Map();
    for (const c of spell.damageCalcs) rows.set(c.name, { name: c.name, type: c.type, kind: 'calc' });
    for (const h of spec?.hits ?? []) {
      // `from`: a hit Riot files under another slot's spell (Elise's passive, on her R).
      if (h.dataValue) rows.set(h.dataValue, { name: h.dataValue, type: h.type, kind: 'value', from: h.from });
      else if (h.calc && !rows.has(h.calc)) rows.set(h.calc, { name: h.calc, type: h.type, kind: 'calc', from: h.from });
    }
    for (const row of rows.values()) {
      const type = row.type ?? '?';
      const perRank = [];
      const maxRank = slot === 'p' ? 1 : spell.maxRank;
      for (let r = 1; r <= maxRank; r++) {
        const u = engine.build({ champion: alias, level, ranks: { ...unit.ranks, [slot]: r } });
        const target = engine.target({ health: 2000 });
        const v = row.kind === 'value'
          ? u.abilityDataValueDamage(row.from ?? slot, row.name, { target })
          : u.abilityDamage(row.from ?? slot, row.name, { target });
        perRank.push(v === null || v === undefined ? '-' : fmt(v, 0));
      }
      const label = row.kind === 'value' ? `${row.name} *` : row.name;
      console.log(`    ${pad(label, 26)} ${pad(type, 9)} ${perRank.join(' / ')}`);
    }
    console.log();
  }
}

async function cmdCoverage(args) {
  const engine = await createEngine(args.flags.patch);
  const c = engine.coverage();
  const pct = (n, d) => (d > 0 ? ((100 * n) / d).toFixed(1) : '0.0');

  console.log(`\n=== coverage -- patch ${c.patch} ===\n`);
  console.log('Auto-derived from Riot data (no hand-written content needed):');
  const ds = engine.dataset;
  const champs = Object.values(ds.champions);
  const dmgCalcs = champs.reduce((a, ch) =>
    a + ch.spells.reduce((b, s) => b + s.damageCalcs.length, 0), 0);
  console.log(`  champion base stats        ${champs.length}/${champs.length} (100%)`);
  console.log(`  ability damage formulas    ${dmgCalcs} calculations, values + damage type`);
  console.log(`  item stats                 ${Object.keys(ds.items).length} items`);
  console.log(`  rune values                parsed from live descriptions\n`);

  console.log('Hand-written behaviour (semantics Riot does not publish):');
  console.log(`  champions with ability specs  ${c.champions.modeled}/${c.champions.total}` +
    ` (${pct(c.champions.modeled, c.champions.total)}%)`);
  if (c.champions.noDamagePassive?.length) {
    console.log(`    plus ${c.champions.noDamagePassive.length} whose passive deals no damage,`
      + ` where a spec would be empty: ${c.champions.noDamagePassive.join(', ')}`);
  }
  console.log(`  items with real behaviour     ${c.items.withBehaviour}/${c.items.withPassive}` +
    ` (${pct(c.items.withBehaviour, c.items.withPassive)}%)`);
  console.log(`  items registered as stubs     ${c.items.stubs.length}` +
    ` -- documented as not modelled, contributing nothing`);
  if (c.items.stubsWithCalcs.length) {
    console.log(`    of which ${c.items.stubsWithCalcs.length} ship formula calculations,` +
      ` so the note claiming the magnitude is unpublished is wrong`);
  }
  console.log(`  runes modelled                ${c.runes.modeled}/${c.runes.total}` +
    ` (${pct(c.runes.modeled, c.runes.total)}%)\n`);
  /*
   * The engine's declared assumptions. `constants.js` says this command
   * lists them, so that it does. These are the values Riot does not publish
   * anywhere and the model therefore chooses -- the places where a number
   * is mine rather than theirs, which is exactly what a reader auditing
   * this needs to see.
   */
  if (c.dualForm?.length) {
    console.log(`  champions with a second form  ${c.dualForm.length}`
      + ` -- only one form's damage is counted`);
    console.log(`    ${c.dualForm.join(', ')}`);
  }
  /*
   * Damage calculations the tooltip classified as damage, which a hand
   * spec then did not use. Some are alternatives the ceiling should take
   * the higher of -- Twisted Fate's card colours, LeBlanc's mimic -- and
   * some are genuinely missing damage, like Master Yi's subsequent hits.
   * Aggregates and monster-only figures are filtered out because adding
   * them would double-count. Telling the rest apart needs to be done per
   * champion, so they are listed rather than guessed at.
   */
  const unusedDamage = unusedDamageCalcs(engine);
  if (unusedDamage.length) {
    console.log(`\n  classified damage calculations a hand spec does not use: `
      + `${unusedDamage.length}`);
    if (args.flags.list) {
      for (const r of unusedDamage) console.log(`    ${r}`);
    } else {
      console.log('    pass --list to see them');
    }
  }

  console.log('\nEngine assumptions (not present in Riot data):');
  for (const [k, v] of Object.entries(ENGINE_ASSUMPTIONS)) {
    if (typeof v === 'function') continue;
    console.log(`  ${pad(k, 28)} ${v}`);
  }
  console.log(`  ${pad('attack uptime floors', 28)} ranged 0.20 / melee 0.35, ceiling 0.95`);
  console.log(`  ${pad('AoE target anchor', 28)} 2.5 targets at 250 radius`);


  if (args.flags.list) {
    console.log('Unmodelled champions:\n  ' + c.champions.unmodeled.join(', ') + '\n');
    console.log('Unmodelled items with passives:\n  ' + c.items.unmodeled.join(', ') + '\n');
  } else {
    console.log('Pass --list to enumerate what is not yet modelled.\n');
  }

  if (c.warnings.length) {
    console.log(`Spec drift warnings (${c.warnings.length}):`);
    for (const w of c.warnings) console.log(`  [${w.kind}] ${w.name ?? w.id}: ${w.issue}`);
    console.log();
  }
  console.log('Abilities without a hand spec still simulate, using the auto-derived');
  console.log('formula and damage type, marked "derived" -- single instance, no crit,');
  console.log('no on-hit. Run "lol-dps ability <champion>" to see per-ability confidence.\n');
}

async function cmdVerify(args) {
  const r = await verify(args.flags.patch);
  const ok = r.evalFailures.length === 0 && r.registryWarnings.length === 0;
  console.log(`\npatch ${r.patch}: ${r.evaluated - r.evalFailures.length}/${r.evaluated} ` +
    `calculations evaluate, ${r.registryWarnings.length} spec drift warnings`);
  if (r.evalFailures.length) {
    console.log('\nfailures:');
    for (const f of r.evalFailures.slice(0, 20)) {
      console.log(`  ${f.champion}.${f.spell}.${f.calc}: ${f.error}`);
    }
  }
  for (const w of r.registryWarnings) console.log(`  [${w.kind}] ${w.name ?? w.id}: ${w.issue}`);
  console.log();
  process.exitCode = ok ? 0 : 1;
}

async function cmdItem(args) {
  const dataset = await loadDataset(args.flags.patch);
  const id = resolveItem(dataset, args._[1]);
  const it = dataset.items[id];
  console.log(`\n${it.name}  (${it.id})  ${fmt(it.gold.total, 0)}g\n`);
  console.log('stats:');
  for (const [k, v] of Object.entries(it.stats)) console.log(`  ${pad(k, 24)} ${v}`);
  if (Object.keys(it.dataValues).length) {
    console.log('\npassive data values (Riot designer names):');
    for (const [k, v] of Object.entries(it.dataValues)) console.log(`  ${pad(k, 24)} ${v}`);
  }
  console.log(`\n${it.description}\n`);
}

/* ────────────────────────────────────────────────────────── analysis */

const pctBar = (v, width = 18) => {
  const n = Math.max(0, Math.min(width, Math.round(v * width)));
  return '#'.repeat(n) + '.'.repeat(width - n);
};

function printThreat(threat) {
  const i = threat.incoming;
  console.log(`\nenemy damage profile (level ${threat.level}):`);
  console.log(`  physical ${pctBar(i.physical)} ${(i.physical * 100).toFixed(0)}%`);
  console.log(`  magic    ${pctBar(i.magic)} ${(i.magic * 100).toFixed(0)}%`);
  console.log(`  true     ${pctBar(i.true)} ${(i.true * 100).toFixed(0)}%`);
  console.log(`\nenemy defenses: ${fmt(threat.defenses.avgHealth, 0)} HP | ` +
    `${fmt(threat.defenses.avgArmor, 0)} armor | ` +
    `${fmt(threat.defenses.avgMagicResist, 0)} MR  (team average)`);
  console.log(`\n${pad('enemy', 16)}${rpad('phys', 7)}${rpad('magic', 7)}${rpad('true', 7)}` +
    `${rpad('HP', 8)}${rpad('armor', 7)}${rpad('MR', 6)}`);
  console.log('-'.repeat(58));
  for (const e of threat.enemies) {
    console.log(pad(e.name, 16) +
      rpad((e.physical * 100).toFixed(0) + '%', 7) +
      rpad((e.magic * 100).toFixed(0) + '%', 7) +
      rpad((e.true * 100).toFixed(0) + '%', 7) +
      rpad(fmt(e.health, 0), 8) +
      rpad(fmt(e.armor, 0), 7) +
      rpad(fmt(e.magicResist, 0), 6));
  }
}

/** Defensive guidance that follows directly from the measured damage split. */
function defensiveAdvice(threat) {
  const { physical, magic, true: trueDmg } = threat.incoming;
  const out = [];
  if (physical > 0.6) out.push(`${(physical * 100).toFixed(0)}% of enemy damage is physical -- armour is worth roughly ${(physical / Math.max(0.01, magic)).toFixed(1)}x magic resist here`);
  else if (magic > 0.6) out.push(`${(magic * 100).toFixed(0)}% of enemy damage is magic -- magic resist is worth roughly ${(magic / Math.max(0.01, physical)).toFixed(1)}x armour here`);
  else out.push(`damage is split ${(physical * 100).toFixed(0)}/${(magic * 100).toFixed(0)} physical/magic -- mixed resistances, and health scales against both`);
  if (trueDmg > 0.12) out.push(`${(trueDmg * 100).toFixed(0)}% is true damage, which resistances do not reduce -- raw health and healing are the only counters`);
  if (threat.defenses.avgArmor > 90) out.push(`enemy averages ${fmt(threat.defenses.avgArmor, 0)} armour -- armour penetration carries more than flat AD`);
  if (threat.defenses.avgMagicResist > 70) out.push(`enemy averages ${fmt(threat.defenses.avgMagicResist, 0)} MR -- magic penetration is worth considering`);
  return out;
}

async function cmdThreat(args) {
  const engine = await createEngine(args.flags.patch);
  // Accept either "threat a,b,c" or "threat a b c" or "--vs a,b,c".
  const vs = list(args.flags.vs).length
    ? list(args.flags.vs)
    : args._.slice(1).flatMap((t) => list(t));
  if (!vs.length) throw new Error('threat needs enemies: lol-dps threat darius,ahri,leesin');
  const aliases = vs.map((v) => resolveChampion(engine.dataset, v));
  const threat = analyseThreat(engine.dataset, engine.registry, aliases, {
    /*
     * Level 18 to match every other command. This defaulted to 13 while
     * `recommend --vs` ran the same analysis at 18, so the two disagreed about
     * the same enemy team and neither said which level it meant.
     */
    level: num(args.flags.level, num(args.flags['target-level'], 18)),
    items: list(args.flags['vs-items']).map((t) => resolveItem(engine.dataset, t.trim())),
  });
  if (args.flags.json) { console.log(JSON.stringify(threat, null, 2)); return; }
  printThreat(threat);
  console.log('\nreading:');
  for (const line of defensiveAdvice(threat)) console.log(`  - ${line}`);
  console.log();
}

async function cmdMetrics(args) {
  const engine = await createEngine(args.flags.patch);
  const unit = buildUnitFromFlags(engine, args);
  const target = buildTargetFromFlags(engine, args);
  const rotation = list(args.flags.rotation).length ? list(args.flags.rotation) : undefined;
  const m = evaluateBuild(unit, target, {
    duration: num(args.flags.duration, 10),
    rotation,
    registry: engine.registry,
    maxTargets: num(args.flags['max-targets'], 5),
    anchorRadius: num(args.flags['aoe-anchor'], 250),
    anchorTargets: num(args.flags['aoe-targets'], 2.5),
    physicalShare: target.threat ? target.threat.incoming.physical : num(args.flags['phys-share'], 0.5),
    magicShare: target.threat ? target.threat.incoming.magic : num(args.flags['magic-share'], 0.5),
  });

  if (args.flags.json) { console.log(JSON.stringify(m, null, 2)); return; }

  console.log(`\n${m.champion}  level ${m.stats.level}  |  patch ${m.patch}  |  ${fmt(m.gold, 0)}g`);
  console.log(`build: ${m.items.join(', ') || '(none)'}`);
  if (m.runes.length) console.log(`runes: ${m.runes.join(', ')}`);
  if (target.threat) printThreat(target.threat);

  console.log('\n── damage ─────────────────────────────────────────────');
  console.log(`  potential damage      ${rpad(fmt(m.potentialDps), 10)} /s   (everything connects, no lost uptime)`);
  console.log(`  single-target         ${rpad(fmt(m.singleTargetDps), 10)} /s`);
  console.log(`  realised (simulated)  ${rpad(fmt(m.realisedDps), 10)} /s`);
  console.log(`  execution ratio       ${rpad((m.executionRatio * 100).toFixed(0) + '%', 10)}      how much of the ceiling the rotation reaches`);
  console.log(`  attack uptime         ${rpad((m.attackUptime * 100).toFixed(0) + '%', 10)}      ${m.attackUptimeReason}`);
  console.log(`  AoE multiplier        ${rpad(m.aoeMultiplier.toFixed(2) + 'x', 10)}      from validated damage radii`);
  console.log(`  burst (3s)            ${rpad(fmt(m.burstDamage, 0), 10)}`);

  const p = m.damageProfile;
  console.log('\n── damage profile ─────────────────────────────────────');
  console.log(`  physical ${pctBar(p.physical)} ${(p.physical * 100).toFixed(0)}%`);
  console.log(`  magic    ${pctBar(p.magic)} ${(p.magic * 100).toFixed(0)}%`);
  console.log(`  true     ${pctBar(p.true)} ${(p.true * 100).toFixed(0)}%`);

  const s = m.survivability;
  console.log('\n── survivability ──────────────────────────────────────');
  console.log(`  health                ${rpad(fmt(s.hp, 0), 10)}`);
  console.log(`  effective HP vs phys  ${rpad(fmt(s.vsPhysical, 0), 10)}   (${fmt(s.armor, 0)} armour)`);
  console.log(`  effective HP vs magic ${rpad(fmt(s.vsMagic, 0), 10)}   (${fmt(s.magicResist, 0)} MR)`);
  console.log(`  effective HP mixed    ${rpad(fmt(s.mixed, 0), 10)}   (${(s.physicalShare * 100).toFixed(0)}/${(s.magicShare * 100).toFixed(0)} split)`);
  console.log(`  sustain               ${rpad(fmt(s.sustain.perSecond), 10)} /s  ` +
    `(lifesteal ${fmt(s.sustain.lifeSteal, 0)}, vamp ${fmt(s.sustain.omnivamp + s.sustain.spellVamp, 0)}, ` +
    `kit ${fmt(s.sustain.kitHealing + s.sustain.kitShielding, 0)}, regen ${fmt(s.sustain.regen, 0)})`);
  console.log(`  effective HP vs true  ${rpad(fmt(s.vsTrue, 0), 10)}   (nothing mitigates it)`);
  /*
   * The parts that explain the headline number. All of these were computed
   * and displayed nowhere, so a survivability figure could move for reasons
   * the output gave no way to see.
   */
  if (s.attackDamageTakenMultiplier < 1) {
    console.log(`  attack damage taken   ${rpad(`${(s.attackDamageTakenMultiplier * 100).toFixed(0)}%`, 10)}`
      + `   from crit reduction, attack slows and flat reduction`);
  }
  if (s.flatDamageBlocked > 0) {
    console.log(`  flat damage blocked   ${rpad(fmt(s.flatDamageBlocked, 0), 10)}   over the window`);
  }
  console.log(`  damage absorbed       ${rpad(fmt(s.effectiveDamageAbsorbed, 0), 10)}   eHP plus recovery over the window`);
  if (s.sustain.sources?.length) {
    const top = [...s.sustain.sources].sort((a, b) => b.amount - a.amount).slice(0, 4);
    console.log(`    sustain from: ${top.map((x) => `${x.source} ${fmt(x.amount, 0)}`).join(', ')}`);
  }

  console.log('\n── efficiency ─────────────────────────────────────────');
  console.log(`  DPS per 1000g         ${rpad(fmt(m.dpsPerGold), 10)}`);
  console.log(`  potential per 1000g   ${rpad(fmt(m.potentialPerGold), 10)}`);
  console.log(`  eHP per 1000g         ${rpad(fmt(m.ehpPerGold), 10)}`);

  console.log(`\n${pad('potential damage source', 30)}${rpad('total', 10)}${rpad('targets', 9)}  kind`);
  console.log('-'.repeat(62));
  for (const r of m.potentialBreakdown.slice(0, 12)) {
    console.log(pad(r.source, 30) + rpad(fmt(r.total, 0), 10) +
      rpad(r.targets.toFixed(2), 9) + '  ' + r.aoeKind);
  }
  console.log();
}

function printRecommendation(engine, res, args) {
  const { runes, build } = res;
  if (runes.layout) {
    /*
     * Printed in the shape of the in-game page -- primary tree with its
     * keystone and three minors, then the secondary's two, then the shards.
     * The flat list this replaced showed five rows all labelled `minor`,
     * which made a legal page impossible to check by eye.
     */
    const SHARD_SLOT = { 4: 'offense', 5: 'flex', 6: 'defense' };
    const rows = (side) => runes.layout
      .filter((r) => r.side === side).sort((a, b) => a.row - b.row);
    const line = (slot, name) => console.log(`    ${pad(slot, 10)} ${name}`);

    console.log('\nrecommended runes');
    const primary = rows('primary');
    console.log(`\n  ${runes.primaryTree.toUpperCase()}  (primary -- keystone + 3)`);
    for (const r of primary) line(r.kind === 'keystone' ? 'keystone' : `row ${r.row}`, r.name);

    const secondary = rows('secondary');
    console.log(`\n  ${runes.secondaryTree.toUpperCase()}  (secondary -- pick 2)`);
    for (const r of secondary) line(`row ${r.row}`, r.name);

    const shards = rows('shard');
    console.log('\n  SHARDS');
    for (const r of shards) line(SHARD_SLOT[r.row] ?? `row ${r.row}`, r.name);

    console.log(`\n  ${primary.length - 1} primary + ${secondary.length} secondary`
      + ` + ${shards.length} shards  --  ${runes.eligible} of ${runes.totalRunes}`
      + ' runes have behaviour models');
  } else {
    console.log(`\nrecommended runes (${runes.runeNames.length}):`);
    for (const n of runes.runeNames) console.log(`  - ${n}`);
  }

  console.log(`\nrecommended build path, optimising ${build.objectiveLabel}:`);
  console.log(`${pad('  step', 8)}${pad('item', 30)}${rpad('gold', 8)}${rpad('potential', 11)}${rpad('realised', 10)}${rpad('eHP', 9)}`);
  console.log('-'.repeat(76));
  const deadSlots = [];
  for (const step of build.path) {
    const m = step.metrics;
    let mark = step.hasPassive && !step.modelled ? ' *' : '';
    if (step.locked) mark += ' (locked)';
    /*
     * A purchase that moves the objective by nothing is a dead slot. It nearly
     * always means the target has no resistance left for more penetration to
     * strip, so the search is choosing arbitrarily among items that all score
     * identically -- worth saying out loud rather than printing a confident
     * recommendation for a slot that does not matter.
     */
    if (step.gain !== undefined && Math.abs(step.gain) < 1e-6) {
      mark += ' !';
      deadSlots.push(step.item);
    }
    console.log(pad(`  ${step.step}.`, 8) + pad(step.item + mark, 30) +
      rpad(fmt(step.gold, 0), 8) +
      rpad(fmt(m.potentialDps, 0), 11) +
      rpad(fmt(m.realisedDps, 0), 10) +
      rpad(fmt(m.survivability.mixed, 0), 9));
  }
  if (build.unmodelledPicks?.length) {
    console.log(`
  * passive not simulated (stats only): ` +
      build.unmodelledPicks.map((s) => s.item).join(', '));
    console.log('    these items are valued on stats alone, so their true worth is');
    console.log('    understated -- and stat-heavy items are correspondingly favoured.');
  }

  const b = build.best;
  console.log(`\nfinal: ${build.itemNames.join(', ')}`);
  console.log(`  potential ${fmt(b.potentialDps)} /s | realised ${fmt(b.realisedDps)} /s | ` +
    `eHP ${fmt(b.survivability.mixed, 0)} | ${fmt(b.gold, 0)}g`);
  const p = b.damageProfile;
  console.log(`  your damage: physical ${(p.physical * 100).toFixed(0)}% / ` +
    `magic ${(p.magic * 100).toFixed(0)}% / true ${(p.true * 100).toFixed(0)}%`);

  const ap = build.targetAfterPen;
  if (ap) {
    console.log(`  target resists after your penetration: `
      + `${fmt(ap.armor, 0)} armour (from ${fmt(ap.baseArmor, 0)}), `
      + `${fmt(ap.magicResist, 0)} MR (from ${fmt(ap.baseMagicResist, 0)})`);
  }

  /*
   * Attack speed is hard-capped by the game engine, and a build sitting on the
   * cap makes every further point of it worth nothing. That is why a magic
   * penetration boot can beat Gunmetal Greaves on a critical strike build and
   * look arbitrary: a build on the ceiling buys no attacks at all with more
   * attack speed, and the penetration is worth a hundred times that. It is the
   * right pick and there was nothing on screen to say why.
   */
  const as = b.stats?.attackSpeed ?? 0;
  const cap = ENGINE_ASSUMPTIONS.attackSpeedCap;
  if (as >= cap - 0.1) {
    console.log(`  attack speed ${as.toFixed(2)} of a ${cap} cap`
      + (as >= cap - 1e-9
        ? ' -- at the cap, so further attack speed is worth nothing here'
        : ' -- near the cap, so further attack speed buys very little here'));
  }
  if (deadSlots.length) {
    console.log(`\n  ! ${deadSlots.join(', ')} added nothing to this objective.`);
    const zeroed = ap && ((p.magic > 0.5 && ap.magicResist <= 0)
      || (p.physical > 0.5 && ap.armor <= 0));
    console.log('    ' + (zeroed
      ? 'This target has no resistance left to strip, so further penetration is'
        + ' worth zero and the slot was filled arbitrarily. Re-run against a'
        + ' real matchup (--vs) for a meaningful pick.'
      : 'Items scoring identically were separated arbitrarily; treat this slot'
        + ' as free.'));
  }

  if (build.alternatives.length && !args.flags.brief) {
    console.log('\nclose alternatives:');
    for (const alt of build.alternatives) {
      console.log(`  ${alt.items.join(', ')}`);
    }
  }
}

async function cmdOptimize(args) {
  const engine = await createEngine(args.flags.patch);
  const alias = resolveChampion(engine.dataset, args._[1]);
  const target = buildTargetFromFlags(engine, args, ITEMISED_TARGET);
  const runes = list(args.flags.runes).map((t) => resolveRune(engine.dataset, t));
  const locked = list(args.flags.locked).map((t) => resolveItem(engine.dataset, t));

  const res = optimizeBuild({
    engine, champion: alias, target, runes, locked,
    objective: args.flags.objective ?? 'damage',
    slots: num(args.flags.slots, 6),
    beam: num(args.flags.beam, 4),
    level: num(args.flags.level, 18),
    maxOrder: maxOrderFlag(args),
    duration: num(args.flags.duration, 10),
    style: args.flags.style ?? 'auto',
    maxGold: num(args.flags.gold, Infinity),
    config: parseConfigFlag(args.flags.config),
    rotation: list(args.flags.rotation).length ? list(args.flags.rotation) : undefined,
    style: args.flags.style ?? 'auto',
    maxGold: num(args.flags.gold, Infinity),
    config: parseConfigFlag(args.flags.config),
  });

  if (args.flags.json) { console.log(JSON.stringify(res, null, 2)); return; }
  console.log(`\n${res.champion}  level ${num(args.flags.level, 18)}  |  patch ${engine.patch}`);
  if (target.threat) printThreat(target.threat);
  printRecommendation(engine, { runes: { runeNames: runes.map((id) => engine.dataset.runes.perks[id].name), eligible: engine.registry.runes.size, totalRunes: Object.keys(engine.dataset.runes.perks).length }, build: res }, args);
  console.log(`\nsearched ${res.poolSize} candidate items with beam ${num(args.flags.beam, 4)}.`);
  console.log();
}

async function cmdRecommend(args) {
  const engine = await createEngine(args.flags.patch);
  const alias = resolveChampion(engine.dataset, args._[1]);
  const target = buildTargetFromFlags(engine, args, ITEMISED_TARGET);

  /*
   * `--locked` is documented in the shared flag list and was read by
   * `optimize` but silently dropped here, so `recommend --locked X` quietly
   * returned a build without X.
   */
  const locked = list(args.flags.locked).map((t) => resolveItem(engine.dataset, t));

  const res = recommend({
    engine, champion: alias, target, locked,
    objective: args.flags.objective ?? 'balanced',
    slots: num(args.flags.slots, 6),
    beam: num(args.flags.beam, 4),
    level: num(args.flags.level, 18),
    maxOrder: maxOrderFlag(args),
    duration: num(args.flags.duration, 10),
    rotation: list(args.flags.rotation).length ? list(args.flags.rotation) : undefined,
    style: args.flags.style ?? 'auto',
    maxGold: num(args.flags.gold, Infinity),
    config: parseConfigFlag(args.flags.config),
  });

  if (args.flags.json) { console.log(JSON.stringify(res, null, 2)); return; }

  console.log(`\n${res.build.champion}  level ${num(args.flags.level, 18)}  |  patch ${engine.patch}`);
  if (target.threat) {
    printThreat(target.threat);
    /*
     * An enemy team with no items is not an opponent anyone plays against:
     * at level 18 it carries roughly 100 armour and 50 magic resistance,
     * which most builds penetrate completely, so penetration reads as
     * worthless and the recommendation is drawn against the wrong target.
     */
    if (!target.threat.defenses.itemised) {
      console.log(`\n  note: these enemies carry no items, so their resistances are base`
        + ` values only.\n  Pass --vs-items to itemise them; it changes which`
        + ` penetration is worth buying.`);
    }
    console.log('\nreading:');
    for (const line of defensiveAdvice(target.threat)) console.log(`  - ${line}`);
  } else {
    console.log(`target: ${target.name} ${fmt(target.maxHealth, 0)} HP | ` +
      `${fmt(target.armor(), 0)} armour | ${fmt(target.magicResist(), 0)} MR`);
  }
  printRecommendation(engine, res, args);

  console.log('\ngrounding: every number above is produced by the simulator against');
  console.log(`the stated target. Objectives available: ${Object.keys(OBJECTIVES).join(', ')}.`);
  const unmodelled = engine.registry.coverage();
  /*
   * Behaviour, not registration. This printed `modeled`, which counts an
   * item whose spec only documents why it is not modelled -- so every
   * recommendation carried a 162/162 claim while 69 of those items did
   * nothing. `coverage` was corrected and this line was missed.
   */
  console.log(`Coverage caveat: ${unmodelled.items.withBehaviour}/${unmodelled.items.withPassive} item ` +
    `passives and ${unmodelled.runes.modeled}/${unmodelled.runes.total} runes have behaviour models; ` +
    'items without one contribute their stats only.');
  console.log();
}

async function cmdAudit(args) {
  const engine = await createEngine(args.flags.patch);
  if (args.flags.json) {
    const { collectAudit } = await import('./audit.js');
    console.log(JSON.stringify(collectAudit(engine.dataset, engine.registry), null, 2));
    return;
  }
  printAudit(engine.dataset, engine.registry, args.flags);
}

async function cmdPool(args) {
  const engine = await createEngine(args.flags.patch);
  const alias = resolveChampion(engine.dataset, args._[1] ?? 'caitlyn');
  const pool = candidateItems(engine.dataset, engine.registry, alias, {
    level: num(args.flags.level, 18),
  }).sort((a, b) => b.gold.total - a.gold.total);

  console.log(`\nitems the optimizer may pick for ${engine.dataset.champions[alias].name}: ${pool.length}\n`);
  console.log(pad('id', 8) + pad('item', 30) + rpad('gold', 7) + '  stats');
  console.log('-'.repeat(78));
  for (const i of pool) {
    const stats = Object.entries(i.stats)
      .map(([k, v]) => `${k} ${v}`).join(', ').slice(0, 34);
    console.log(pad(i.id, 8) + pad(i.name.slice(0, 28), 30) + rpad(fmt(i.gold.total, 0), 7) + '  ' + stats);
  }
  console.log('\nAnything here that is not a normal Summoner\'s Rift item can be');
  console.log('removed by adding its id to data/excluded-items.json.\n');
}

const HELP = `
lol-dps -- patch-accurate League of Legends damage simulator

  data [patch]                 build/refresh the dataset (default: latest patch)
  sim <champion> [flags]       simulate and break down damage
  compare <champion> --builds  compare builds by DPS and gold efficiency
  ability <champion> [slot]    per-rank damage for each ability
  item <name|id>               item stats and passive data values
  coverage [--list]            what is modelled vs auto-derived
  verify                       validate the dataset and all specs

flags
  --level N            champion level (default 18)
  --ranks q/w/e/r      explicit skill ranks (default: derived from --level)
  --max qwe            basic-ability max order ranks are derived from, e.g.
                       wqe maxes W, then Q, then E (default: an even spread)
  --items a,b,c        items by name or id ("Infinity Edge" or 3031)
  --runes a,b          runes by name or id
  --style ad|ap|crit|hybrid
                       force the item pool instead of deriving it from the kit;
                       hybrid opens both halves at once
  --vs-items a,b       items every enemy carries (default: none, see below)
  --gold N             cap the build's total cost
  --config k=v,...     situational context: selfHealthPct, legendStacks,
                       conquerorStacks, gameMinutes, darkHarvestSouls,
                       hubrisStacks, adaptiveStacks, energizedInterval, ...
  --duration N         seconds to simulate (default 10)
  --rotation q,w,e,r   ability priority order
  --no-auto            abilities only, no auto-attacks
  --vs <champion>      target a real champion instead of a dummy
  --hp/--armor/--mr N  dummy target stats (default 2400/100/50)
  --bonus-hp N         target bonus health (Giant Slayer and similar scale on it)
  --kill               stop at the first kill instead of a kill chain
  --dummy              a practice-tool dummy that never loses health
  --attack-uptime N    share of the fight spent auto-attacking, 0-1
                       (default derived from the kit; shown on every result)
  --random             roll crits instead of using expected value
  --patch X            pin to a built patch
  --json               machine-readable output

analysis
  metrics <champion>           potential damage, survivability, efficiency
  threat <enemies>             enemy damage split and defenses
  optimize <champion>          search a build path for one objective
  recommend <champion>         runes + build path against a matchup or team

analysis flags
  --vs a,b,c           one champion for a lane matchup, several for a team
  --objective X        damage | dps | burst | survivability | balanced | efficiency
  --slots N            items in the build (default 6)
  --beam N             search width; higher is slower and better (default 4)
  --locked a,b         items that must appear in the build
  --max-targets N      cap on AoE targets (default 5)
  --aoe-anchor N       radius that maps to --aoe-targets (default 250)
  --aoe-targets N      expected targets at the anchor radius (default 2.5)

examples
  lol-dps data
  lol-dps sim caitlyn --items "Infinity Edge,Blade of The Ruined King" --runes "Press the Attack"
  lol-dps compare vayne --builds "Kraken Slayer,Berserker's Greaves | Blade of The Ruined King,Berserker's Greaves"
  lol-dps ability vayne w
  lol-dps threat darius,ahri,leesin,jhin,thresh
  lol-dps metrics caitlyn --items "Infinity Edge,Blade of The Ruined King" --vs darius,ahri,leesin
  lol-dps recommend caitlyn --vs darius,ahri,leesin,jhin,thresh --objective balanced
`;

/**
 * Keystone comparison.
 *
 * A controlled experiment: one build, one target, every keystone in turn and
 * nothing else equipped, so each row is that keystone's own contribution rather
 * than the contribution of whichever page the optimizer happened to pair it
 * with. `recommend` answers "what should I run"; this answers "why", and shows
 * the keystones that lost.
 */
async function cmdKeystones(args) {
  const engine = await createEngine(args.flags.patch);
  const { dataset } = engine;
  const alias = resolveChampion(dataset, args._[1]);
  const level = num(args.flags.level, 18);
  const maxOrder = maxOrderFlag(args);
  const duration = num(args.flags.duration, 10);
  const target = buildTargetFromFlags(engine, args);
  const rotation = list(args.flags.rotation).length ? list(args.flags.rotation) : ['q', 'w', 'e', 'r'];

  let items = list(args.flags.items).map((t) => resolveItem(dataset, t.trim()));
  let itemNote = 'items as given';
  if (!items.length) {
    /*
     * With no build specified the comparison would run on a naked champion,
     * where attack-speed and on-hit keystones have nothing to scale. Borrow the
     * optimizer's build for the same objective instead, and say so.
     */
    const objective = String(args.flags.objective ?? 'dps');
    const res = optimizeBuild({
      engine, champion: alias, target, objective,
      slots: num(args.flags.slots, 6), beam: num(args.flags.beam, 3), level, maxOrder, duration, rotation,
      style: args.flags.style ?? 'auto',
    });
    items = res.items;
    itemNote = `optimizer's ${objective} build`;
  }

  const { buildRuneIndex } = await import('../analysis/runes.js');
  const index = buildRuneIndex(dataset);
  const keystones = [];
  for (const [id, places] of index.placement) {
    const row0 = places.find((p) => p.row === 0);
    if (!row0) continue;
    keystones.push({ id, name: dataset.runes.perks[id].name, tree: index.byTree.get(row0.style).name });
  }

  const measure = (runes) => {
    const unit = engine.build({ champion: alias, level, maxOrder, items, runes, config: { duration } });
    return evaluateBuild(unit, target, { duration, rotation, registry: engine.registry });
  };

  const base = measure([]);
  const rows = keystones.map((k) => {
    let m = null;
    try { m = measure([k.id]); } catch { /* unmodelled keystone */ }
    return { ...k, m, modelled: engine.registry.runes.has(k.id) };
  }).filter((r) => r.m);

  const key = String(args.flags.objective ?? 'dps');
  const pick = {
    dps: (m) => m.realisedDps, damage: (m) => m.potentialDps, burst: (m) => m.burstDamage,
  }[key] ?? ((m) => m.realisedDps);
  rows.sort((a, b) => pick(b.m) - pick(a.m));

  const unit0 = engine.build({ champion: alias, level, maxOrder, items, config: { duration } });
  console.log(`\n${dataset.champions[alias].name}  level ${level}  |  patch ${dataset.patch}`);
  console.log(`build: ${unit0.items.map((i) => i.name).join(', ')}  (${itemNote})`);
  console.log(`target: ${target.snapshot().name ?? 'target'} | attack uptime ${(base.attackUptime * 100).toFixed(0)}% -- ${base.attackUptimeReason}`);
  console.log(`\nevery keystone, alone, on that build -- sorted by ${key}\n`);
  console.log(pad('keystone', 24) + pad('tree', 13) + rpad('potential', 11) + rpad('burst', 10) +
    rpad('realised', 10) + rpad('vs none', 18));
  console.log('-'.repeat(86));
  for (const r of rows) {
    const d = pick(r.m) - pick(base);
    const pctd = pick(base) > 0 ? (d / pick(base)) * 100 : 0;
    console.log(pad(r.name, 24) + pad(r.tree, 13) +
      rpad(fmt(r.m.potentialDps, 0), 11) + rpad(fmt(r.m.burstDamage, 0), 10) +
      rpad(fmt(r.m.realisedDps, 0), 10) +
      rpad(`${d >= 0 ? '+' : ''}${fmt(d, 0)} (${pctd >= 0 ? '+' : ''}${pctd.toFixed(1)}%)`, 18));
  }
  console.log('-'.repeat(86));
  console.log(pad('(no keystone)', 24) + pad('', 13) +
    rpad(fmt(base.potentialDps, 0), 11) + rpad(fmt(base.burstDamage, 0), 10) +
    rpad(fmt(base.realisedDps, 0), 10));
  console.log(`\nEach row is that keystone and nothing else: no minors, no shards, so the`);
  console.log(`numbers isolate the keystone rather than the page built around it.`);
  console.log(`Objectives: dps (realised), damage (potential), burst.\n`);
}

/**
 * Damage calculations the classifier typed as damage which no hand spec
 * evaluates. Aggregates, tooltip-only figures and monster variants are excluded
 * because including them would double-count rather than fill a gap.
 */
function unusedDamageCalcs(engine) {
  const SLOT = { 0: 'q', 1: 'w', 2: 'e', 3: 'r' };
  const AGGREGATE = /^Total|Tooltip|^Max|Maximum|Cap$|PerSecond|Modified$|Monster|Minion|^Min/i;
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const out = [];
  for (const champ of Object.values(engine.dataset.champions)) {
    if (!engine.registry.abilities.has(champ.alias)) continue;
    let unit;
    try { unit = engine.build({ champion: champ.alias, level: 18, items: [] }); } catch { continue; }
    for (const [key, spell] of Object.entries(champ.spells ?? {})) {
      const slot = SLOT[key] ?? key;
      const hand = engine.registry.abilitySpec(champ.alias, slot);
      if (!hand?.hits?.length) continue;
      const used = new Set(hand.hits.flatMap((h) => [h.calc, h.maxCalc, ...(h.alternatives ?? [])]));
      for (const d of spell.damageCalcs ?? []) {
        if (used.has(d.name) || AGGREGATE.test(d.name)) continue;
        let v = null;
        try { v = unit.abilityDamage(slot, d.name, { target }); } catch { continue; }
        if (Number.isFinite(v) && v > 20) {
          out.push(`${champ.name} ${slot.toUpperCase()}:${d.name} = ${Math.round(v)}`);
        }
      }
    }
  }
  return out;
}

/**
 * Situational context the specs read: stack counts, own health, game time.
 *
 * The engine honours sixteen of these and the CLI could set one, so most of the
 * model's situational knobs were unreachable from a command line -- including
 * `selfHealthPct`, which decides Last Stand, Olaf's attack speed and Second
 * Wind between them.
 *
 * `--config selfHealthPct=0.3,legendStacks=10`; `true` and `false` are parsed
 * as booleans and everything else as a number.
 */
function parseConfigFlag(raw) {
  if (!raw) return {};
  const out = {};
  for (const pair of String(raw).split(',')) {
    const [key, value] = pair.split('=').map((x) => x.trim());
    if (!key) continue;
    if (value === undefined || value === 'true') out[key] = true;
    else if (value === 'false') out[key] = false;
    else if (Number.isFinite(Number(value))) out[key] = Number(value);
    else out[key] = value;
  }
  return out;
}

const COMMANDS = {
  data: cmdData, sim: cmdSim, compare: cmdCompare, ability: cmdAbility,
  coverage: cmdCoverage, verify: cmdVerify, item: cmdItem,
  metrics: cmdMetrics, threat: cmdThreat, optimize: cmdOptimize,
  recommend: cmdRecommend, audit: cmdAudit, pool: cmdPool,
  keystones: cmdKeystones,
};

export async function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (!cmd || args.flags.help || cmd === 'help') { console.log(HELP); return; }
  const fn = COMMANDS[cmd];
  if (!fn) { console.error(`Unknown command "${cmd}"`); console.log(HELP); process.exitCode = 1; return; }
  try {
    await fn(args);
  } catch (e) {
    console.error(`\nerror: ${e.message}\n`);
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
