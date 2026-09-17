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
