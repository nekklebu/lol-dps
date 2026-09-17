/**
 * Determines how Riot's per-rank arrays are indexed, by testing every champion's
 * spell cooldown and mana cost in the raw bin against Data Dragon's rendered
 * "10/9/8/7/6" burn strings -- ~850 independent ground-truth comparisons.
 */
import { fetchAllBins } from './fetch-all-bins.js';
import { getJSON, resolvePatch, pool } from '../src/data/fetch.js';
import { ddragon } from '../src/data/sources.js';
import { f32 } from '../src/data/util.js';

const patch = await resolvePatch();
const { bins } = await fetchAllBins();
const index = await getJSON(ddragon.championIndex(patch.ddragon));
const names = Object.keys(index.data);

const dd = await pool(names, 12, async (n) =>
  (await getJSON(ddragon.champion(patch.ddragon, n))).data[n]);
const byAlias = new Map(dd.map((c) => [c.id.toLowerCase(), c]));

const burn = (s) => s.split('/').map(Number);
const close = (a, b) => Math.abs(a - b) < 0.01;

// length -> { offset -> hits }
const results = new Map();
let compared = 0;

for (const { alias, bin } of bins) {
  const champ = byAlias.get(alias);
  if (!champ || !bin) continue;
  // Order spells by the bin's own spell slots via ddragon spell ids.
  const spellObjs = Object.entries(bin)
    .filter(([, o]) => o?.mSpell)
    .map(([k, o]) => [k.split('/').pop().toLowerCase(), o.mSpell]);
  const spellMap = new Map(spellObjs);

  for (const s of champ.spells) {
    const m = spellMap.get(s.id.toLowerCase());
    if (!m) continue;
    for (const [field, truthStr] of [['cooldownTime', s.cooldownBurn], ['mana', s.costBurn]]) {
      const arr = m[field];
      if (!Array.isArray(arr) || !truthStr || truthStr === '0') continue;
      const truth = burn(truthStr);
      if (truth.length !== s.maxrank || truth.some(Number.isNaN)) continue;
      compared++;
      const key = `${field}:len${arr.length}`;
      if (!results.has(key)) results.set(key, new Map());
      const bucket = results.get(key);
      for (const off of [0, 1]) {
        const ok = truth.every((t, i) => close(f32(arr[i + off]), t));
        if (ok) bucket.set(off, (bucket.get(off) || 0) + 1);
      }
      bucket.set('n', (bucket.get('n') || 0) + 1);
    }
  }
}

console.log(`compared ${compared} spell/field pairs across ${byAlias.size} champions\n`);
for (const [key, b] of [...results].sort()) {
  const n = b.get('n');
  console.log(`${key.padEnd(24)} n=${String(n).padEnd(5)} offset0=${b.get(0) || 0}  offset1=${b.get(1) || 0}`);
}
