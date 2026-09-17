/** Print one real example of every calculation node type, to pin down field names. */
import { fetchAllBins } from './fetch-all-bins.js';
const { bins } = await fetchAllBins();
const seen = new Map();
const walk = (node, ctx) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, ctx));
  if (node.__type && /Calculation|GameCalc/.test(node.__type) && !seen.has(node.__type)) {
    seen.set(node.__type, { ctx, json: JSON.stringify(node, null, 1) });
  }
  for (const v of Object.values(node)) walk(v, ctx);
};
for (const { alias, bin } of bins) {
  if (!bin) continue;
  for (const [k, o] of Object.entries(bin)) {
    if (o?.mSpell?.mSpellCalculations) walk(o.mSpell.mSpellCalculations, `${alias}.${k.split('/').pop()}`);
  }
}
for (const [t, { ctx, json }] of [...seen].sort()) {
  console.log(`### ${t}   [${ctx}]`);
  console.log(json.length > 700 ? json.slice(0, 700) + ' ...' : json);
  console.log();
}
