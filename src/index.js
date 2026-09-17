import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Registry } from './content/registry.js';
import { Unit } from './engine/unit.js';
import { Target } from './engine/target.js';
import { Simulation, simulate } from './engine/sim.js';
import { Stats } from './engine/stats.js';
import { computeDamage, expectedDamage, resolveResist } from './engine/damage.js';
import { buildDataset } from './data/build-dataset.js';

const PATCH_DIR = new URL('../data/patch/', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/, '$1');

/**
 * Load a built dataset. With no argument, uses the newest one on disk; pass a
 * patch string to pin. Build one first with `npm run data`.
 */
export async function loadDataset(patch) {
  let files;
  try {
    files = (await readdir(PATCH_DIR)).filter((f) => f.endsWith('.json'));
  } catch {
    throw new Error('No dataset found. Run "npm run data" to build one.');
  }
  if (!files.length) throw new Error('No dataset found. Run "npm run data" to build one.');

  const pick = patch
    ? files.find((f) => f === `${patch}.json` || f.startsWith(`${patch}.`))
    : files.sort(comparePatch).at(-1);
  if (!pick) throw new Error(`No dataset for patch "${patch}". Have: ${files.join(', ')}`);

  return JSON.parse(await readFile(join(PATCH_DIR, pick), 'utf8'));
}

const comparePatch = (a, b) => {
  const pa = a.replace('.json', '').split('.').map(Number);
  const pb = b.replace('.json', '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
};

/** One-call setup: dataset + registry. */
export async function createEngine(patch) {
  const dataset = await loadDataset(patch);
  const registry = new Registry(dataset);
  return {
    dataset,
    registry,
    patch: dataset.patch,
    build: (opts) => new Unit({ dataset, registry, ...opts }),
    target: (opts) => new Target({ constants: dataset.constants, ...opts }),
    simulate: (opts) => simulate(opts),
    coverage: () => registry.coverage(),
  };
}

export {
  Registry, Unit, Target, Simulation, Stats, simulate,
  computeDamage, expectedDamage, resolveResist, buildDataset,
};
