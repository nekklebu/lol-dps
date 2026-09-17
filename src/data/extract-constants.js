import { getJSON } from './fetch.js';
import { CDRAGON } from './sources.js';
import { f32 } from './util.js';

const mapUrl = (p, map = 11) =>
  `${CDRAGON}/${p}/game/data/maps/shipping/map${map}/map${map}.bin.json`;

/**
 * Global gameplay constants live in the *map* data, not the champion data:
 * vamp ratios, tenacity, the ability haste cap.
 *
 * `BonusCriticalDamage` is extracted and deliberately not applied to critical
 * strikes. It looked like the reduction that turns a champion's 200% record
 * into the familiar 175%, and the engine used it that way until a practice-tool
 * measurement showed crits land at the full 200%. What it actually governs is
 * not established, so it is carried and left alone rather than given a plausible
 * job.
 */
export async function extractConstants(patch, map = 11) {
  const bin = await getJSON(mapUrl(patch.cdragon, map), { label: `map${map}` });
  const merged = {};
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    for (const [k, v] of Object.entries(n)) {
      if (k === 'mConstants' && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [ck, cv] of Object.entries(v)) {
          const val = cv && typeof cv === 'object' ? cv.mValue : cv;
          if (val !== undefined && merged[ck] === undefined) merged[ck] = f32(val);
        }
      }
      walk(v);
    }
  };
  walk(bin);
  return merged;
}

/** The subset the damage engine depends on, with documented fallbacks. */
export function gameplayConstants(all = {}) {
  return {
    // Fraction by which a champion's innate crit *bonus* is reduced on this map.
    bonusCriticalDamage: all.BonusCriticalDamage ?? 0.25,
    omnivampRatio: all.ov_OmnivampRatio ?? 1,
    omnivampModifiedRatio: all.ov_OmnivampModifiedRatio ?? 0.333,
    omnivampModifiedTags: all.ov_OmnivampModifiedDamageTags ?? ['AOE', 'Pet', 'DoT'],
    omnivampModifiedUnits: all.ov_OmnivampModifiedUnitTags ?? ['Minion', 'Monster'],
    physicalVampRatio: all.pv_PhysicalVampRatio ?? 1,
    physicalVampModifiedRatio: all.pv_PhysicalVampModifiedRatio ?? 0.33,
    spellVampRatio: all.sv_SpellRatio ?? 1,
    spellVampModifiedRatio: all.sv_SpellVampModifiedRatio ?? 0.333,
    spellVampModifiedTags: all.sv_SpellVampModifiedDamageTags ?? ['AOE', 'Pet', 'DoT'],
    raw: all,
  };
}
