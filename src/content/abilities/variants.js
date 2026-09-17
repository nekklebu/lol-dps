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
  kayn: { r: { Damage: ['SlayerDamage'] } },
  vayne: { e: { TotalDamage: ['EmpoweredDamageTT'] } },
  rumble: {
    q: { FlatDamage: ['EmpoweredDamage'] },
    e: { TotalDamage: ['EmpDamage'] },
  },
  graves: { r: { Damage: ['FalloffDamage'] } },
  udyr: { q: { OnHitDamage: ['Q2TotalOnHitHPDamage'] } },
};
