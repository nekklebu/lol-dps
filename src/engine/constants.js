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

  /**
   * Attack speed is hard-clamped by the game engine: 3.003 (one attack per
   * 0.333s) since patch 25.S1.3, 2.5 before that. Kits that raise their own cap
   * are listed in `content/attack-speed-caps.js`.
   */
  attackSpeedCap: 3.003,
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

  /**
   * Attacks needed to charge an Energized proc.
   *
   * Energized runs on a stack system -- Statikk Shiv grants nine bonus stacks
   * per attack, implying a threshold -- but neither the threshold nor the base
   * rate appears anywhere in the item data, so this is an assumption. It sets
   * how often Stormrazor, Rapid Firecannon, Statikk Shiv and Voltaic Cyclosword
   * proc, which is most of what those four items do, and it was a bare literal
   * repeated across five files. Override with `config.energizedInterval`.
   */
  energizedAttacks: 6,

  /**
   * Seconds before Press the Attack can be stacked again after it procs.
   *
   * The rune's text states the three-attack trigger and the amplification but
   * no cooldown, and read literally it fired on every third attack forever: at
   * two attacks a second that is four procs in the time the game allows one.
   * The six seconds come from the League wiki, not from Riot's data, and are
   * used only when the description does not carry a cooldown of its own.
   */
  pressTheAttackCooldown: 6,

  /**
   * Ability ranks available at a given level.
   *
   * One point per level, the ultimate at 6, 11 and 16, and five points maximum
   * in a basic ability. Which basic ability a player maxes first is a
   * per-champion choice Riot does not publish and this engine will not invent,
   * so the remaining points are spread as evenly as the rules allow. That
   * understates a maxed ability and overstates the other two; pass explicit
   * ranks when the order matters.
   *
   * Before this, every champion had rank 5 abilities at level 1.
   */
  ranksAtLevel: (level) => {
    const lvl = Math.max(1, Math.min(18, level));
    const r = [16, 11, 6].filter((n) => lvl >= n).length;
    let points = lvl - r;
    const basics = { q: 0, w: 0, e: 0, r };
    const order = ['q', 'w', 'e'];
    let i = 0;
    while (points > 0 && basics.q + basics.w + basics.e < 15) {
      const slot = order[i % order.length];
      if (basics[slot] < 5) { basics[slot] += 1; points -= 1; }
      i += 1;
    }
    return basics;
  },

  /** Resistance -> damage multiplier, including the negative-resistance branch. */
  resistMultiplier: (r) => (r >= 0 ? 100 / (100 + r) : 2 - 100 / (100 - r)),
};

export const DAMAGE_TYPES = ['physical', 'magic', 'true'];
