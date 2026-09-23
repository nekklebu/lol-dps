import { ABILITY_SPECS as CORE } from './core.js';
import { PASSIVE_SPECS } from './passives.js';
import { MULTICALC_SPECS } from './multicalc.js';
import { MULTICALC2_SPECS } from './multicalc2.js';
import { KIT_SPECS } from './kits.js';
import { DAMAGE_PASSIVE_SPECS } from './passives-damage.js';

/**
 * Ability specs are authored across several files (core kits, passives) and
 * merged per champion here, so a champion can gain a passive spec without
 * having to also have a full Q/W/E/R spec written in the same place.
 */
function merge(...sources) {
  const byChampion = new Map();
  for (const list of sources) {
    for (const spec of list) {
      const existing = byChampion.get(spec.champion);
      if (!existing) { byChampion.set(spec.champion, { ...spec }); continue; }
      existing.abilities = { ...existing.abilities, ...spec.abilities };
    }
  }
  return [...byChampion.values()];
}

export const ABILITY_SPECS = merge(CORE, PASSIVE_SPECS, MULTICALC_SPECS, MULTICALC2_SPECS, KIT_SPECS, DAMAGE_PASSIVE_SPECS);
