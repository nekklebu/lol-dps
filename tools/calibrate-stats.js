/**
 * Derives Riot's internal `mStat` enum empirically instead of hardcoding a guess.
 *
 * Formula nodes reference stats numerically (`mStat: 2`), but the DataValue they
 * multiply is human-named by Riot's designers ("tADRatio", "APRatio",
 * "BonusHealthRatio"). Tallying names per enum value across every ability in the
 * game makes the mapping unambiguous.
 */
import { fetchAllBins } from './fetch-all-bins.js';
import { isMain } from '../src/data/is-main.js';

const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return; }
  visit(node);
  for (const v of Object.values(node)) walk(v, visit);
};

const nameOf = (part) => {
  if (!part || typeof part !== 'object') return null;
  if (part.mDataValue) return part.mDataValue;
  if (part.mSubpart) return nameOf(part.mSubpart);
  return null;
};

export async function calibrate(patchArg) {
  const { bins } = await fetchAllBins(patchArg);
  const tally = new Map();       // mStat -> Map(name -> count)
  const formulaTypes = new Map(); // __type -> count
  const statFormula = new Map();  // mStatFormula -> count

  for (const { bin } of bins) {
    if (!bin) continue;
    walk(bin, (n) => {
      if (n.__type) formulaTypes.set(n.__type, (formulaTypes.get(n.__type) || 0) + 1);
      if (n.mStat !== undefined) {
        const k = n.mStat;
        if (!tally.has(k)) tally.set(k, new Map());
        const m = tally.get(k);
        const nm = nameOf(n) || `<coef:${n.mCoefficient}>`;
        m.set(nm, (m.get(nm) || 0) + 1);
        const sf = n.mStatFormula === undefined ? '<default>' : n.mStatFormula;
        statFormula.set(sf, (statFormula.get(sf) || 0) + 1);
      }
    });
  }
  return { tally, formulaTypes, statFormula };
}

if (isMain(import.meta.url)) {
  const { tally, formulaTypes, statFormula } = await calibrate(process.argv[2]);
  console.log('=== mStat -> top DataValue names ===');
  for (const k of [...tally.keys()].sort((a, b) => a - b)) {
    const top = [...tally.get(k)].sort((a, b) => b[1] - a[1]).slice(0, 7);
    const total = [...tally.get(k).values()].reduce((a, b) => a + b, 0);
    console.log(`mStat ${String(k).padStart(2)} (n=${total}): ` +
      top.map(([n, c]) => `${n}(${c})`).join(', '));
  }
  console.log('\n=== mStatFormula distribution ===');
  for (const [k, v] of [...statFormula].sort((a, b) => b[1] - a[1])) console.log(` ${k}: ${v}`);
  console.log('\n=== calculation node types ===');
  for (const [k, v] of [...formulaTypes].sort((a, b) => b[1] - a[1])) {
    if (/Calculation|GameCalc/.test(k)) console.log(` ${k}: ${v}`);
  }
}
