/** Download + cache every champion's raw game bin for the resolved patch. */
import { resolvePatch, getJSON, tryJSON, pool } from '../src/data/fetch.js';
import { cdragon } from '../src/data/sources.js';
import { isMain } from '../src/data/is-main.js';

export async function fetchAllBins(patchArg) {
  const patch = await resolvePatch(patchArg);
  const summary = await getJSON(cdragon.championSummary(patch.cdragon));
  const champs = summary.filter((c) => c.id > 0);
  let ok = 0, miss = [];
  const bins = await pool(champs, 12, async (c) => {
    const alias = c.alias.toLowerCase();
    const bin = await tryJSON(cdragon.championBin(patch.cdragon, alias), { label: alias });
    if (bin) ok++; else miss.push(c.alias);
    return { champ: c, alias, bin };
  });
  return { patch, champs, bins, ok, miss };
}

if (isMain(import.meta.url)) {
  const r = await fetchAllBins(process.argv[2]);
  console.log(`patch ${r.patch.ddragon} | champions ${r.champs.length} | bins ok ${r.ok}`);
  if (r.miss.length) console.log('missing bins:', r.miss.join(', '));
}
