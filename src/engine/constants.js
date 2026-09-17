/**
 * Engine-side constants that are NOT present in Riot's shipped data and
 * therefore cannot be auto-derived. Every entry here is an explicit assumption;
 * `lol-dps coverage` lists them so they stay auditable rather than invisible.
 *
 * Anything derivable from data lives in the dataset's `constants` block instead
 * (see src/data/extract-constants.js) and refreshes itself every patch.
 */
export const ENGINE_ASSUMPTIONS = {
  /**
   * Lethality converts to flat armour penetration 1:1 at all levels. The old
   * level-scaling form (0.6 + 0.4 * level/18) was removed years ago, and no
   * conversion constant ships in the map, item or champion data.
   */
  lethalityToFlatPen: 1,

  /** Attack speed is hard-clamped by the game engine. */
  attackSpeedCap: 2.5,
  attackSpeedFloor: 0.2,

  /** Riot's per-level stat growth curve, identical for every stat and champion. */
  growthCurve: (level) => (level - 1) * (0.7025 + 0.0175 * (level - 1)),

  /** Ability haste -> cooldown multiplier. */
  hasteToCdMult: (haste) => 100 / (100 + haste),

  /** Resistance -> damage multiplier, including the negative-resistance branch. */
  resistMultiplier: (r) => (r >= 0 ? 100 / (100 + r) : 2 - 100 / (100 - r)),
};

export const DAMAGE_TYPES = ['physical', 'magic', 'true'];
