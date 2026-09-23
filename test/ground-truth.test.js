import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import { computeDamage } from '../src/engine/damage.js';

/**
 * Measurements taken from the game.
 *
 * Every other test in this repository checks that the model agrees with itself.
 * A model can satisfy all of them and be uniformly wrong, so until these numbers
 * existed nothing here was known to match League at all.
 *
 * Recorded in the practice tool against training dummies: Annie, level 1, one
 * point in Q, a rune page carrying no damage, penetration or adaptive-force
 * runes including the shards. The game displays whole numbers, so a reading is
 * accepted within one point of the prediction.
 *
 * These are the anchor. If one of them breaks, the model has drifted away from
 * the game rather than away from itself, and that is a different and worse
 * failure than any other test here can report.
 */

let engine;
before(async () => { engine = await createEngine(); });

const OBSERVED = [
  {
    name: 'auto attack, no items, dummy with no armour',
    expected: 50,
    proves: 'base attack damage at level 1',
  },
  {
    name: 'auto attack, no items, dummy with 100 armour',
    expected: 25,
    proves: 'the mitigation curve, 100/(100+armour)',
  },
  {
    name: 'Q, no items, dummy with no magic resist',
    expected: 80,
    proves: 'the formula evaluator and rank-1 indexing',
  },
  {
    name: 'Q, Needlessly Large Rod, dummy with no magic resist',
    expected: 132,
    proves: 'the ability power ratio, 0.8 on 65 AP',
  },
  {
    name: 'Q, Rod and the magic penetration boots, dummy with 100 magic resist',
    expected: 70,
    proves: 'flat penetration subtracting from resistance before mitigation',
  },
];

const dummy = (armor, magicResist) => engine.target({
  health: 10000, armor, magicResist, immortal: true,
});

const annie = (items = []) => engine.build({
  champion: 'annie', level: 1, ranks: { q: 1, w: 0, e: 0, r: 0 }, items,
});

const dealt = (unit, amount, type, target) =>
  computeDamage({ amount, type, attacker: unit.stats, target, amps: [] }).final;

/*
 * The canonical Summoner's Rift item, not a mode variant. Sorcerer's Shoes
 * exists three times with three different penetration values -- 12, 15 and 20 --
 * and the measurement was taken on the Rift, so the lowest id is the one that
 * has to match.
 */
const itemId = (name) => {
  const found = Object.values(engine.dataset.items)
    .filter((i) => i.name === name && i.id < 100000)
    .sort((a, b) => a.id - b.id)[0];
  if (!found) throw new Error(`no item named "${name}"`);
  return found.id;
};

test('measured: auto attack damage and the mitigation curve', () => {
  const unit = annie();
  const raw = unit.autoAttackDamage();

  assert.ok(Math.abs(dealt(unit, raw, 'physical', dummy(0, 0)) - OBSERVED[0].expected) <= 1,
    OBSERVED[0].proves);
  assert.ok(Math.abs(dealt(unit, raw, 'physical', dummy(100, 0)) - OBSERVED[1].expected) <= 1,
    OBSERVED[1].proves);
});

test('measured: ability damage, its ability power ratio and penetration', () => {
  const bare = annie();
  const q = (unit, target) => dealt(
    unit, unit.abilityDamage('q', 'TotalDamage', { target }), 'magic', target);

  assert.ok(Math.abs(q(bare, dummy(0, 0)) - OBSERVED[2].expected) <= 1, OBSERVED[2].proves);

  const withRod = annie([itemId('Needlessly Large Rod')]);
  assert.ok(Math.abs(q(withRod, dummy(0, 0)) - OBSERVED[3].expected) <= 1, OBSERVED[3].proves);

  const withPen = annie([itemId('Needlessly Large Rod'), itemId("Sorcerer's Shoes")]);
  assert.ok(Math.abs(q(withPen, dummy(0, 100)) - OBSERVED[4].expected) <= 1, OBSERVED[4].proves);
});

test('measured: the penetration reading pins the item stat it depends on', () => {
  /*
   * The fifth reading only lands if Sorcerer's Shoes grants exactly the flat
   * magic penetration the item data claims. A different value would have shown
   * up there, so this records what that reading confirmed.
   */
  const shoes = engine.dataset.items[itemId("Sorcerer's Shoes")];
  assert.equal(shoes.stats.flatMagicPen, 12,
    'the measured 70 requires 12 flat magic penetration, not 18');
});

/**
 * Yunara, measured the same way. Scenarios A and D matched; B and C did not,
 * and between them they moved two things that every build in the tool depends
 * on.
 */

const yunara = (level, ranks, items = [], config = {}) => engine.build({
  champion: 'yunara', level, ranks, items, config,
});

test('measured: a critical strike is 200% of attack damage, not 175%', () => {
  /*
   * Observed: a Yunara critical strike at level 3 with a Needlessly Large Rod
   * and a Cloak of Agility deals 119 physical and 38 magic.
   *
   * 119 against a base attack damage of 59.4 is exactly 200%. The model reduced
   * the record's 2.0 by the map constant to reach the familiar 175%, so every
   * critical strike it produced was 12.5% light -- and two tests asserted that
   * reduction and passed.
   *
   * The 38 magic is two sources that both fire on a critical strike: her
   * passive converting 16.5% of it, and her Q passive, which lands on every
   * attack whether the active is up or not.
   */
  const target = dummy(0, 0);
  const unit = yunara(3, { q: 1, w: 1, e: 1, r: 0 },
    [itemId('Needlessly Large Rod'), itemId('Cloak of Agility')],
    { yunaraQActive: false });

  const crit = unit.autoAttackDamage() * unit.stats.critMultiplier();
  const physical = dealt(unit, crit, 'physical', target);
  assert.ok(Math.abs(physical - 119) <= 1, `crit physical ${physical.toFixed(1)}, measured 119`);

  const amp = unit.evaluate('p', 'Calc_Damage_Amp', { target: null });
  const magic = dealt(unit, crit * amp, 'magic', target)
    + dealt(unit, unit.abilityDamage('q', 'Calc_Passive_Damage', { target }), 'magic', target);
  assert.ok(Math.abs(magic - 38) <= 1, `crit magic ${magic.toFixed(1)}, measured 38`);
});

test('measured: a per-second calculation is a rate, not the size of a tick', () => {
  /*
   * Observed: a tick of Yunara's W field reads 8. `Calc_Damage_Per_Second`
   * evaluates to 33, which the model treated as one tick and then counted
   * twice. The field ticks four times a second for a quarter of the rate each,
   * and lasts one second, so the whole burn is one Calc_Damage_Per_Second.
   *
   * Her W was reading 121 where it should read 88.
   */
  const target = dummy(0, 0);
  const unit = yunara(3, { q: 1, w: 1, e: 1, r: 0 });
  const perSecond = dealt(
    unit, unit.abilityDamage('w', 'Calc_Damage_Per_Second', { target }), 'magic', target);

  assert.ok(Math.abs(perSecond / 4 - 8) <= 1, `a tick is ${(perSecond / 4).toFixed(1)}, measured 8`);

  const spec = engine.registry.abilitySpec('yunara', 'w');
  const total = spec.hits.reduce((sum, h) => sum
    + dealt(unit, unit.abilityDamage('w', h.calc, { target }), h.type, target) * (h.instances ?? 1), 0);
  assert.ok(Math.abs(total - 88) <= 1, `W totals ${total.toFixed(1)}, expected 88`);
});

test('measured: Yunara on-hit and the empowered W match the game', () => {
  /*
   * Observed: at level 1 with one point in Q, an attack deals 55 physical and
   * 5 magic with the active down and 55 and 10 with it up, and attack speed
   * goes 0.650 to 0.780. At level 6 the R-empowered W deals 160.
   *
   * Both matched first time. The Q reading confirms the passive and active
   * halves are separate on-hit components rather than one replacing the other,
   * and the W reading confirms an ability that had been entirely absent from
   * the model until it was raised as a gap.
   */
  const target = dummy(0, 0);
  const off = yunara(1, { q: 1, w: 0, e: 0, r: 0 }, [], { yunaraQActive: false });
  const on = yunara(1, { q: 1, w: 0, e: 0, r: 0 });

  assert.ok(Math.abs(dealt(off, off.autoAttackDamage(), 'physical', target) - 55) <= 1);
  assert.ok(Math.abs(
    dealt(off, off.abilityDamage('q', 'Calc_Passive_Damage', { target }), 'magic', target) - 5) <= 1);
  assert.ok(Math.abs(
    dealt(on, on.abilityDamage('q', 'Calc_Passive_Damage', { target }), 'magic', target)
    + dealt(on, on.abilityDamage('q', 'Calc_Damage', { target }), 'magic', target) - 10) <= 1);
  assert.ok(Math.abs(off.stats.totalAttackSpeed() - 0.650) <= 0.005);
  /*
   * The active's attack speed belongs to its window, not the stat block, so it
   * is read the way the simulator reads it: with the active up.
   */
  on.state.counters.set('yunaraQ', { stacks: 0, until: 5 });
  assert.ok(Math.abs(on.attackSpeedAt({ time: 1, attackIndex: 2 }) - 0.780) <= 0.005);

  const ult = yunara(6, { q: 3, w: 1, e: 1, r: 1 });
  const empowered = dealt(
    ult, ult.abilityDamage('r', 'Calc_RW_Damage', { target }), 'magic', target);
  assert.ok(Math.abs(empowered - 160) <= 1, `empowered W ${empowered.toFixed(1)}, measured 160`);
});

test('stated: Runaan’s bolts carry 65% of attack damage and can critically strike', () => {
  /*
   * From the item's own tooltip: "fire additional bolts at up to 2 enemies in
   * front of you, each dealing 65% AD physical damage. Bolts apply on-hit
   * effects and are affected by critical strike modifiers. The bolts will
   * target the closest enemies to you that are not the main target."
   *
   * Three corrections came out of those three sentences. The bolts' damage had
   * been rebuilt from a `BoltMinPercent` data value reading 40, which is stale;
   * `BoltDamage` is exactly 0.65 of attack damage, as stated. Bolts had been
   * modelled as unable to critically strike. And an effect sized by the attack
   * -- Yunara's passive converting a share of her critical strike -- had first
   * been splashed to the extra targets in full, then not at all, when the right
   * answer is the 65% a bolt actually carries.
   */
  const target = dummy(0, 0);
  const runaan = Object.values(engine.dataset.items)
    .filter((i) => i.name === "Runaan's Hurricane" && i.id < 100000)
    .sort((a, b) => a.id - b.id)[0];

  const unit = engine.build({ champion: 'yunara', level: 18, items: [runaan.id] });
  const ratio = unit.itemDamage(runaan.id, 'BoltDamage') / unit.stats.totalOf('attackDamage');
  assert.ok(Math.abs(ratio - 0.65) < 0.005, `bolts carry ${ratio.toFixed(3)} of attack damage`);

  const effect = unit.effects.find((e) => e.source === `item:${runaan.id}`);
  assert.equal(effect.extraTargets, 2, 'up to 2 enemies');
  assert.equal(effect.extraTargetDamageRatio, 0.65);

  const [bolt] = effect.onHit({ unit, target, time: 0, attackIndex: 1 });
  assert.equal(bolt.canCrit, true, 'affected by critical strike modifiers');
  assert.equal(bolt.extraTargetsOnly, true, 'never the main target');
});
