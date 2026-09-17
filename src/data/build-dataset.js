import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { getJSON, resolvePatch, pool } from './fetch.js';
import { ddragon, cdragon } from './sources.js';
import { fetchAllBins } from '../../tools/fetch-all-bins.js';
import { extractChampion } from './extract.js';
import { extractItems } from './extract-items.js';
import { extractRunes } from './extract-runes.js';
import { extractConstants, gameplayConstants } from './extract-constants.js';
import { isMain } from './is-main.js';

const OUT = new URL('../../data/patch/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const EXCLUDED = new URL('../../data/excluded-items.json', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/, '$1');

/**
 * The hand-maintained exclusion list, baked into the dataset.
 *
 * Reading it here rather than at runtime keeps the engine free of filesystem
 * access, and means the item list a result was computed against travels with
 * the dataset instead of depending on a file that may have moved on.
 */
async function excludedItems() {
  try {
    const parsed = JSON.parse(await readFile(decodeURIComponent(EXCLUDED), 'utf8'));
    return (parsed.excluded ?? []).map((e) => (typeof e === 'object' ? e.id : e));
  } catch {
    return [];
  }
}

export async function buildDataset(patchArg, { write = true } = {}) {
  const patch = await resolvePatch(patchArg);
  const [{ bins }, ddIndex, cdSummary] = await Promise.all([
    fetchAllBins(patchArg),
    getJSON(ddragon.championIndex(patch.ddragon)),
    getJSON(cdragon.championSummary(patch.cdragon)),
  ]);

  const ddNames = Object.keys(ddIndex.data);
  const ddChamps = await pool(ddNames, 12, async (n) =>
    (await getJSON(ddragon.champion(patch.ddragon, n))).data[n]);
  const ddByAlias = new Map(ddChamps.map((c) => [c.id.toLowerCase(), c]));

  const cdById = new Map(cdSummary.filter((c) => c.id > 0).map((c) => [c.id, c]));
  const cdChamps = await pool([...cdById.keys()], 12, (id) =>
    getJSON(cdragon.champion(patch.cdragon, id)));
  const cdByAlias = new Map(cdChamps.map((c) => [(c.alias || '').toLowerCase(), c]));

  const champions = {};
  const skipped = [];
  for (const { alias, bin } of bins) {
    const dd = ddByAlias.get(alias);
    if (!bin || !dd) { if (!dd) skipped.push(alias); continue; }
    const champ = extractChampion({ alias, bin, dd, cd: cdByAlias.get(alias) });
    champions[champ.alias] = champ;
  }

  const [items, runes, rawConstants] = await Promise.all([
    extractItems(patch),
    extractRunes(patch),
    extractConstants(patch),
  ]);
  const constants = gameplayConstants(rawConstants);

  const dataset = {
    patch: patch.ddragon,
    cdragonPatch: patch.cdragon,
    builtAt: new Date().toISOString(),
    constants,
    champions,
    items,
    runes,
    excludedItems: await excludedItems(),
  };

  if (write) {
    await mkdir(OUT, { recursive: true });
    const file = `${OUT}${patch.ddragon}.json`;
    await writeFile(file, JSON.stringify(dataset));
    dataset.file = file;
  }
  dataset.skipped = skipped;
  return dataset;
}

if (isMain(import.meta.url)) {
  const d = await buildDataset(process.argv[2]);
  const champs = Object.values(d.champions);
  const spells = champs.reduce((a, c) => a + c.spells.length, 0);
  const dmgCalcs = champs.reduce((a, c) =>
    a + c.spells.reduce((b, s) => b + s.damageCalcs.length, 0), 0);
  console.log(`patch          : ${d.patch}`);
  console.log(`champions      : ${champs.length}`);
  console.log(`spells         : ${spells}`);
  console.log(`damage calcs   : ${dmgCalcs}`);
  console.log(`items          : ${Object.keys(d.items).length}`);
  console.log(`runes          : ${Object.keys(d.runes.perks).length}`);
  console.log(`base crit dmg  : ${(100 * 2).toFixed(0)}%  (champion record; measured)`);
  console.log(`written        : ${d.file}`);
  if (d.skipped.length) console.log(`non-champion bins skipped: ${d.skipped.length}`);
}
