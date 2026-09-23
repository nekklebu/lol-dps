import { mkdir, copyFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { isMain } from '../src/data/is-main.js';

/**
 * Stage the browser build of the UI.
 *
 * The page runs the project's own engine unchanged -- the same modules the CLI
 * imports -- so there is nothing to port and nothing to keep in sync. Staging is
 * only a copy: the engine graph carries no `node:` imports and the dataset now
 * carries its own item exclusions, so everything under `src/engine`,
 * `src/content`, `src/analysis`, the page's own `src/ui` and the four pure
 * files in `src/data` runs in a worker (or the page) as-is.
 *
 * Run it after `npm run data` to publish a page on a new patch.
 */
const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/** Directories copied wholesale; each is plain JavaScript with no Node imports. */
const TREES = ['src/engine', 'src/content', 'src/analysis', 'src/ui'];

/** `src/data` also holds the dataset builder, which is Node-only, so name these. */
const FILES = ['src/data/calc.js', 'src/data/items-view.js',
  'src/data/stat-enum.js', 'src/data/util.js'];

async function copyTree(from, to) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) await copyTree(src, dst);
    else if (entry.name.endsWith('.js')) await copyFile(src, dst);
  }
}

export async function buildUI(outDir, { patch } = {}) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  for (const page of ['index.html', 'worker.js']) {
    await copyFile(join(ROOT, 'ui', page), join(outDir, page));
  }
  for (const tree of TREES) await copyTree(join(ROOT, tree), join(outDir, tree));
  for (const file of FILES) {
    const dst = join(outDir, file);
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(join(ROOT, file), dst);
  }

  const built = (await readdir(join(ROOT, 'data/patch')))
    .filter((f) => f.endsWith('.json'))
    .sort();
  const pick = patch ? `${patch}.json` : built.at(-1);
  if (!pick) throw new Error('No dataset found. Run "npm run data" first.');
  await copyFile(join(ROOT, 'data/patch', pick), join(outDir, 'dataset.json'));
  return { outDir, patch: pick.replace('.json', '') };
}

if (isMain(import.meta.url)) {
  const out = process.argv[2] ?? join(ROOT, 'dist/ui');
  const res = await buildUI(out, { patch: process.argv[3] });
  console.log(`UI staged for patch ${res.patch} in ${res.outDir}`);
  console.log('Publish index.html with every other file alongside it.');
}
