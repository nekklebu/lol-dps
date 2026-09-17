import { pathToFileURL } from 'node:url';

/**
 * True when `moduleUrl` is the entry point Node was invoked with.
 *
 * Kept apart from `util.js` because it is the one thing in there that needs
 * Node. `util.js` is imported by `calc.js`, which the whole formula evaluator
 * sits on, so a `node:url` import there put Node on the runtime path of an
 * engine that is otherwise plain JavaScript.
 */
export const isMain = (moduleUrl) =>
  !!process.argv[1] && moduleUrl === pathToFileURL(process.argv[1]).href;
