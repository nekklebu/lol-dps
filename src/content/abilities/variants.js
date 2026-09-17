/**
 * Mutually exclusive castings of one ability.
 *
 * A Fury-empowered Renekton strike, a Mega Gnar boulder, a Jinx rocket at
 * maximum range: the same cast, resolved differently. Riot publishes both
 * magnitudes on the spell and the hand specs use the base, which is right for
 * the simulated number and wrong for the ceiling -- `potential damage` is
 * defined as the most a kit can produce, so it should take the empowered value.
 *
 * Listed rather than inferred. The naming is not consistent enough to pair
 * mechanically (`BasicDamage` beside `EmpDamage`, `FlatDamage` beside
 * `EmpoweredDamage`, `DamageFloor` beside `DamageMax`), and the failure mode of
 * guessing is double-counting a second cast as though it were an alternative.
 *
 * Deliberately absent: second casts, which are additive rather than exclusive.
 * Akali's E2, Lee Sin's recast, Swain's Demonflare and Shaco's clone explosion
 * all land *in addition to* the first, and belong in `hits` if they are to be
 * counted at all. They are listed by `lol-dps coverage --list` as unused.
 */
export const ABILITY_VARIANTS = {
  renekton: {
    q: { BasicDamage: ['EmpDamage'] },
    w: { BasicTotalDamage: ['EmpTotalDamage'] },
    e: { BasicDamage: ['EmpDamage'] },
  },
  brand: { w: { TotalDamage: ['EmpoweredDamage'] } },
  jinx: { r: { DamageFloor: ['DamageMax'] } },
  tristana: { e: { ActiveDamage: ['ActiveMaxDamage'] } },
  evelynn: { r: { Damage: ['CritDamage'] } },
  fizz: { r: { SmallSharkDamage: ['BigSharkDamage'] } },
  aatrox: { q: { QDamage: ['QEdgeDamage'] } },
  corki: { r: { RSmallMissileDamage: ['RBigMissileDamage'] } },
  vayne: { e: { TotalDamage: ['EmpoweredDamageTT'] } },
  rumble: {
    q: { FlatDamage: ['EmpoweredDamage', 'EmpoweredHealth'] },
    e: { TotalDamage: ['EmpDamage'] },
  },
  graves: { r: { Damage: ['FalloffDamage'] } },
  udyr: { q: { MaxHPOnHit1: ['OnHitDamage', 'Q2TotalOnHitHPDamage', 'EmpoweredLightningBonusMax'] } },

  /*
   * LeBlanc's ultimate mimics whichever ability she cast last, so the four
   * mimicked payloads are alternatives of one another. Heimerdinger's upgrades
   * one turret ability per cast, which is the same shape.
   */
  leblanc: { r: { RQ1Damage: ['RWDamage', 'RE1Damage', 'RE2Damage'] } },
  heimerdinger: { r: { QUltDamage: ['QUltDamageBeam', 'WUltDamage', 'WUltTotalDamage', 'EUltDamage'] } },

  /* Ferocity, held casts and elemental choices: one resolution per cast. */
  rengar: { q: { QTotalDamage: ['EmpoweredQTotalDamage'] } },
  pantheon: { q: { HoldDamageCalc: ['TapDamageCalc', 'EmpoweredDamageCalc'] } },
  ziggs: { r: { EmpoweredDamage: ['BlastDamage'] } },

  /*
   * Terrain bonuses. Hitting a wall replaces the ordinary result rather than
   * adding to it, so these are the empowered value of the same cast.
   */
  zeri: { w: { TotalDamage: ['WallDamage'] } },
  briar: { e: { Damage: ['WallHitDamage'] } },
  gnar: { r: { Damage: ['WallDamage'] } },

  /*
   * Stance, card, form and charge: each resolves one way per cast. Twisted
   * Fate's W holds a gold, blue or red card; Shyvana's Q changes in dragon
   * form; Thresh's E scales with souls collected, whose maximum belongs to the
   * ceiling for the same reason an empowered strike does.
   */
  taliyah: { q: { RockDamage: ['BigRockDamage'] } },
  talon: { q: { LeapDamage: ['CriticalDamage'] } },
  twistedfate: { w: { GoldDamage: ['BlueDamage', 'RedDamage'] } },
  reksai: { e: { BaseDamageCalculation: ['EmpoweredDamageCalculation'] } },
  thresh: { e: { TotalDamage: ['PAttackDamageMin', 'PAttackDamageMax'] } },
  shen: { q: { BaseFlatDamage: ['BasePercentHealth', 'EmpPercentHealth'] } },
  karma: { r: { RQImpactDamage: ['RQFieldDamage'] } },
  poppy: { r: { Damage: ['HalfDamage'] } },

  /* Form, charge and sweet spot: one resolution per cast. */
  kayn: {
    r: { Damage: ['SlayerDamage'] },
    q: { TotalDamage: ['DarkinPercentDamage', 'DarkinFlatDamage'] },
  },
  ambessa: {
    w: { Calc_Damage_Low: ['Calc_Damage_High'] },
    q: {
      Calc_Damage_1_Max: [
        'Calc_Damage_1_Percent_Max', 'Calc_Damage_2_Max', 'Calc_Damage_2_Percent_Max',
      ],
    },
  },
  nidalee: { q: { HumanMaximumDamage: ['HumanMinimumDamage'] } },
  camille: { w: { OuterEdgeTooltip: ['BaseDamageTotal'] } },
  lillia: { w: { FlatDamageSweetSpot: ['FlatDamage'] } },
  gangplank: { r: { OneWaveDamage: ['DeathsDaughterDamage'] } },

  /*
   * Dragon form, the inner half of a swing, an unimpacted snowball, a critical
   * wave and an isolated target: each the same cast resolving differently.
   * Varus's W and Mel's stacking ultimate scale with stacks, whose maxima
   * belong to the ceiling.
   */
  shyvana: {
    q: { Calc_Max_Health_Damage: ['Calc_Damage', 'Calc_Dragon_Form_Damage'] },
    e: { Damage: ['Calc_Dragon_Damage', 'Calc_Max_Health_Damage', 'Calc_Max_Health_Dragon_Damage'] },
  },
  darius: { q: { BladeDamage: ['HandleDamage'] } },
  nunu: { w: { MaximumSnowballDamage: ['NoImpactSnowballDamage'] } },
  missfortune: { r: { PhysicalDamagePerWave: ['CritDamagePerWave'] } },
  karthus: { q: { QSingleTargetDamage: ['QDamage'] } },
  varus: { w: { OnHitDamage: ['MaxPercentHPPerStack', 'MaxQEmpowerPercentHP'] } },
  mel: { r: { PassiveStackDamage: ['UltStackDamage', 'UltFlatDamage', 'PassiveFlatDamage'] } },

  /* Isolation, element and target count: one of them applies to a given cast. */
  khazix: { q: { IsoDamage: ['BaseDamage'] } },
  qiyana: { r: { Damage: ['MissingHealthDamageRock'] }, q: { VanillaDamage: ['TremorDamage'] } },
  shaco: { w: { AoEDamage: ['STDamage'] } },

  /* Poisoned or not, critical or not, spread or focused. */
  cassiopeia: { e: { BonusPoisonedDamage: ['BasicDamage'] } },
  akshan: { r: { MaxDamagePerBullet: ['DamagePerBulletWithCrit'] } },
  /*
   * Yunara is deliberately absent. Calc_Damage_Spread looked like a spread-shot
   * alternative and is not: her own spec records it as the attack spreading to
   * nearby enemies during the active, so it adds nothing against one target.
   * Declared as an alternative it did harm -- at rank 1 the spread evaluates to
   * 17 against Calc_Damage's 5, so the ceiling took the larger and reported
   * multi-target damage as single-target.
   */

  /*
   * Kai'Sa's evolutions are published as their own totals rather than as a
   * separate spell, so they are alternatives: a given cast is evolved or it is
   * not, and the ceiling takes the evolved value.
   */
  kaisa: { q: { MaxDamageTotal: ['{b2bd0d2f}'] } },
};

/**
 * Second casts, which land *in addition to* the first rather than instead of
 * it: Akali's recast shuriken and her ultimate's second strike, Lee Sin's
 * Resonating Strike, Swain's Demonflare, Shaco's clone explosion.
 *
 * These slots have no hand spec, so the derived path takes only the first
 * damage calculation and the rest of the ability goes uncounted. Listed here
 * rather than added automatically, because the difference between a second cast
 * and an alternative casting is not in the data: taking every calculation on a
 * spell would double-count Renekton's empowered strike, and taking only the
 * first loses half of Lee Sin's Q.
 *
 * `variants` on an entry names alternatives of that same extra hit -- Akali's
 * second ultimate cast scales with the target's missing health, so its maximum
 * belongs to the ceiling in the same way an empowered strike does.
 */
export const ABILITY_EXTRA_HITS = {
  akali: {
    e: [{ calc: 'E2DamageCalc', type: 'magic' }],
    r: [{ calc: 'Cast2DamageMin', type: 'magic', variants: ['Cast2DamageMax'] }],
  },
  leesin: {
    q: [{ calc: 'RecastDamage', type: 'physical', variants: ['EmpoweredDamage'] }],
  },
  swain: { r: [{ calc: 'DemonflareDamageTotal', type: 'magic' }] },
  shaco: { r: [{ calc: 'ExplosionTotalDamage', type: 'magic' }] },
  /* A delayed explosion and a lingering zone, both on top of the first hit. */
  sylas: { q: [{ calc: 'ExplosionDamage', type: 'magic' }] },
  irelia: { r: [{ calc: 'ZoneDamage', type: 'magic' }] },
  /* The trailing half of a split projectile, which lands as well as the first. */
  velkoz: { w: [{ calc: 'SecondaryDamage', type: 'magic' }] },

  /*
   * Later phases and follow-up strikes of one ability, all landing in addition
   * to the first: Aurelion Sol's second ultimate phase and its shockwave, Jax's
   * third-strike swing, Zaahen's follow-up, Blitzcrank's standing field and
   * Viktor's aftershock.
   */
  aurelionsol: {
    q: [{ calc: 'BurstDamage', type: 'magic' }],
    r: [
      { calc: 'R2Damage', type: 'magic' },
      { calc: 'ShockwaveDamage', type: 'magic' },
    ],
  },
  jax: { r: [{ calc: 'SwingDamageTotal', type: 'magic' }] },
  zaahen: {
    q: [{ calc: 'SecondHitDamage', type: 'physical' }],
    e: [{ calc: 'BonusDamageCalc', type: 'physical' }],
  },
  blitzcrank: { r: [{ calc: 'PassiveDamage', type: 'magic' }] },
  viktor: { e: [{ calc: 'AftershockDamage', type: 'magic' }] },
  /* A return trip and two on-cast actives, all landing alongside the first. */
  ekko: { q: [{ calc: 'RecallDamage', type: 'magic' }] },
  fizz: { w: [{ calc: 'ActiveDamage', type: 'magic' }] },

  /*
   * Bonus components that land with the ability rather than replacing part of
   * it: Lillia's true-damage bonus, Kassadin's ultimate bonus, Aurelion Sol's
   * burst on top of his channel, Taliyah's detonation, Lulu's returning missile
   * and Tristana's on-hit passive.
   */
  lillia: { q: [{ calc: 'BonusTrueDamage', type: 'true' }] },
  kassadin: {
    w: [{ calc: 'ActiveDamage', type: 'magic' }],
    r: [{ calc: 'BonusDamage', type: 'magic' }],
  },
  taliyah: { e: [{ calc: 'DetonationDamage', type: 'magic' }] },
  lulu: { q: [{ calc: 'BonusMissileDamage', type: 'magic' }] },
  tristana: { e: [{ calc: 'PassiveDamage', type: 'magic' }] },

  /* Later phases, chained targets and lingering damage on one cast. */
  udyr: {
    r: [
      { calc: 'StormDamage', type: 'magic' },
      { calc: 'PulseDamage', type: 'magic' },
    ],
  },
  viego: { q: [{ calc: 'SecondAttackDamage', type: 'physical' }] },
  naafiri: { r: [{ calc: 'PackmateDamage', type: 'physical' }] },
  zeri: { r: [{ calc: 'ChainPhysicalDamage', type: 'physical' }] },
  hwei: { r: [{ calc: 'DamageOverTime', type: 'magic' }] },
};
