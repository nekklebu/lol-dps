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

  /**
   * Roughly when a champion reaches a given level, in minutes.
   *
   * Needed only by time-scaling runes -- Gathering Storm reads the clock rather
   * than the level, so with no game time it granted nothing at all and a rune
   * whose entire purpose is late-game scaling scored zero at level 18. Riot
   * publishes no levelling pace, so this is an assumption: level 1 at minute 0
   * and level 18 around minute 30, linear between. Override with
   * `config.gameMinutes` for a specific point in a game.
   */
  minutesAtLevel: (level) => Math.max(0, ((level - 1) / 17) * 30),

  /** Resistance -> damage multiplier, including the negative-resistance branch. */
  resistMultiplier: (r) => (r >= 0 ? 100 / (100 + r) : 2 - 100 / (100 - r)),
};

export const DAMAGE_TYPES = ['physical', 'magic', 'true'];
