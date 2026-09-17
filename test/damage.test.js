import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveResist, computeDamage, expectedDamage } from '../src/engine/damage.js';
import { ENGINE_ASSUMPTIONS as A } from '../src/engine/constants.js';

test('resistance to damage multiplier', () => {
  assert.equal(A.resistMultiplier(0), 1);
  assert.equal(A.resistMultiplier(100), 0.5);
  assert.equal(A.resistMultiplier(200), 1 / 3);
  // Negative resistance amplifies, but on a different curve: it approaches 2x
  // asymptotically rather than mirroring the positive branch.
  assert.equal(A.resistMultiplier(-100), 1.5);
  assert.ok(A.resistMultiplier(-1000) < 2);
});

test('penetration never drives resistance below zero', () => {
  assert.equal(resolveResist(50, { flatPen: 100 }), 0);
  assert.equal(resolveResist(50, { percentPen: 0.5, flatPen: 100 }), 0);
});

test('reduction may drive resistance negative, penetration may not rescue it', () => {
  // Flat reduction is allowed to go negative...
  assert.equal(resolveResist(20, { flatReduction: 50 }), -30);
  // ...and once negative, penetration is not applied on top.
  assert.equal(resolveResist(20, { flatReduction: 50, flatPen: 30 }), -30);
});

test('resistance modification order: reduction, then percent pen, then flat pen', () => {
  // 100 armour, 20% reduction -> 80; 30% pen -> 56; 10 flat pen -> 46
  const r = resolveResist(100, { percentReduction: 0.2, percentPen: 0.3, flatPen: 10 });
  assert.equal(Math.round(r * 1e6) / 1e6, 46);

  // Order matters: applying flat pen before percent pen would give a different
  // answer, which is a common way to get lethality builds wrong.
  const wrongOrder = (100 * 0.8 - 10) * 0.7;
  assert.notEqual(Math.round(r), Math.round(wrongOrder));
});

test('true damage ignores resistance entirely', () => {
  const target = { armor: () => 300, magicResist: () => 300 };
  const attacker = { bonus: {}, critMultiplier: () => 1.75 };
  const r = computeDamage({ amount: 100, type: 'true', attacker, target });
  assert.equal(r.final, 100);
  assert.equal(r.mitigation, 1);
});

test('lethality converts to flat armour penetration', () => {
  const target = { armor: () => 100, magicResist: () => 0 };
  const attacker = { bonus: { lethality: 20 }, critMultiplier: () => 1.75 };
  const r = computeDamage({ amount: 100, type: 'physical', attacker, target });
  // 100 armour - 20 lethality = 80 -> 100/180
  assert.equal(r.effectiveResist, 80);
  assert.equal(Math.round(r.final * 100) / 100, Math.round((100 * (100 / 180)) * 100) / 100);
});

test('pre-mitigation amplifiers stack multiplicatively', () => {
  const target = { armor: () => 0, magicResist: () => 0 };
  const attacker = { bonus: {}, critMultiplier: () => 1.75 };
  const r = computeDamage({ amount: 100, type: 'physical', attacker, target, amps: [0.1, 0.1] });
  // 1.1 * 1.1 = 1.21, not 1.2
  assert.equal(Math.round(r.final * 1e6) / 1e6, 121);
});

test('expected damage blends crit and non-crit by crit chance', () => {
  const target = { armor: () => 0, magicResist: () => 0 };
  const attacker = { bonus: {}, critMultiplier: () => 1.75 };
  const r = expectedDamage({
    amount: 100, type: 'physical', attacker, target, critChance: 0.5,
  });
  // 0.5 * 100 + 0.5 * 175 = 137.5
  assert.equal(r.final, 137.5);
  assert.equal(r.nonCritFinal, 100);
  assert.equal(r.critFinal, 175);
});

test('damage is never negative after post-mitigation reduction', () => {
  const target = { armor: () => 0, magicResist: () => 0 };
  const attacker = { bonus: {}, critMultiplier: () => 1.75 };
  const r = computeDamage({
    amount: 10, type: 'physical', attacker, target, flatPostReduction: 999,
  });
  assert.equal(r.final, 0);
});
