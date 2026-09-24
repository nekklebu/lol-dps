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
];

/** Fill every gap that is still open in this dataset; returns the ones applied. */
export function applyDataGaps(dataset) {
  const applied = [];
  for (const gap of DATA_GAPS) {
    const champ = dataset.champions?.[gap.champion];
    const spell = gap.slot === 'p' ? champ?.passive : champ?.spells?.find((s) => s.slot === gap.slot);
    if (!spell) continue;
    spell.dataValues ??= {};
    // Already filled by an earlier registry over the same dataset counts as applied.
    if (spell.dataValues[gap.key] !== undefined && spell.dataValues[gap.key] !== gap.value) continue;
    spell.dataValues[gap.key] = gap.value;
    applied.push(gap);
  }
  return applied;
}
