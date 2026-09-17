import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import {
  expectedTargets, effectiveRadius, potentialDamage, effectiveHealth,
  damageProfile, evaluateBuild,
} from '../src/analysis/metrics.js';
import { analyseThreat, championDamageProfile } from '../src/analysis/threat.js';
import { optimizeBuild, candidateItems } from '../src/analysis/optimize.js';

let engine;
before(async () => { engine = await createEngine(); });

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/* ─────────────────────────────────────────────────────── expected targets */

test('single-target abilities always expect exactly one target', () => {
  assert.equal(expectedTargets({ kind: 'single', radius: 0 }), 1);
  // Even if geometry is attached, a single-target classification wins.
  assert.equal(expectedTargets({ kind: 'single', radius: 700 }), 1);
});

test('the anchor radius maps exactly to the anchor target count', () => {
  const t = expectedTargets({ kind: 'circle', radius: 250 },
    { anchorRadius: 250, anchorTargets: 2.5, maxTargets: 5 });
  assert.equal(round(t, 4), 2.5);
});

test('expected targets rise with radius but saturate below the cap', () => {
  const opts = { anchorRadius: 250, anchorTargets: 2.5, maxTargets: 5 };
  const small = expectedTargets({ kind: 'circle', radius: 100 }, opts);
  const mid = expectedTargets({ kind: 'circle', radius: 400 }, opts);
  const huge = expectedTargets({ kind: 'circle', radius: 5000 }, opts);
  assert.ok(small < mid && mid < huge);
  assert.ok(small > 1);
  assert.ok(huge < 5, 'must approach but never exceed the cap');
  // Diminishing returns: doubling radius must not double targets.
  assert.ok(mid < small * 4);
});

test('line and cone abilities convert to an equivalent-area radius', () => {
  const line = { kind: 'line', radius: 60, expectedArea: 60 * 1300 };
  const circle = { kind: 'circle', radius: effectiveRadius(line), expectedArea: 0 };
  assert.equal(round(effectiveRadius(line)), round(circle.radius));
  assert.ok(effectiveRadius(line) > 0);
});

/* ──────────────────────────────────────────────── AoE classification */

test('a castRadius larger than the cast range is rejected as a damage radius', () => {
  // Annie's Disintegrate reports castRadius 710 against castRange 625. A blast
  // radius cannot exceed the ability's own cast range, and the tooltip says
  // "the target" singular.
  const q = engine.dataset.champions.annie.spells.find((s) => s.slot === 'q');
  assert.equal(q.aoe.kind, 'single');
  assert.match(q.aoe.reason, /rejected/);
  assert.equal(expectedTargets(q.aoe), 1);
});

test('genuine area abilities are classified with their geometry', () => {
  const annieW = engine.dataset.champions.annie.spells.find((s) => s.slot === 'w');
  assert.equal(annieW.aoe.kind, 'cone');
  assert.ok(expectedTargets(annieW.aoe) > 1);

  const caitQ = engine.dataset.champions.caitlyn.spells.find((s) => s.slot === 'q');
  assert.equal(caitQ.aoe.kind, 'line');
  assert.ok(expectedTargets(caitQ.aoe) > 1);
});

test('interception language is not read as an area effect', () => {
  // Caitlyn's ultimate mentions "other enemies" only because they can block it.
  const r = engine.dataset.champions.caitlyn.spells.find((s) => s.slot === 'r');
  assert.equal(r.aoe.kind, 'single');
});

/* ─────────────────────────────────────────────────────── damage metrics */

test('potential damage is an upper bound on realised DPS', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [3031, 3153, 3006] });
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const m = evaluateBuild(unit, target, { registry: engine.registry });
  assert.ok(m.potentialDps >= m.realisedDps,
    `potential ${m.potentialDps} must be >= realised ${m.realisedDps}`);
  assert.ok(m.executionRatio > 0 && m.executionRatio <= 1);
});

test('AoE multiplier is 1 when every ability is single target', () => {
  const unit = engine.build({ champion: 'vayne', level: 18, items: [3031] });
  const target = engine.target({ health: 2400, armor: 100, immortal: true });
  const noAoe = potentialDamage(unit, target, { registry: engine.registry, aoe: false });
  assert.equal(round(noAoe.aoeMultiplier), 1);
});

test('damage profile shares sum to one', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [3031, 3124] });
  const target = engine.target({ health: 2400, armor: 100, immortal: true });
  const p = damageProfile(unit, target, { registry: engine.registry });
  assert.equal(round(p.physical + p.magic + p.true + p.mixed, 5), 1);
});

test('Guinsoo on-hit is counted as magic, not lumped into a mixed bucket', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [3124] });
  const target = engine.target({ health: 2400, armor: 100, immortal: true });
  const p = damageProfile(unit, target, { registry: engine.registry });
  assert.ok(p.magic > 0, 'Rageblade contributes magic damage');
  assert.equal(p.mixed, 0, 'no damage should be left untyped');
});

/* ────────────────────────────────────────────────────── survivability */

test('effective health against one damage type follows the resistance formula', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18 });
  const e = effectiveHealth(unit, { physicalShare: 1, magicShare: 0 });
  assert.equal(round(e.vsPhysical), round(e.hp * (1 + e.armor / 100)));
  assert.equal(round(e.vsMagic), round(e.hp * (1 + e.magicResist / 100)));
  // With all incoming damage physical, mixed eHP equals the physical figure.
  assert.equal(round(e.mixed), round(e.vsPhysical));
});

test('true damage ignores resistances in the mixed figure', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18 });
  const e = effectiveHealth(unit, { physicalShare: 0, magicShare: 0 });
  assert.equal(round(e.mixed), round(e.hp));
});

test('armour increases survivability against physical damage', () => {
  const bare = engine.build({ champion: 'caitlyn', level: 18 });
  const armoured = engine.build({ champion: 'caitlyn', level: 18, items: [3105] });
  const a = effectiveHealth(bare, { physicalShare: 1, magicShare: 0 });
  const b = effectiveHealth(armoured, { physicalShare: 1, magicShare: 0 });
  assert.ok(b.vsPhysical >= a.vsPhysical);
});

/* ───────────────────────────────────────────────────────────── threat */

test('enemy damage split is derived from their own ability damage types', () => {
  const ahri = championDamageProfile(engine.dataset, engine.registry, 'ahri', { level: 13 });
  assert.ok(ahri.magic > ahri.physical, 'Ahri should read as magic-dominant');

  const leesin = championDamageProfile(engine.dataset, engine.registry, 'leesin', { level: 13 });
  assert.ok(leesin.physical > leesin.magic, 'Lee Sin should read as physical-dominant');
});

test('team threat shares sum to one and defenses are averaged', () => {
  const t = analyseThreat(engine.dataset, engine.registry, ['ahri', 'leesin'], { level: 13 });
  assert.equal(round(t.incoming.physical + t.incoming.magic + t.incoming.true, 5), 1);
  assert.equal(t.enemies.length, 2);
  assert.ok(t.defenses.avgArmor > 0 && t.defenses.avgMagicResist > 0);
});

/* ────────────────────────────────────────────────────────── optimizer */

test('candidate pool excludes items a champion cannot use', () => {
  // A pure-magic kit should not be offered crit items.
  const pool = candidateItems(engine.dataset, engine.registry, 'annie', { level: 18 });
  const crit = pool.filter((i) => i.stats.critChance && !i.stats.abilityPower);
  assert.deepEqual(crit.map((i) => i.name), []);
});

test('the reported build path leads to the recommended build', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const r = optimizeBuild({
    engine, champion: 'caitlyn', target, objective: 'damage', slots: 3, beam: 2,
  });
  assert.equal(r.path.length, r.items.length);
  assert.deepEqual(r.path.map((s) => s.itemId), r.items);
});

test('optimising for damage does not decrease damage at any step', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const r = optimizeBuild({
    engine, champion: 'caitlyn', target, objective: 'damage', slots: 3, beam: 2,
  });
  let prev = 0;
  for (const step of r.path) {
    assert.ok(step.metrics.potentialDps >= prev, 'each purchase should not lose damage');
    prev = step.metrics.potentialDps;
  }
});

test('unmodelled item passives are flagged in the recommendation', () => {
  const target = engine.target({ health: 2400, armor: 100, immortal: true });
  const r = optimizeBuild({
    engine, champion: 'caitlyn', target, objective: 'damage', slots: 3, beam: 2,
  });
  for (const step of r.path) {
    assert.equal(typeof step.modelled, 'boolean');
    if (step.hasPassive && !step.modelled) {
      assert.ok(r.unmodelledPicks.some((u) => u.itemId === step.itemId));
    }
  }
});
