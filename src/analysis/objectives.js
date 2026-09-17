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
    label: 'potential damage',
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
