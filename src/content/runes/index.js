import { RUNE_SPECS as CORE } from './core.js';
import { RUNE_SPECS as EXTENDED, UNMODELABLE_RUNES } from './extended.js';

/** Rune specs are authored across several files and concatenated here. */
export const RUNE_SPECS = [...CORE, ...EXTENDED];
export { UNMODELABLE_RUNES };
