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
   * per-build choice Riot does not publish -- AD Yunara maxes Q, AP Yunara
   * maxes W -- so with no `maxOrder` the remaining points are spread as evenly
   * as the rules allow. That understates a maxed ability and overstates the
   * other two.
   *
   * Given a `maxOrder` such as 'wqe', points are spent the way the game spends
   * them: one point in each basic ability over levels 1-3 (in max order), then
   * every point into the first ability in the order that can still take one.
   * A basic ability cannot pass rank ceil(level / 2) -- rank 5 needs level 9 --
   * which is why a Q max still puts levels 8 and 10 into the second ability.
   *
   * Elise, Karma and Nidalee have a four-rank ultimate that they start the
   * game with: rank 1 at level 1, on top of the level's point, then 6, 11 and
   * 16 as usual. Pass `ultimateAtOne` for them. Without it Elise could not
   * take Spider Form before six, and every spider figure read one rank low.
   *
   * Before this, every champion had rank 5 abilities at level 1.
   */
  ranksAtLevel: (level, maxOrder = null, {
    ultimateAtOne = false,
    /** Ranks a basic ability has: 5, or 6 for Jayce and Udyr. */
    basicMax = 5,
    /** Ranks the ultimate has: 3, 4 for those who start with it, 1 for Jayce, 6 for Udyr. */
    ultimateRanks = 3,
  } = {}) => {
    const lvl = Math.max(1, Math.min(18, level));
    /*
     * Two kits break the usual shape. Jayce's transform has one rank and is his
     * from level one, so every point goes into six-rank Q, W and E. Udyr has
     * no ultimate: his R is a fourth basic stance, six ranks like the others,
     * with no level-six lock.
     */
    const ultBasic = ultimateRanks >= basicMax && basicMax > 5;
    const ultFree = ultimateRanks <= 1;
    const spent = ultBasic || ultFree ? 0 : [16, 11, 6].filter((n) => lvl >= n).length;
    const r = ultBasic ? 0 : ultFree ? 1 : spent + (ultimateAtOne ? 1 : 0);
    const slots = ultBasic ? ['q', 'w', 'e', 'r'] : ['q', 'w', 'e'];
    const order = normalizeMaxOrder(maxOrder);
    const basics = { q: 0, w: 0, e: 0, r };
    if (order) {
      const ordered = ultBasic ? [...order, 'r'] : order;
      for (let at = 1; at <= lvl; at++) {
        if (!ultBasic && !ultFree && (at === 6 || at === 11 || at === 16)) continue;
        const cap = Math.ceil(at / 2);
        const slot = ordered.find((s) => basics[s] === 0)
          ?? ordered.find((s) => basics[s] < Math.min(basicMax, cap));
        if (slot) basics[slot] += 1;
      }
      return basics;
    }
    let points = lvl - spent;
    let i = 0;
    const total = () => slots.reduce((n, s) => n + basics[s], 0);
    while (points > 0 && total() < basicMax * slots.length) {
      const slot = slots[i % slots.length];
      if (basics[slot] < basicMax) { basics[slot] += 1; points -= 1; }
      i += 1;
    }
    return basics;
  },

  /** Resistance -> damage multiplier, including the negative-resistance branch. */
  resistMultiplier: (r) => (r >= 0 ? 100 / (100 + r) : 2 - 100 / (100 - r)),
};

/**
 * A basic-ability max order as an array of slots, or null for none.
 *
 * Accepts 'wqe', 'W>Q>E', 'w,q,e' or just 'wq' (the missing ability goes
 * last). Anything else -- a repeated slot, R, a stray letter -- throws, since a
 * silently ignored order would report numbers for a build nobody asked for.
 */
export function normalizeMaxOrder(order) {
  if (order == null || order === '') return null;
  const raw = Array.isArray(order) ? order.join('') : String(order);
  const slots = raw.toLowerCase().replace(/[\s,>\/-]/g, '').split('');
  if (!slots.length) return null;
  if (slots.some((s) => !'qwe'.includes(s)) || new Set(slots).size !== slots.length) {
    throw new Error(`Invalid max order "${order}": use the letters q, w and e once each, e.g. "qwe" or "wqe"`);
  }
  return [...slots, ...['q', 'w', 'e'].filter((s) => !slots.includes(s))];
}

export const DAMAGE_TYPES = ['physical', 'magic', 'true'];
