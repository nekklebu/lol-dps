import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { isMain } from '../src/data/is-main.js';

/**
 * Serve the comparison UI straight out of the working tree.
 *
 * Nothing is bundled or copied. `/src/...` maps to the real engine modules and
 * `/dataset.json` to the newest built patch, so the page always runs the code
 * and the data that are on disk right now -- rebuild a patch with `npm run
 * data`, reload, and the page is on it. That is the whole reason this is a
 * local server rather than a hosted snapshot: the dataset is the point, and a
 * snapshot goes stale the moment Riot ships a patch.
 *
 * Zero dependencies, same as the rest of the project.
 */
const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/** Newest built dataset, so the page follows `npm run data` without a flag. */
async function newestDataset() {
  const dir = join(ROOT, 'data/patch');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  if (!files.length) return null;
  files.sort((a, b) => {
    const pa = a.replace('.json', '').split('.').map(Number);
    const pb = b.replace('.json', '').split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
    }
    return 0;
  });
  return join(dir, files.at(-1));
}

/**
 * Map a URL to a file on disk.
 *
 * Four routes only: the page, its worker, anything under `src/`, and the newest
 * dataset. Every path is normalised and re-checked to sit inside `src/` before
 * it is read, so a request cannot climb out with `..`. The whole of `src/` is
 * reachable rather than just the modules the page imports -- it binds to
 * localhost and serves the project's own source to its own author, so narrowing
 * it further would buy nothing.
 */
async function resolve(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split('?')[0]))
    .split(String.fromCharCode(92)).join('/').replace(/^(\.\.\/)+/, '');

  if (clean === '/' || clean === '/index.html') return join(ROOT, 'ui/index.html');
  if (clean === '/worker.js') return join(ROOT, 'ui/worker.js');
  if (clean === '/dataset.json') return newestDataset();
  if (clean.startsWith('/src/')) {
    const file = join(ROOT, clean.slice(1));
    return file.startsWith(join(ROOT, 'src')) ? file : null;
  }
  return null;
}

export function serveUI({ port = 5173 } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const file = await resolve(req.url ?? '/');
      if (!file) { res.writeHead(404).end('not found'); return; }
      await stat(file);
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        // Always fresh: editing an engine file and reloading should show it.
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve_) => server.listen(port, '127.0.0.1', () => resolve_(server)));
}

if (isMain(import.meta.url)) {
  const port = Number(process.argv[2]) || 5173;
  const data = await newestDataset();
  if (!data) {
    console.error('No dataset found. Run "npm run data" first.');
    process.exit(1);
  }
  await serveUI({ port });
  console.log(`Rift Bench on http://localhost:${port}`);
  const name = data.split('/').at(-1).split(String.fromCharCode(92)).at(-1);
  console.log(`dataset: ${name}  (rebuild with "npm run data", then reload)`);
}
