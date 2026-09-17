/** Show which champion/spell/DataValue uses a given mStat, to identify the enum value. */
import { fetchAllBins } from './fetch-all-bins.js';
import { isMain } from '../src/data/is-main.js';

const targets = new Set(process.argv.slice(3).map(Number));
const { bins } = await fetchAllBins(process.argv[2] === '-' ? undefined : process.argv[2]);

const hits = [];
for (const { alias, bin } of bins) {
  if (!bin) continue;
  for (const [key, obj] of Object.entries(bin)) {
    const calcs = obj?.mSpell?.mSpellCalculations;
    if (!calcs) continue;
    const dv = Object.fromEntries((obj.mSpell.DataValues || []).map((d) => [d.name, d.values]));
    const stack = [[null, calcs]];
    const seen = new Set();
    const walk = (calcName, node) => {
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) return node.forEach((n) => walk(calcName, n));
      const s = node.mStat === undefined ? 0 : node.mStat;
      if (node.mStat !== undefined && targets.has(s)) {
        hits.push({
          alias, spell: key.split('/').pop(), calc: calcName, stat: s,
          formula: node.mStatFormula ?? '<def>',
          dataValue: node.mDataValue ?? null,
          coef: node.mCoefficient ?? null,
          vals: node.mDataValue ? (dv[node.mDataValue] || []).slice(0, 3) : null,
        });
      }
      for (const v of Object.values(node)) walk(calcName, v);
    };
    for (const [cn, c] of Object.entries(calcs)) walk(cn, c);
  }
}
for (const h of hits.slice(0, 40)) {
  console.log(`stat ${h.stat} f=${h.formula} | ${h.alias}.${h.spell}.${h.calc} | dv=${h.dataValue} coef=${h.coef} vals=${JSON.stringify(h.vals)}`);
}
console.log(`total hits: ${hits.length}`);
