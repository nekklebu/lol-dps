/** Resolve the mStatFormula enum (base/bonus/total) by correlating with DataValue naming. */
import { fetchAllBins } from './fetch-all-bins.js';
const { bins } = await fetchAllBins();
const tally = new Map(); // formula -> Map(bucket -> count)
const bucketOf = (n) => {
  if (/^bonus/i.test(n)) return 'Bonus*';
  if (/^t[A-Z]/.test(n) || /^total/i.test(n)) return 'total*';
  if (/^base/i.test(n)) return 'base*';
  return 'other';
};
const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, fn));
  fn(node);
  for (const v of Object.values(node)) walk(v, fn);
};
const examples = new Map();
for (const { alias, bin } of bins) {
  if (!bin) continue;
  walk(bin, (n) => {
    if (n.mStat === undefined && n.mStatFormula === undefined) return;
    if (!n.mDataValue) return;
    const f = n.mStatFormula ?? '<default>';
    const b = bucketOf(n.mDataValue);
    if (!tally.has(f)) tally.set(f, new Map());
    const m = tally.get(f);
    m.set(b, (m.get(b) || 0) + 1);
    const ek = `${f}|${b}`;
    if (!examples.has(ek)) examples.set(ek, `${alias}: ${n.mDataValue} (mStat ${n.mStat ?? 0})`);
  });
}
for (const [f, m] of [...tally].sort()) {
  console.log(`mStatFormula ${f}:`, [...m].sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k}=${v}`).join('  '));
  for (const [k] of m) console.log(`    e.g. ${k} -> ${examples.get(`${f}|${k}`)}`);
}
