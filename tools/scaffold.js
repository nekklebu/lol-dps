/**
 * Spec-authoring scaffold.
 *
 * Dumps, for each unmodelled item / rune / champion passive / ability, exactly
 * the Riot data a spec needs: the designer-named parameters, the live
 * description, and the available calculation names.
 *
 * The point is that specs get written by *reading Riot's data* rather than from
 * recall. The verification harness catches a renamed data value or a reworded
 * passive, but nothing catches "every 3rd attack" written when the real cadence
 * is every 4th -- so the defence against that is never writing the number from
 * memory in the first place.
 *
 *   node tools/scaffold.js passives [offset] [count]
 *   node tools/scaffold.js items    [offset] [count]
 *   node tools/scaffold.js runes    [offset] [count]
 *   node tools/scaffold.js abilities [offset] [count]
 *   node tools/scaffold.js progress
 */
import { createEngine } from '../src/index.js';
import { isMain } from '../src/data/is-main.js';
import { itemsWithPassive } from '../src/data/items-view.js';

const clean = (s = '') => s
  .replace(/<br\s*\/?>/gi, ' | ')
  .replace(/<[^>]+>/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/** Damage type stated in prose, where the text says it outright. */
export function statedDamageType(text = '') {
  const t = text.toLowerCase();
  const hits = [];
  if (/\bphysical damage\b/.test(t)) hits.push('physical');
  if (/\bmagic damage\b/.test(t)) hits.push('magic');
  if (/\btrue damage\b/.test(t)) hits.push('true');
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return `AMBIGUOUS(${hits.join('/')})`;
  if (/\badaptive\b/.test(t)) return 'adaptive';
  return null;
}

/** Trigger cadence stated in prose, e.g. "every third attack". */
export function statedTrigger(text = '') {
  const t = text.toLowerCase();
  const words = { second: 2, third: 3, fourth: 4, fifth: 5 };
  const m = t.match(/every (second|third|fourth|fifth)\b/);
  if (m) return `everyNthAttack: ${words[m[1]]}`;
  const n = t.match(/every (\d+)(?:st|nd|rd|th)?\s+(?:basic )?attack/);
  if (n) return `everyNthAttack: ${n[1]}`;
  if (/\bon-hit\b|\bon hit\b/.test(t)) return 'on-hit (every attack)';
  if (/\bon-attack\b/.test(t)) return 'on-attack (every attack)';
  if (/next (?:basic )?attack/.test(t)) return 'empowersNextAttack';
  if (/\bperiodic|every \d+ seconds\b/.test(t)) return 'periodic';
  return null;
}

const engine = await createEngine();
const { dataset, registry } = engine;

function passives(offset = 0, count = 20) {
  const champs = Object.values(dataset.champions)
    .filter((c) => c.passive && Object.keys(c.passive.calcs ?? {}).length)
    .filter((c) => !registry.abilities.has(c.alias))
    .sort((a, b) => a.alias.localeCompare(b.alias));

  console.log(`# champion passives needing a spec: ${champs.length} total, showing ${offset}..${offset + count}\n`);
  for (const c of champs.slice(offset, offset + count)) {
    const p = c.passive;
    const text = clean(p.description);
    const calcs = Object.keys(p.calcs).filter((k) => !k.startsWith('{'));
    console.log(`## ${c.alias}  (${c.name}) -- "${p.name}"  range ${c.stats.attackRange}`);
    console.log(`   calcs: ${calcs.join(', ') || '(all hashed)'}`);
    console.log(`   type?  ${statedDamageType(text) ?? 'NOT STATED'}`);
    console.log(`   trig?  ${statedTrigger(text) ?? 'NOT STATED'}`);
    console.log(`   text:  ${text.slice(0, 300)}`);
    console.log();
  }
}

function items(offset = 0, count = 20) {
  const pool = itemsWithPassive(dataset)
    .filter((i) => !registry.items.has(i.id))
    .filter((i) => !i.requiredChampion)
    .sort((a, b) => b.gold.total - a.gold.total);

  console.log(`# items needing a spec: ${pool.length} total, showing ${offset}..${offset + count}\n`);
  for (const i of pool.slice(offset, offset + count)) {
    const text = clean(i.rawDescription);
    const dv = Object.entries(i.dataValues);
    console.log(`## ${i.id}  ${i.name}  (${i.gold.total}g)`);
    console.log(`   stats: ${JSON.stringify(i.stats)}`);
    console.log(`   dv:    ${dv.length ? dv.map(([k, v]) => `${k}=${v}`).join(' ') : '(NONE -- magnitude may be unpublished)'}`);
    console.log(`   type?  ${statedDamageType(text) ?? 'NOT STATED'}`);
    console.log(`   trig?  ${statedTrigger(text) ?? 'NOT STATED'}`);
    console.log(`   text:  ${text.slice(0, 320)}`);
    console.log();
  }
}

function runes(offset = 0, count = 20) {
  const pool = Object.values(dataset.runes.perks)
    .filter((r) => !registry.runes.has(r.id))
    .filter((r) => !/\+0[%\s]/.test(r.longDesc))
    .sort((a, b) => a.id - b.id);

  console.log(`# runes needing a spec: ${pool.length} modellable, showing ${offset}..${offset + count}\n`);
  for (const r of pool.slice(offset, offset + count)) {
    const text = clean(r.longDesc);
    console.log(`## ${r.id}  ${r.name}`);
    console.log(`   type?  ${statedDamageType(text) ?? 'NOT STATED'}`);
    console.log(`   trig?  ${statedTrigger(text) ?? 'NOT STATED'}`);
    console.log(`   text:  ${text.slice(0, 320)}`);
    console.log();
  }
}

function abilities(offset = 0, count = 15) {
  const rows = [];
  for (const c of Object.values(dataset.champions)) {
    if (registry.abilities.has(c.alias)) continue;
    for (const s of c.spells) {
      if (s.damageCalcs.length > 1) rows.push({ c, s });
    }
  }
  rows.sort((a, b) => a.c.alias.localeCompare(b.c.alias));

  console.log(`# multi-calc abilities needing semantics: ${rows.length} total, showing ${offset}..${offset + count}\n`);
  for (const { c, s } of rows.slice(offset, offset + count)) {
    console.log(`## ${c.alias}.${s.slot}  ${c.name} -- "${s.name}"  range ${c.stats.attackRange}`);
    console.log(`   calcs: ${s.damageCalcs.map((d) => `${d.name}:${d.type}${d.isPercent ? `%${d.percentOf}` : ''}`).join('  ')}`);
    console.log(`   aoe:   ${s.aoe.kind} (${s.aoe.reason})`);
    console.log(`   text:  ${clean(s.description).slice(0, 300)}`);
    console.log();
  }
}

function progress() {
  const c = registry.coverage();
  const pct = (a, b) => (b > 0 ? ((100 * a) / b).toFixed(1) : '0.0');
  const multiCalc = Object.values(dataset.champions)
    .filter((ch) => !registry.abilities.has(ch.alias))
    .reduce((a, ch) => a + ch.spells.filter((s) => s.damageCalcs.length > 1).length, 0);
  const passiveGap = Object.values(dataset.champions)
    .filter((ch) => ch.passive && Object.keys(ch.passive.calcs ?? {}).length)
    .filter((ch) => !registry.abilities.has(ch.alias)).length;

  console.log(`\npatch ${dataset.patch}\n`);
  console.log(`  items    ${String(c.items.modeled).padStart(3)}/${c.items.withPassive}  (${pct(c.items.modeled, c.items.withPassive)}%)`);
  console.log(`  runes    ${String(c.runes.modeled).padStart(3)}/${c.runes.total}  (${pct(c.runes.modeled, c.runes.total)}%)`);
  console.log(`  champs   ${String(c.champions.modeled).padStart(3)}/${c.champions.total}  (${pct(c.champions.modeled, c.champions.total)}%)`);
  console.log(`  passives remaining: ${passiveGap}`);
  console.log(`  multi-calc abilities remaining: ${multiCalc}`);
  console.log(`  spec drift warnings: ${c.warnings.length}\n`);
}

if (isMain(import.meta.url)) {
  const [what, off, n] = process.argv.slice(2);
  const offset = Number(off ?? 0) || 0;
  const count = Number(n ?? 0) || undefined;
  const fns = { passives, items, runes, abilities, progress };
  const fn = fns[what];
  if (!fn) {
    console.log('usage: node tools/scaffold.js <passives|items|runes|abilities|progress> [offset] [count]');
    process.exit(1);
  }
  count === undefined ? fn(offset) : fn(offset, count);
}
