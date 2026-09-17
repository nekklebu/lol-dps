import { ITEM_SPECS as CORE, UNMODELABLE_ITEMS as CORE_UM } from './core.js';
import { ITEM_SPECS as EXTENDED, UNMODELABLE_ITEMS as EXT_UM } from './extended.js';
import { ITEM_SPECS as AURAS, UNMODELABLE_ITEMS as AURA_UM } from './auras.js';
import { ITEM_SPECS as SUPPORT, UNMODELABLE_ITEMS as SUP_UM } from './support.js';
import { ITEM_SPECS as COMPONENTS, UNMODELABLE_ITEMS as COMP_UM } from './components.js';

/** Item specs are authored across several files and concatenated here. */
export const ITEM_SPECS = [
  ...CORE, ...EXTENDED, ...AURAS, ...SUPPORT, ...COMPONENTS,
];
export const UNMODELABLE_ITEMS = [
  ...CORE_UM, ...EXT_UM, ...AURA_UM, ...SUP_UM, ...COMP_UM,
];
