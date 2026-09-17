import { ITEM_SPECS as CORE, UNMODELABLE_ITEMS as CORE_UM } from './core.js';
import { ITEM_SPECS as EXTENDED, UNMODELABLE_ITEMS as EXT_UM } from './extended.js';
import { ITEM_SPECS as AURAS, UNMODELABLE_ITEMS as AURA_UM } from './auras.js';
import { ITEM_SPECS as SUPPORT, UNMODELABLE_ITEMS as SUP_UM } from './support.js';
import { ITEM_SPECS as COMPONENTS, UNMODELABLE_ITEMS as COMP_UM } from './components.js';
import { ITEM_SPECS as DERIVED, UNMODELABLE_ITEMS as DER_UM } from './derived.js';

/**
 * Item specs, concatenated. The registry keys by item id, so a later entry
 * supersedes an earlier one for the same item -- `derived.js` is last because
 * its specs read Riot's own formula ASTs and replace the earlier stubs that
 * modelled those items as stats-only.
 */
export const ITEM_SPECS = [
  ...CORE, ...EXTENDED, ...AURAS, ...SUPPORT, ...COMPONENTS, ...DERIVED,
];
export const UNMODELABLE_ITEMS = [
  ...CORE_UM, ...EXT_UM, ...AURA_UM, ...SUP_UM, ...COMP_UM, ...DER_UM,
];
