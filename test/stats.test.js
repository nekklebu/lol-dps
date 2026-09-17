import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import { ENGINE_ASSUMPTIONS as A } from '../src/engine/constants.js';

let engine;
before(async () => { engine = await createEngine(); });

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

test('growth curve matches Riot formula and is exactly 17x at level 18', () => {
  assert.equal(A.growthCurve(1), 0);
  assert.equal(round(A.growthCurve(18), 6), 17);
});

test('base stats grow on the curve', () => {
  // Trundle: 68 base AD + 4.5/level -> 68 + 4.5*17 = 144.5 at level 18.
  const unit = engine.build({ champion: 'trundle', level: 18 });
  const s = engine.dataset.champions.trundle.stats;
  assert.equal(round(unit.stats.totalOf('attackDamage')),
    round(s.ad + s.adPerLevel * 17));
});

test('base crit damage is 200%, taken from the champion record', () => {
  /*
   * These two tests previously asserted 175%, reducing the record's 2.0 by the
   * map's `BonusCriticalDamage`. They passed, and they were wrong: a Yunara
   * critical strike measured in the practice tool at level 3 deals 119 against
   * a base attack damage of 59.4, which is exactly 200%.
   *
   * They are the clearest example of what an internal-consistency test cannot
   * do. Both encoded a belief, both agreed with the code, and only a number
   * from the game could tell either of them they were wrong.
   */
  const unit = engine.build({ champion: 'caitlyn', level: 18 });
  assert.equal(engine.dataset.champions.caitlyn.critDamageMultiplier, 2);
  assert.equal(round(unit.stats.critMultiplier()), 2);
});

test('Infinity Edge adds its crit damage on top of the 200% base', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [3031] });
  const ie = engine.dataset.items[3031];
  assert.equal(round(unit.stats.critMultiplier()), round(2 + ie.stats.critDamage));
});

test("Ashe's crits deal no bonus damage", () => {
  // Ashe is the one champion whose record crit multiplier is 1.0, so her crits
  // deal no bonus damage. Taking the record as it stands keeps that right.
  assert.equal(engine.dataset.champions.ashe.critDamageMultiplier, 1);
  const ashe = engine.build({ champion: 'ashe', level: 18 });
  assert.equal(round(ashe.stats.critMultiplier()), 1);
});

test('attack speed uses the per-champion ratio, not base attack speed', () => {
  // Annie's base AS (0.61) and AS ratio (0.625) genuinely differ, so bonus AS
  // is worth slightly more to her than a naive model would suggest.
  const annie = engine.dataset.champions.annie.stats;
  assert.notEqual(annie.attackSpeed, annie.attackSpeedRatio);

  const unit = engine.build({ champion: 'annie', level: 1 });
  unit.stats.add('attackSpeedPct', 1.0); // +100% bonus AS
  const expected = annie.attackSpeed + annie.attackSpeedRatio * 1.0;
  assert.equal(round(unit.stats.totalAttackSpeed(), 4), round(expected, 4));
});

test('attack speed is clamped to the engine cap', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18 });
  unit.stats.add('attackSpeedPct', 10);
  assert.equal(unit.stats.totalAttackSpeed(), A.attackSpeedCap);
});

test('ability haste reduces cooldowns on the correct curve', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18 });
  assert.equal(round(unit.stats.cooldown(100)), 100);
  unit.stats.add('abilityHaste', 100);
  // 100 haste halves cooldowns.
  assert.equal(round(unit.stats.cooldown(100)), 50);
});

test('item stats aggregate into the stat block', () => {
  const ie = engine.dataset.items[3031];
  const bare = engine.build({ champion: 'caitlyn', level: 18 });
  const withIe = engine.build({ champion: 'caitlyn', level: 18, items: [3031] });
  assert.equal(
    round(withIe.stats.totalOf('attackDamage') - bare.stats.totalOf('attackDamage')),
    round(ie.stats.attackDamage));
  assert.equal(round(withIe.stats.totalOf('critChance')), round(ie.stats.critChance));
});

test('base / bonus / total are distinguished', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [3031] });
  const base = unit.stats.baseOf('attackDamage');
  const bonus = unit.stats.bonusOf('attackDamage');
  assert.ok(base > 0 && bonus > 0);
  assert.equal(round(unit.stats.totalOf('attackDamage')), round(base + bonus));
});
