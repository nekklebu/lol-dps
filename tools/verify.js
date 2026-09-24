/**
 * Verification harness.
 *
 * This is the load-bearing honesty mechanism of the project. It answers, for a
 * freshly built dataset:
 *
 *   1. Did every champion extract complete base stats?
 *   2. Where do the game record and Data Dragon disagree? (the record wins, but
 *      a disagreement is worth seeing)
 *   3. Does every damage calculation in the game evaluate without hitting an
 *      unsupported formula node or an unmapped stat id?
 *   4. Do all hand-written specs still match the live patch?
 *   5. Which numbers are hand-entered rather than derived?
 *
 * Exit code is non-zero when anything in category 3 or 4 fails, so this can
 * gate a patch bump in CI.
 */
import { loadDataset } from '../src/index.js';
import { Registry } from '../src/content/registry.js';
import { Stats } from '../src/engine/stats.js';
import { evalCalculation, UnsupportedNode } from '../src/data/calc.js';
import { Target } from '../src/engine/target.js';
import { isMain } from '../src/data/is-main.js';

const REQUIRED_STATS = [
  'hp', 'hpPerLevel', 'ad', 'adPerLevel', 'armor', 'armorPerLevel',
  'mr', 'mrPerLevel', 'attackSpeed', 'attackSpeedRatio', 'attackRange',
];

export async function verify(patch) {
  const dataset = await loadDataset(patch);
  const registry = new Registry(dataset);
  const report = {
    patch: dataset.patch,
    missingStats: [],
    statMismatches: [],
    evalFailures: [],
    evaluated: 0,
    unmappedStats: new Map(),
    unsupportedNodes: new Map(),
    gaps: [],
    registryWarnings: registry.warnings,
    manualValues: [],
    passivesWithoutType: [],
  };

  const champions = Object.values(dataset.champions);

  /* 1 + 2. base stats */
  for (const c of champions) {
    const missing = REQUIRED_STATS.filter((k) => c.stats[k] === null || c.stats[k] === undefined);
    if (missing.length) report.missingStats.push({ champion: c.name, missing });

    const dd = c.ddStats;
    if (!dd) continue;
    const pairs = [
      ['hp', 'hp'], ['ad', 'attackdamage'], ['armor', 'armor'],
      ['mr', 'spellblock'], ['attackSpeed', 'attackspeed'],
      ['adPerLevel', 'attackdamageperlevel'], ['hpPerLevel', 'hpperlevel'],
    ];
    for (const [ours, theirs] of pairs) {
      const a = c.stats[ours], b = dd[theirs];
      if (a === null || b === undefined) continue;
      if (Math.abs(a - b) > 0.01) {
        report.statMismatches.push({ champion: c.name, stat: ours, record: a, ddragon: b });
      }
    }
  }

  /* 3. evaluate every damage calculation in the game */
  const target = new Target({ health: 2000, armor: 100, magicResist: 50 });
  for (const c of champions) {
    const stats = new Stats(c, 18, dataset.constants);
    // Give the caster meaningful stats so ratio terms actually exercise.
    stats.addAll({ attackDamage: 100, abilityPower: 100, health: 1000, critChance: 0.5 });
    const accessor = stats.accessor();
    const targetAccessor = target.accessor();

    const allSpells = [...c.spells, ...(c.passive ? [c.passive] : [])];
    for (const spell of allSpells) {
      for (const [name, calc] of Object.entries(spell.calcs ?? {})) {
        report.evaluated++;
        const gaps = [];
        try {
          const value = evalCalculation(calc, {
            rank: 1,
            level: 18,
            dataValues: spell.dataValues,
            effectAmounts: spell.effectAmounts,
            calcs: spell.calcs,
            abilityResource: 1000,
            cooldown: 10,
            onGap: (m) => gaps.push(m),
            buffStacks: () => 0,
            buffElapsed: () => 0,
            conditionMet: () => false,
            /*
             * Mirrors the engine exactly. This carried the old heuristic --
             * every health stat read from the target -- after the engine moved
             * to honouring Riot's own flag, so the harness was verifying
             * semantics the engine no longer used.
             */
            stat: (n, f, fromTarget) => (fromTarget ? targetAccessor(n, f) : accessor(n, f)),
            foreignDataValue: (source, key) => c.foreignDataValues?.[source]?.[key],
          });
          if (!Number.isFinite(value)) {
            report.evalFailures.push({
              champion: c.name, spell: spell.slot, calc: name,
              error: `non-finite result: ${value}`,
            });
          }
          for (const g of gaps) report.gaps.push({ champion: c.name, spell: spell.slot, calc: name, gap: g });
        } catch (e) {
          const key = e instanceof UnsupportedNode ? e.nodeType : e.message;
          const bucket = /^mStat:/.test(key) ? report.unmappedStats : report.unsupportedNodes;
          const cur = bucket.get(key) ?? { count: 0, examples: [] };
          cur.count++;
          if (cur.examples.length < 5) cur.examples.push(`${c.alias}.${spell.slot}.${name}`);
          bucket.set(key, cur);
          report.evalFailures.push({
            champion: c.name, spell: spell.slot, calc: name, error: e.message,
          });
        }
      }
    }

    // Champion passives ship as prose, so their damage type cannot be derived.
    if (c.passive && Object.keys(c.passive.calcs ?? {}).length && !registry.abilities.has(c.alias)) {
      report.passivesWithoutType.push(c.name);
    }
  }

  /* 5. hand-entered values */
  for (const gap of registry.dataGaps ?? []) {
    report.manualValues.push({
      item: `${gap.champion}.${gap.slot}`, key: gap.key, reason: `${gap.reason} (${gap.source})`,
    });
  }
  for (const spec of registry.items.values()) {
    for (const [key, info] of Object.entries(spec.manual ?? {})) {
      report.manualValues.push({ item: spec.name, key, ...info });
    }
  }

  return report;
}

function print(r) {
  const pct = (n, d) => (d > 0 ? ((100 * n) / d).toFixed(1) : '0.0');
  console.log(`\n=== lol-dps verification -- patch ${r.patch} ===\n`);

  console.log(`Formula evaluation: ${r.evaluated - r.evalFailures.length}/${r.evaluated} ` +
    `calculations evaluated cleanly (${pct(r.evaluated - r.evalFailures.length, r.evaluated)}%)`);

  if (r.unsupportedNodes.size) {
    console.log('\n  Unsupported formula nodes:');
    for (const [k, v] of [...r.unsupportedNodes].sort((a, b) => b[1].count - a[1].count)) {
      console.log(`    ${k}  x${v.count}  e.g. ${v.examples.slice(0, 3).join(', ')}`);
    }
  }
  if (r.unmappedStats.size) {
    console.log('\n  Unmapped stat ids (deliberately not guessed):');
    for (const [k, v] of [...r.unmappedStats].sort((a, b) => b[1].count - a[1].count)) {
      console.log(`    ${k}  x${v.count}  e.g. ${v.examples.slice(0, 3).join(', ')}`);
    }
  }

  console.log(`\nBase stats: ${r.missingStats.length} champions with missing fields`);
  for (const m of r.missingStats.slice(0, 8)) {
    console.log(`    ${m.champion}: ${m.missing.join(', ')}`);
  }

  console.log(`\nRecord vs Data Dragon disagreements: ${r.statMismatches.length}` +
    ' (game record is authoritative)');
  for (const m of r.statMismatches.slice(0, 8)) {
    console.log(`    ${m.champion} ${m.stat}: record=${m.record} ddragon=${m.ddragon}`);
  }
  if (r.statMismatches.length > 8) console.log(`    ... and ${r.statMismatches.length - 8} more`);

  console.log(`\nSpec drift warnings: ${r.registryWarnings.length}`);
  for (const w of r.registryWarnings.slice(0, 10)) {
    console.log(`    [${w.kind}] ${w.name ?? w.id}: ${w.issue}`);
  }

  console.log(`\nHand-entered values (not derived from Riot data): ${r.manualValues.length}`);
  for (const m of r.manualValues) console.log(`    ${m.item}.${m.key}: ${m.reason}`);

  console.log(`\nChampion passives needing a hand spec: ${r.passivesWithoutType.length}` +
    ' (Riot ships passives as prose with no damage markup)');

  const fatal = r.evalFailures.length + r.registryWarnings.length;
  console.log(`\n${fatal === 0 ? 'PASS' : 'ATTENTION'}: ${r.evalFailures.length} evaluation ` +
    `failures, ${r.registryWarnings.length} spec drift warnings\n`);
  return fatal;
}

if (isMain(import.meta.url)) {
  const r = await verify(process.argv[2]);
  const fatal = print(r);
  process.exit(fatal > 0 ? 1 : 0);
}
