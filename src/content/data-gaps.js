/**
 * Values a calculation names that Riot's shipped data leaves out.
 *
 * Every number in the engine is meant to come from Riot's data, and this is
 * the exception list: a calculation that references a data value the record
 * does not carry evaluates as if it were zero, silently. Each entry fills one
 * such hole by hand, says why, and says where the number came from, and
 * `lol-dps verify` prints every one under its hand-entered values. An entry
 * is only applied while the value is still missing, so a patch that ships it
 * takes over without anyone having to notice.
 */
export const DATA_GAPS = [
  {
    champion: 'elise',
    slot: 'q',
    key: 'TargetMissingHPDamage',
    value: [8, 8, 8, 8, 8, 8, 8],
    reason: "Venomous Bite's missing-health percentage. `MissingHPDamage` reads it, but "
      + "the spider Q's own record is not in the data, so the bite's percent damage was 0.",
    source: 'League of Legends Wiki: 8% (+3% per 100 AP) of the target\'s missing health',
  },
  {
    champion: 'quinn',
    slot: 'p',
    key: 'HarrierCooldownMax',
    value: [7, 7, 7, 7, 7, 7, 7],
    reason: "Harrier's cooldown with no critical strike chance. The passive record carries its damage but no cooldown.",
    source: 'League of Legends Wiki: Harrier cooldown 7 - 2.56 (based on critical strike chance)',
  },
  {
    champion: 'quinn',
    slot: 'p',
    key: 'HarrierCooldownMin',
    value: [2.56, 2.56, 2.56, 2.56, 2.56, 2.56, 2.56],
    reason: "Harrier's cooldown at full critical strike chance.",
    source: 'League of Legends Wiki: Harrier cooldown 7 - 2.56 (based on critical strike chance)',
  },
  /*
   * Elise's spider abilities. Only the human spells' records are in the data,
   * so Skittering Frenzy's numbers and the spiderlings' attack rate are missing.
   */
  {
    champion: 'elise',
    slot: 'w',
    key: 'SkitteringFrenzyAS',
    value: [0.7, 0.7, 0.85, 1.0, 1.15, 1.3, 1.3],
    reason: "Skittering Frenzy's active bonus attack speed; the spider W's record is not in the data.",
    source: 'League of Legends Wiki, Elise: 70 / 85 / 100 / 115 / 130% bonus attack speed for 3 seconds',
  },
  {
    champion: 'elise',
    slot: 'w',
    key: 'SkitteringFrenzyDuration',
    value: [3, 3, 3, 3, 3, 3, 3],
    reason: "Skittering Frenzy's duration.",
    source: 'League of Legends Wiki, Elise: 70 / 85 / 100 / 115 / 130% bonus attack speed for 3 seconds',
  },
  {
    champion: 'elise',
    slot: 'w',
    key: 'SpiderlingBonusAS',
    value: [0.05, 0.05, 0.1, 0.15, 0.2, 0.25, 0.25],
    reason: "Skittering Frenzy's passive bonus attack speed for her spiderlings.",
    source: 'League of Legends Wiki, Elise: spiderlings gain 5 / 10 / 15 / 20 / 25% bonus attack speed',
  },
  /*
   * Jayce's cannon abilities. Their own spell records are not in the data:
   * `JayceShockBlast_Damage` sits on the hammer Q's record, so it reads the
   * hammer's BaseDamage and a bonus AD ratio that record does not carry, and
   * Hyper Charge's `ActualDamage` reads a DamagePerc that is not there. The
   * corrected Shock Blast is a calculation of its own, in Riot's formula shape.
   */
  {
    champion: 'jayce',
    slot: 'q',
    key: 'ShockBlastBaseDamage',
    value: [80, 80, 121, 162, 203, 244, 285],
    reason: "Shock Blast's base damage; the calculation that should carry it reads the hammer Q's.",
    source: 'League of Legends Wiki, Jayce: Shock Blast 80 / 121 / 162 / 203 / 244 / 285 (+ 130% bonus AD)',
  },
  {
    champion: 'jayce',
    slot: 'q',
    key: 'ShockBlastDamage',
    calc: {
      mFormulaParts: [
        { mDataValue: 'ShockBlastBaseDamage', __type: 'NamedDataValueCalculationPart' },
        { mStat: 2, mStatFormula: 2, mCoefficient: 1.3, __type: 'StatByCoefficientCalculationPart' },
      ],
      __type: 'GameCalculation',
    },
    reason: 'Shock Blast: its base plus 130% bonus AD, in place of the calculation that reads the hammer\'s values.',
    source: 'League of Legends Wiki, Jayce: Shock Blast 80 / 121 / 162 / 203 / 244 / 285 (+ 130% bonus AD)',
  },
  {
    champion: 'jayce',
    slot: 'q',
    key: 'GateBonus',
    value: [0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4],
    reason: "Acceleration Gate's damage increase on a Shock Blast fired through it (Riot's EmpowerMultiplier, missing).",
    source: 'League of Legends Wiki, Jayce: Shock Blast through Acceleration Gate deals 40% increased damage',
  },
  {
    champion: 'jayce',
    slot: 'q',
    key: 'ShockBlastGateBonus',
    calc: {
      mMultiplier: { mDataValue: 'GateBonus', __type: 'NamedDataValueCalculationPart' },
      mModifiedGameCalculation: 'ShockBlastDamage',
      __type: 'GameCalculationModified',
    },
    reason: "The extra damage one gated Shock Blast deals: ShockBlastDamage times GateBonus.",
    source: 'League of Legends Wiki, Jayce: Shock Blast through Acceleration Gate deals 40% increased damage',
  },
  {
    champion: 'jayce',
    slot: 'w',
    key: 'DamagePerc',
    value: [0.7, 0.7, 0.78, 0.86, 0.94, 1.02, 1.1],
    reason: "Hyper Charge's empowered attacks as a share of AD; `ActualDamage` reads it and it is missing.",
    source: 'League of Legends Wiki, Jayce: Hyper Charge attacks deal 70 / 78 / 86 / 94 / 102 / 110% AD',
  },
  {
    champion: 'kindred',
    slot: 'w',
    key: 'WolfBitesPerZone',
    value: [4, 4, 4, 4, 4, 4, 4],
    reason: 'Bites a target takes from one Wolf\'s Frenzy: Wolf attacks about once a second, faster with 25% of her bonus attack speed, for as long as the target stays in the zone; about four seconds of an 8.5 second zone is assumed.',
    source: 'League of Legends Wiki, Kindred: Wolf "automatically attacks the closest nearby visible enemy within the area, prioritizing the last enemy Lamb has attacked"',
  },
  {
    champion: 'fiora',
    slot: 'p',
    key: 'VitalDelay',
    value: [1.75, 1.75, 1.75, 1.75, 1.75, 1.75, 1.75],
    reason: 'Seconds before a new vital is targetable after one is struck; the passive record carries no timing.',
    source: 'League of Legends Wiki, Fiora: "Vitals take 1.75 seconds to become targetable"',
  },
  {
    champion: 'elise',
    slot: 'r',
    key: 'SpiderlingAttackSpeed',
    value: [0.665, 0.665, 0.665, 0.665, 0.665, 0.665, 0.665],
    reason: "The spiderlings' base attack speed; the unit's stats are not in the data.",
    source: "League of Legends Wiki, Elise: spiderling attack speed 0.665 (+ 0% - 25% based on Skittering Frenzy's rank)",
  },
];

/** Fill every gap that is still open in this dataset; returns the ones applied. */
export function applyDataGaps(dataset) {
  const applied = [];
  for (const gap of DATA_GAPS) {
    const champ = dataset.champions?.[gap.champion];
    const spell = gap.slot === 'p' ? champ?.passive : champ?.spells?.find((s) => s.slot === gap.slot);
    if (!spell) continue;
    // A missing calculation, in Riot's own formula shape, or a missing data value.
    const bag = gap.calc ? (spell.calcs ??= {}) : (spell.dataValues ??= {});
    const fill = gap.calc ?? gap.value;
    // Already filled by an earlier registry over the same dataset counts as applied.
    if (bag[gap.key] !== undefined && bag[gap.key] !== fill) continue;
    bag[gap.key] = fill;
    applied.push(gap);
  }
  return applied;
}
