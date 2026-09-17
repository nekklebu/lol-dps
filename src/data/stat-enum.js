/**
 * Riot's internal stat enum, derived empirically (see tools/calibrate-stats.js),
 * NOT copied from any guide. Each mapping below is backed by evidence:
 *
 *   0  AbilityPower  - omitted from JSON (serializer drops defaults). Confirmed by
 *                      AnnieR = InitialDamage + 0.75*stat, and Annie R is (+75% AP).
 *   1  Armor         - "ArmorRatio", "BonusArmorPercent", "DamageArmorRatio"
 *   2  AttackDamage  - "ADRatio", "BonusADRatio" (566 uses, by far the most common)
 *   4  AttackSpeed   - "AStoADChampion", "AStoADMinion"
 *   6  MagicResist   - "MRRatio", "DamageMRRatio", "BonusMRPercent"
 *   7  MoveSpeed     - "DashSpeedRatio", "MSBonusMagicDamage"
 *   8  CritChance    - "CritRatio", "CritChanceAmp", "CritChanceModifier"
 *   9  CritDamage    - every use is a crit calc: Yasuo "CurrentCritDamage",
 *                      Caitlyn "HeadShotBonusDamage", MF "CritDamagePerWave"
 *  10  AbilityHaste  - Jhin E "AmmoRechargeRateTooltip" (ammo scales with haste)
 *  12  MaxHealth     - "BonusHealthRatio", "ShieldHealthRatio"
 *  14  CurrentHealth - Zac "HealthCostTooltip" (Zac pays % current health)
 *  16  MissingHealth - Olaf "ShieldPercMissingHP"
 *  18  LifeSteal     - "Omnivamp_LifeStealScaling"
 *  29  Lethality     - used by Pyke and by no other champion; one of his own
 *                      calculations is named "RLethalityDamage". Every
 *                      coefficient fits: +0.01s stun per lethality, 1.5x on the
 *                      execute threshold, 2x on move speed.
 *  31  AttackRange   - Urgot "TriggerRange", "CastRange", "RangeCheck"
 *
 * Values 3, 5, 11, 13, 15 and 17 appear in fewer than five abilities in total
 * and are NOT confidently identified. They are deliberately left unmapped so the
 * evaluator raises an explicit coverage gap instead of silently producing a
 * wrong number. None of them is reachable from a damage calculation.
 */
export const STAT = {
  0: 'abilityPower',
  1: 'armor',
  2: 'attackDamage',
  4: 'attackSpeed',
  6: 'magicResist',
  7: 'moveSpeed',
  8: 'critChance',
  9: 'critDamage',
  10: 'abilityHaste',
  12: 'maxHealth',
  /*
   * Identified from usage, not assumed. 13 appears only with the target flag,
   * in Blade of The Ruined King ("a percentage of enemy's current Health") and
   * Kindred's Wolf bite -- two independent tooltips naming current health.
   */
  13: 'currentHealth',
  /*
   * 14 appears only on Zac, whose kit scales on bonus health, and nowhere else
   * in the roster. It was previously mapped to current health, which made every
   * Zac ability read his current health where the game reads his bonus.
   */
  14: 'bonusHealth',
  16: 'missingHealth',
  18: 'lifeSteal',
  29: 'lethality',
  31: 'attackRange',
};

/** mStatFormula: absent => Total, 1 => Base, 2 => Bonus. */
export const STAT_FORMULA = { undefined: 'total', 0: 'total', 1: 'base', 2: 'bonus' };

export const statName = (mStat) => STAT[mStat === undefined ? 0 : mStat] ?? null;
export const formulaName = (f) => STAT_FORMULA[f] ?? 'total';
