import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { versionsUrl, toCdragonPatch } from './sources.js';

const CACHE_ROOT = new URL('../../data/cache/', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/, '$1'); // node URL pathname on win32 -> "/C:/..."

const keyFor = (url) => createHash('sha1').update(url).digest('hex').slice(0, 16);

/**
 * Fetch JSON with an on-disk cache keyed by URL hash.
 *
 * Upstream data for a *released* patch is immutable, so a cache hit is always
 * correct once written. `latest` is the exception and is why `resolvePatch()`
 * pins to a concrete version before anything else is fetched.
 */
export async function getJSON(url, { force = false, label = url } = {}) {
  const path = join(CACHE_ROOT, `${keyFor(url)}.json`);
  if (!force) {
    try {
      await stat(path);
      return JSON.parse(await readFile(path, 'utf8'));
    } catch { /* cache miss */ }
  }
  const res = await fetch(url, {
    headers: { 'user-agent': 'lol-dps/0.1 (+local simulation tool)' },
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} fetching ${label}`);
    err.status = res.status;
    err.url = url;
    throw err;
  }
  const json = await res.json();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(json));
  return json;
}

/** Like getJSON but returns `null` on 404 instead of throwing. */
export async function tryJSON(url, opts) {
  try {
    return await getJSON(url, opts);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/**
 * Pin to a concrete patch. Pass an explicit version to reproduce an old run;
 * omit it to take whatever Riot currently ships.
 */
export async function resolvePatch(requested) {
  const versions = await getJSON(versionsUrl(), { force: !requested });
  if (!requested || requested === 'latest') {
    return { ddragon: versions[0], cdragon: toCdragonPatch(versions[0]) };
  }
  const exact = versions.find((v) => v === requested || toCdragonPatch(v) === requested);
  if (!exact) throw new Error(`Unknown patch "${requested}". Latest is ${versions[0]}.`);
  return { ddragon: exact, cdragon: toCdragonPatch(exact) };
}

/** Bounded-concurrency map; upstream will rate-limit an unbounded fan-out. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}
