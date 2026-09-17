import { pathToFileURL } from 'node:url';

/** True when `moduleUrl` is the entry point Node was invoked with. */
export const isMain = (moduleUrl) =>
  !!process.argv[1] && moduleUrl === pathToFileURL(process.argv[1]).href;

export const round = (n, d = 2) => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/** Riot stores floats as float32; 0.30000001192092896 should read as 0.3. */
export const f32 = (n) => (typeof n === 'number' ? Math.round(n * 1e6) / 1e6 : n);
