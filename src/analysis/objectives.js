/**
 * Build objectives, in their own module so both the item search and the rune
 * page builder can score against them without importing each other.
 */

/**
 * Objectives map a build's metrics to a single score. Values are normalised
 * against the baseline build so that damage (thousands) and survivability
 * (thousands) combine on comparable scales.
 */
export const OBJECTIVES = {
  damage: {
    label: 'damage ceiling at this champion\u2019s attack uptime',
    /*
     * Not `potentialDps`. That is the pure ceiling -- nothing lost, so ten
     * unbroken seconds of auto-attacks for everyone -- and at full uptime
     * attack damage wins for every champion in the game. Optimising it returned
     * the same six items for twenty champions sampled, Veigar and Karthus
     * included, because it was answering "who can build the best auto-attack"
     * rather than "what is this kit's ceiling".
     *
     * `effectiveDps` is that ceiling measured at the rate the champion really
     * attacks. Both are reported; only this one is worth searching on.
     */
    score: (m) => m.effectiveDps,
  },
  carry: {
    label: 'damage on the priority target at this champion’s attack uptime',
    /*
     * The same measure as `damage` on one enemy: no area damage, no cleave
     * credited to enemies beside the target. `damage` counts a hydra's
     * cleave on two more enemies on every attack, which is what put Gwen in
     * hydras when the build that kills the carry fastest is ability power.
     */
    score: (m) => m.effectiveSingleTargetDps,
  },
  ceiling: {
    label: 'pure potential damage, nothing lost',
    score: (m) => m.potentialDps,
  },
  dps: {
    label: 'realised DPS',
    score: (m) => m.realisedDps,
  },
  burst: {
    label: 'burst damage',
    score: (m) => m.burstDamage,
  },
  survivability: {
    label: 'survivability',
    score: (m) => m.survivability.effectiveDamageAbsorbed,
  },
  balanced: {
    label: 'balanced damage and survivability',
    score: (m, base) => {
      // Geometric mean of the two ratios: a build must improve both to win,
      // which is what "balanced" should mean. An arithmetic mean would let a
      // pure-damage build with zero defence take the top spot.
      // Scores the *realised* number: "balanced" is a practical objective, and
      // attack uptime only shapes realised damage (potential stays a ceiling).
      const d = m.realisedDps / Math.max(1, base.realisedDps);
      const s = m.survivability.effectiveDamageAbsorbed
        / Math.max(1, base.survivability.effectiveDamageAbsorbed);
      return Math.sqrt(Math.max(0, d) * Math.max(0, s));
    },
  },
  efficiency: {
    label: 'damage per gold',
    score: (m) => m.potentialPerGold,
  },
};
