import { test, before } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import {
  expectedTargets, effectiveRadius, potentialDamage, effectiveHealth,
  damageProfile, evaluateBuild,
} from '../src/analysis/metrics.js';
import { analyseThreat, threatTarget, championDamageProfile } from '../src/analysis/threat.js';
import { attackUptimeFor } from '../src/engine/uptime.js';
import { optimizeBuild, optimizeRunes, candidateItems, groupsAllow, isBoots }
  from '../src/analysis/optimize.js';
import { ENGINE_ASSUMPTIONS, normalizeMaxOrder } from '../src/engine/constants.js';
import { encodeBenchRow, decodeBenchRow, maxOrderKey } from '../src/ui/bench-link.js';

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

test('the candidate pool excludes what no build can use', () => {
  /*
   * Both halves of the shop are open now, so this no longer checks that a
   * champion's damage type narrows the pool -- the objective decides that. What
   * still has to hold is that components, champion-locked items and trinkets
   * never reach the search.
   */
  const pool = candidateItems(engine.dataset, engine.registry, 'annie', { level: 18 });
  assert.ok(pool.length > 0);
  for (const item of pool) {
    assert.equal((item.into ?? []).length, 0, `${item.name} is a component`);
    assert.ok(!item.requiredChampion, `${item.name} is champion-locked`);
    assert.ok(item.gold.total >= 800, `${item.name} is too cheap to be a build slot`);
  }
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

test('every recommended build contains exactly one pair of boots', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  for (const objective of ['damage', 'dps', 'burst']) {
    const r = optimizeBuild({
      engine, champion: 'caitlyn', target, objective, slots: 4, beam: 2,
    });
    // Same rule the optimizer uses: Gunmetal Greaves is a pair of boots that
    // Riot does not tag as one.
    const boots = r.items.filter((id) => {
      const it = engine.dataset.items[id];
      return (it.tags ?? []).includes('Boots') || (it.stats.moveSpeedFlat ?? 0) >= 40;
    });
    assert.equal(boots.length, 1, `${objective} build should have one pair of boots`);
    assert.equal(r.path.length, r.items.length);
    assert.deepEqual(r.path.map((s) => s.itemId), r.items);
  }
});

test('a recommended rune page is keystone + 3 primary, 2 secondary, 3 shards', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const r = optimizeRunes({ engine, champion: 'caitlyn', target, objective: 'dps' });
  const bySide = (side) => r.layout.filter((l) => l.side === side);

  const primary = bySide('primary');
  const secondary = bySide('secondary');
  const shards = bySide('shard');

  assert.equal(primary.filter((l) => l.kind === 'keystone').length, 1);
  assert.equal(primary.filter((l) => l.kind === 'minor').length, 3);
  assert.equal(secondary.length, 2);
  assert.ok(secondary.every((l) => l.kind === 'minor'));
  assert.equal(shards.length, 3);

  // One rune per row: you cannot take two runes from the same row of a tree.
  for (const group of [primary, secondary, shards]) {
    const rows = group.map((l) => l.row);
    assert.equal(new Set(rows).size, rows.length, 'one pick per row');
  }
  // The secondary tree is a different tree, and never holds the keystone.
  assert.notEqual(r.primaryTree, r.secondaryTree);
  assert.ok(secondary.every((l) => l.tree === r.secondaryTree));
  assert.ok(primary.every((l) => l.tree === r.primaryTree));
});

test('a build reports the target resistances left after its own penetration', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const r = optimizeBuild({
    engine, champion: 'yunara', target, objective: 'damage', slots: 5, beam: 3,
  });
  const ap = r.targetAfterPen;
  assert.ok(ap, 'a recommendation should report post-penetration resistances');
  assert.equal(ap.baseMagicResist, 50);
  assert.ok(ap.magicResist <= ap.baseMagicResist);
  assert.ok(ap.magicResist >= 0, 'penetration never drives a resistance negative');
});

test('every purchase reports what it gained, and zero means a dead slot', () => {
  // A heavy magic-penetration build against a 50 MR target strips it to zero,
  // after which further penetration is genuinely worth nothing. The search must
  // report that rather than presenting the arbitrary pick as a recommendation.
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const r = optimizeBuild({
    engine, champion: 'yunara', target, objective: 'damage', slots: 6, beam: 4,
  });
  for (const step of r.path) assert.equal(typeof step.gain, 'number');

  const dead = r.path.filter((s) => Math.abs(s.gain) < 1e-6);
  if (dead.length) {
    assert.equal(r.targetAfterPen.magicResist, 0,
      'a zero-gain slot on a magic build should coincide with fully stripped MR');
  }
});

test('style narrows the pool that is otherwise open', () => {
  /*
   * The default is both halves, because a filter deciding in advance what a
   * champion may build removed the mixed builds that beat the pure ones.
   * `style` is for asking what one pool alone can do.
   */
  const open = candidateItems(engine.dataset, engine.registry, 'yunara', { level: 18 });
  const ap = candidateItems(engine.dataset, engine.registry, 'yunara', { style: 'ap' });
  const ad = candidateItems(engine.dataset, engine.registry, 'yunara', { style: 'ad' });
  const crit = candidateItems(engine.dataset, engine.registry, 'yunara', { style: 'crit' });

  assert.ok(open.some((i) => i.stats.critChance), 'the open pool reaches crit items');
  assert.ok(open.length > ap.length && open.length > ad.length, 'and is larger than either');
  assert.ok(ad.some((i) => i.stats.attackDamage));
  assert.ok(ap.some((i) => i.stats.abilityPower));

  // crit narrows further than ad: a pure-lethality item is an assassin buy.
  assert.ok(!crit.some((i) => i.stats.lethality && !i.stats.critChance));
});

test('no item contributes an implausible amount of any stat', () => {
  /*
   * A unit error -- Riot stating a bonus as 35 where the engine expects 0.35 --
   * is invisible in the output because attack speed simply pins to its cap and
   * the item looks strong. Experimental Hexplate did exactly that and opened
   * builds it had no claim to. These ceilings are deliberately generous: they
   * catch a factor-of-100 mistake, not a strong item.
   */
  const LIMITS = {
    attackSpeedPct: 1.5, critChance: 1.0, percentArmorPen: 0.6, percentMagicPen: 0.6,
    abilityPower: 400, attackDamage: 200, abilityHaste: 100, critDamage: 1.5,
    armor: 200, magicResist: 200, health: 1500,
  };
  const bare = engine.build({ champion: 'yunara', level: 18, items: [] });
  const problems = [];
  for (const item of Object.values(engine.dataset.items)) {
    if (!engine.registry.items.has(item.id)) continue;
    // Both paths: a conditional stat only appears once the ceiling enables it.
    for (const config of [{}, { ceiling: true }]) {
      let unit;
      try { unit = engine.build({ champion: 'yunara', level: 18, items: [item.id], config }); }
      catch { continue; }
      for (const [stat, cap] of Object.entries(LIMITS)) {
        const v = unit.stats.totalOf(stat) - bare.stats.totalOf(stat);
        if (v > cap) problems.push(`${item.name} grants ${v.toFixed(2)} ${stat} (max ${cap})`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('no champion has realised damage above its own ceiling', () => {
  /*
   * Potential damage is defined as the ceiling, so realised exceeding it is
   * structurally impossible and a reliable signal that the two paths have
   * drifted apart. It caught an off-by-one in the attack count -- potential
   * dropped the attack at t=0 while the simulator opened with one.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const bad = [];
  for (const champion of Object.values(engine.dataset.champions)) {
    const unit = engine.build({ champion: champion.alias, level: 18, items: [] });
    const m = evaluateBuild(unit, target, { duration: 10, registry: engine.registry });
    if (!Number.isFinite(m.potentialDps) || !Number.isFinite(m.realisedDps)) {
      bad.push(`${champion.name}: non-finite metrics`);
    } else if (m.realisedDps > m.potentialDps * 1.001) {
      bad.push(`${champion.name}: realised ${m.realisedDps.toFixed(0)} > potential ${m.potentialDps.toFixed(0)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('a published cooldown under a second is not treated as the real limit', () => {
  /*
   * Fifteen of 672 abilities ship a sub-second cooldown because the actual gate
   * is charges, ferocity, heat or flow. Reading it as a cooldown let Rengar and
   * Teemo cast forty times in ten seconds and put them at the top of the roster
   * by a factor of three.
   */
  const unit = engine.build({ champion: 'rengar', level: 18, items: [] });
  assert.ok(unit.cooldownOf('q') < 1, 'precondition: Rengar Q ships a lockout, not a cooldown');

  // Riot publishes the real rate as ammo: one charge recharging every 4.5s.
  const ammo = unit.ammoOf('q');
  assert.ok(ammo, 'Rengar Q must expose its charge system');
  assert.equal(ammo.max, 1);
  assert.ok(ammo.recharge >= 3, 'recharge is the real cooldown');
  assert.ok(unit.chargeLimitedCasts('q', { duration: 10 }) <= 4);

  // Teemo's traps are charge-limited too, not castable once per 0.25s.
  const teemo = engine.build({ champion: 'teemo', level: 18, items: [] });
  assert.ok(teemo.chargeLimitedCasts('r', { duration: 10 }) <= 6);
});

test('mana limits how often a costed ability can be cast', () => {
  // Mana was not modelled at all: every ability was free, so a mage's ceiling
  // ignored their mana pool entirely.
  const annie = engine.build({ champion: 'annie', level: 18, items: [] });
  const casts = annie.castsAffordable('q', { duration: 10 });
  assert.ok(Number.isFinite(casts) && casts > 0, 'a mana cost must bound casts');
  assert.ok(casts < 40, 'a mana pool is not unlimited');

  // A champion with no mana is unconstrained by it.
  const rengar = engine.build({ champion: 'rengar', level: 18, items: [] });
  assert.equal(rengar.castsAffordable('q', { duration: 10 }), Infinity);
});

test("Runaan's carries other items' on-hit effects to extra targets", () => {
  /*
   * `extraTargets` was declared by four items and read by nothing, so an item
   * whose entire purpose is hitting three enemies contributed nothing. It is a
   * property of the build rather than of one effect: the bolts carry other
   * items' on-hit effects, so Wit's End behind Runaan's must be worth more than
   * Wit's End alone by more than Runaan's own statline.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const id = (n) => Object.values(engine.dataset.items).find((i) => i.name === n).id;
  const measure = (items) => evaluateBuild(
    engine.build({ champion: 'caitlyn', level: 18, items }),
    target, { duration: 10, registry: engine.registry },
  ).potentialDps;

  const wits = measure([id("Wit's End")]);
  const runaan = measure([id("Runaan's Hurricane")]);
  const both = measure([id("Wit's End"), id("Runaan's Hurricane")]);
  assert.ok(both > wits + (runaan - wits) * 0.5,
    'on-hit damage must reach the extra targets');

  // Titanic Hydra's cleave splash is three times its primary hit, so modelling
  // only the primary valued the item at a quarter of its output.
  const darius = engine.build({ champion: 'darius', level: 18, items: [id('Titanic Hydra')] });
  const primary = darius.itemDamage(3748, 'OnHitDamageCalc');
  const splash = darius.itemDamage(3748, 'ConeDamageCalc');
  assert.ok(splash > primary * 2, 'splash is the larger half of Cleave');
});

test('content declares no field the engine never reads', () => {
  /*
   * Five dead fields have been found by hand: `onAbilityHit` (six effects
   * contributing nothing, including most of Liandry's and Stormsurge's value),
   * `onHitHealing`, `extraTargets`, `boltDamageRatio` and
   * `singleTargetContribution`. A spec that declares a hook nothing calls looks
   * complete, reads as complete, and does nothing -- which is the worst failure
   * mode available, because coverage counts it as modelled.
   *
   * This catches the class at authoring time instead.
   */
  const contentDir = new URL('../src/content/', import.meta.url);
  // The CLI is a legitimate consumer too: coverage keys are read there.
  // The formula evaluator in src/data reads the calculation shapes a data gap supplies.
  const engineDirs = ['../src/engine/', '../src/analysis/', '../src/cli/', '../src/data/'];

  const read = (dirUrl) => {
    const out = [];
    const walk = (d) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith('.js')) out.push(readFileSync(p, 'utf8'));
      }
    };
    walk(fileURLToPath(dirUrl));
    return out;
  };

  const contentSrc = read(contentDir).join('\n');
  const engineSrc = engineDirs.map((d) => read(new URL(d, import.meta.url)).join('\n')).join('\n');

  // Declaration metadata, not runtime behaviour: consumed by the registry and
  // the coverage report rather than by the damage pipeline.
  const METADATA = new Set([
    'id', 'name', 'champion', 'abilities', 'hits', 'requires', 'assertText',
    'partial', 'omits', 'notes', 'build', 'effect', 'calc', 'type', 'instances',
    'canCrit', 'appliesOnHit', 'percentOf', 'maxCalc', 'lerpBy', 'source',
    'everyNthAttack', 'onHitWhileActive', 'empowersNextAttack', 'confidence',
    'amount', 'tags', 'targets', 'kind',
    // Merged into a slot's spec and turned into an effect by the registry.
    'steroid',
  ]);

  // A statement calling one of the content layer's own helpers is not a field.
  const helpers = new Set();
  for (const m of contentSrc.matchAll(/(?:function\s+([a-z][A-Za-z0-9]*)\s*\(|const\s+([a-z][A-Za-z0-9]*)\s*=\s*(?:\([^)]*\)|[a-z]\w*)\s*=>)/g)) {
    helpers.add(m[1] ?? m[2]);
  }

  const declared = new Set();
  for (const m of contentSrc.matchAll(/^\s{4,}([a-z][A-Za-z0-9]*)\s*[:(]/gm)) {
    if (!helpers.has(m[1])) declared.add(m[1]);
  }

  /*
   * Declared, deliberately not consumed, and recorded here so the gap is
   * documented rather than silent. Each needs machinery the engine does not
   * have; adding one means removing it from this list, not deleting the check.
   */
  const KNOWN_UNCONSUMED = new Map([
    ['healingReduction', 'Grievous Wounds reduces healing on the target, which does not heal'],
    ['shieldReduction', 'the target is not modelled as shielded'],
    ['reflectDamage', 'Bramble Vest damages the attacker; the simulation is one-way'],
    ['cleaveRadius', 'informational: cleave targeting is counted by extraTargets'],
    ['buffDuration', 'informational: the buff itself is modelled where it applies'],
    // Registry bookkeeping for the coverage report, not runtime behaviour.
    ['derivedFrom', 'coverage metadata'], ['issue', 'coverage metadata'],
    ['modeled', 'coverage metadata'], ['unmodeled', 'coverage metadata'],
    ['warnings', 'coverage metadata'], ['withPassive', 'coverage metadata'],
  ]);

  const dead = [...declared]
    .filter((k) => !METADATA.has(k))
    .filter((k) => !KNOWN_UNCONSUMED.has(k))
    .filter((k) => !engineSrc.includes(k))
    .sort();

  assert.deepEqual(dead, [], `content fields no engine path reads: ${dead.join(', ')}`);
});

test('ability ranks follow the level', () => {
  /*
   * Every champion previously had rank 5 abilities at level 1, so any
   * evaluation below 18 -- every lane matchup, every comparison at a power
   * spike -- used damage the champion could not yet deal.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const qAt = (level) => {
    const unit = engine.build({ champion: 'annie', level, items: [] });
    return { ranks: unit.ranks, q: unit.abilityDamage('q', 'TotalDamage', { target }) };
  };

  const one = qAt(1);
  assert.equal(one.ranks.q, 1, 'one point at level one');
  assert.equal(one.ranks.r, 0, 'no ultimate before level six');

  assert.equal(qAt(6).ranks.r, 1, 'ultimate unlocks at six');
  assert.equal(qAt(11).ranks.r, 2);
  assert.equal(qAt(16).ranks.r, 3);

  const full = qAt(18);
  assert.deepEqual(full.ranks, { q: 5, w: 5, e: 5, r: 3 }, 'all points spent at eighteen');
  assert.ok(full.q > one.q * 2, 'a maxed ability outdamages a single point');

  // Explicit ranks still win, for callers who know the max order.
  const forced = engine.build({
    champion: 'annie', level: 1, items: [], ranks: { q: 5, w: 5, e: 5, r: 3 },
  });
  assert.equal(forced.ranks.q, 5);
});

test('a max order spends points the way the game allows', () => {
  const at = (level, order) => ENGINE_ASSUMPTIONS.ranksAtLevel(level, order);

  // Levels 1-3 put one point in each basic, in max order.
  assert.deepEqual(at(1, 'wqe'), { q: 0, w: 1, e: 0, r: 0 });
  assert.deepEqual(at(2, 'wqe'), { q: 1, w: 1, e: 0, r: 0 });
  assert.deepEqual(at(3, 'wqe'), { q: 1, w: 1, e: 1, r: 0 });

  // AD Yunara maxes Q, AP Yunara maxes W: at eleven that is Q5/W3 against W5/Q3.
  assert.deepEqual(at(11, 'qwe'), { q: 5, w: 3, e: 1, r: 2 });
  assert.deepEqual(at(11, 'wqe'), { q: 3, w: 5, e: 1, r: 2 });

  // Rank 5 needs level 9, so a Q max still puts level 8 into the second ability.
  assert.deepEqual(at(8, 'qwe'), { q: 4, w: 2, e: 1, r: 1 });
  assert.deepEqual(at(9, 'qwe'), { q: 5, w: 2, e: 1, r: 1 });

  for (const order of ['qwe', 'qew', 'wqe', 'weq', 'eqw', 'ewq']) {
    let prev = { q: 0, w: 0, e: 0, r: 0 };
    for (let level = 1; level <= 18; level++) {
      const r = at(level, order);
      const cap = Math.min(5, Math.ceil(level / 2));
      assert.equal(r.q + r.w + r.e + r.r, level, `${order} spends one point per level (${level})`);
      assert.equal(r.r, at(level).r, `${order} levels the ultimate at 6/11/16 (${level})`);
      for (const k of ['q', 'w', 'e']) {
        assert.ok(r[k] <= cap, `${order} ${k} ${r[k]} over the level ${level} cap`);
        assert.ok(r[k] >= prev[k], `${order} ${k} never loses a rank`);
      }
      prev = r;
    }
    assert.deepEqual(prev, { q: 5, w: 5, e: 5, r: 3 });
  }
});

test('max orders are read loosely and rejected when wrong', () => {
  assert.equal(normalizeMaxOrder(null), null);
  assert.equal(normalizeMaxOrder(''), null);
  assert.deepEqual(normalizeMaxOrder('WQE'), ['w', 'q', 'e']);
  assert.deepEqual(normalizeMaxOrder('w>q>e'), ['w', 'q', 'e']);
  assert.deepEqual(normalizeMaxOrder('e,w'), ['e', 'w', 'q'], 'the missing ability goes last');
  assert.deepEqual(normalizeMaxOrder(['q', 'e']), ['q', 'e', 'w']);
  for (const bad of ['qq', 'qwr', 'abc', 'qwee']) {
    assert.throws(() => normalizeMaxOrder(bad), /Invalid max order/, bad);
  }
});

test('a unit derives its ranks from its max order', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const w = (maxOrder) => {
    const unit = engine.build({ champion: 'yunara', level: 11, items: [], maxOrder });
    return { unit, dmg: unit.abilityDamage('w', 'Calc_Damage_Initial', { target }) };
  };
  const q = w('qwe');
  const ap = w('wqe');
  assert.deepEqual(q.unit.maxOrder, ['q', 'w', 'e']);
  assert.equal(q.unit.ranks.w, 3);
  assert.equal(ap.unit.ranks.w, 5);
  assert.ok(ap.dmg > q.dmg * 1.4, `W at rank 5 (${ap.dmg}) well above rank 3 (${q.dmg})`);

  // No order is today's even spread; explicit ranks still beat an order.
  assert.deepEqual(w(null).unit.ranks, ENGINE_ASSUMPTIONS.ranksAtLevel(11));
  const forced = engine.build({
    champion: 'yunara', level: 11, maxOrder: 'wqe', ranks: { q: 5, w: 1, e: 1, r: 2 },
  });
  assert.equal(forced.ranks.w, 1);
});

test('the optimizers score candidates at the max order they are given', () => {
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50 });
  const common = {
    engine, champion: 'yunara', target, level: 11, slots: 1, beam: 1,
    requireBoots: false, multiStart: false, candidates: [engine.dataset.items[3115]],
  };
  const q = optimizeBuild({ ...common, maxOrder: 'qwe' });
  const w = optimizeBuild({ ...common, maxOrder: 'wqe' });
  assert.notEqual(q.score, w.score, 'the same item scores differently at a different max order');
});

test('share links carry the max order and stay readable without one', () => {
  const row = { champion: 'yunara', items: [3115, null, 3020], runes: [8005, 8009], maxOrder: 'wqe' };
  const link = encodeBenchRow(row);
  assert.equal(link, 'yunara:3115,,3020:8005,8009:wqe');
  assert.deepEqual(decodeBenchRow(link), { ...row });

  // A link made before the option existed decodes to the even spread.
  assert.equal(encodeBenchRow({ ...row, maxOrder: '' }), 'yunara:3115,,3020:8005,8009');
  assert.equal(decodeBenchRow('yunara:3115,,3020:8005,8009').maxOrder, '');
  // A garbled order is dropped, not trusted.
  assert.equal(decodeBenchRow('yunara:3115::qq').maxOrder, '');
  assert.equal(maxOrderKey('W>Q'), 'wqe');
});

test('every boots-like item is treated as boots', () => {
  /*
   * Gunmetal Greaves is tagged `NonbootsMovement` while costing 1100 gold and
   * granting the same 45 flat move speed as every other pair, so a tag-only
   * test let it be bought alongside real boots and the "one pair" rule was
   * leaky for exactly that item.
   */
  const bootLike = candidateItems(engine.dataset, engine.registry, 'yunara', { level: 18 })
    .filter((i) => (i.stats.moveSpeedFlat ?? 0) >= 40);
  assert.ok(bootLike.length >= 5, 'precondition: the pool contains boots');

  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const r = optimizeBuild({
    engine, champion: 'yunara', target, objective: 'damage',
    slots: 6, beam: 3, maxGold: 8000,
  });
  const boots = r.items.filter((id) => {
    const it = engine.dataset.items[id];
    return (it.tags ?? []).includes('Boots') || (it.stats.moveSpeedFlat ?? 0) >= 40;
  });
  assert.equal(boots.length, 1, 'exactly one pair, under a gold budget too');
  assert.ok(r.path.reduce((a, s) => Math.max(a, s.gold), 0) <= 8000, 'budget respected');
});

test('burst builds match the damage type the kit deals', () => {
  /*
   * Burst is the objective that should track a kit's own damage type, because
   * it is the number for killing one target and a champion kills with what
   * their kit does. Sustained damage is a different question and may
   * legitimately answer with attack speed and cleave on a champion whose
   * abilities sit on long cooldowns.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const mismatches = [];

  for (const champion of ['darius', 'ahri', 'caitlyn', 'veigar', 'garen', 'lux', 'yasuo', 'annie']) {
    const kit = championDamageProfile(engine.dataset, engine.registry, champion, { level: 18 });
    /*
     * Six slots, because three was not the build anyone is handed and the gap
     * hid a real failure: Ahri's full burst recommendation came back 93%
     * physical while the three-item one stayed magic. Attack uptime used to be
     * measured off the built unit, so a mage in critical strike items had no
     * ability power, her abilities shrank, and she was credited with a
     * marksman's time spent attacking -- the build arguing for itself.
     */
    const built = optimizeBuild({
      engine, champion, target, objective: 'burst', slots: 6, beam: 3,
    }).best.damageProfile;
    if (kit.physical >= 0.5 && built.physical < 0.5) mismatches.push(`${champion}: physical kit, magic build`);
    if (kit.magic >= 0.5 && built.magic < 0.5) mismatches.push(`${champion}: magic kit, physical build`);
  }
  assert.deepEqual(mismatches, []);
});

test('defensive builds respond to the enemy damage split', () => {
  /*
   * The whole point of a threat analysis: against a team dealing mostly magic
   * damage the build should buy magic resistance, and against a physical team,
   * armour. The optimizer ignored the split entirely and weighted both equally,
   * so `--vs` changed the target's numbers but never the shape of the answer.
   */
  const vs = (aliases) => {
    const threat = analyseThreat(engine.dataset, engine.registry, aliases, { level: 18 });
    const target = threatTarget(engine.dataset, threat, { immortal: true });
    target.threat = threat;
    const r = optimizeBuild({
      engine, champion: 'malphite', target, objective: 'survivability', slots: 4, beam: 3,
    });
    let armour = 0;
    let magic = 0;
    for (const id of r.items) {
      const s = engine.dataset.items[id].stats;
      armour += s.armor ?? 0;
      magic += s.magicResist ?? 0;
    }
    return { armour, magic };
  };

  const apTeam = vs(['ahri', 'lux', 'veigar', 'thresh', 'brand']);
  const adTeam = vs(['darius', 'caitlyn', 'leesin', 'garen', 'yasuo']);

  assert.ok(apTeam.magic > apTeam.armour,
    `against a magic team the build should favour magic resist (got ${apTeam.magic} MR vs ${apTeam.armour} armour)`);
  assert.ok(adTeam.armour > adTeam.magic,
    `against a physical team the build should favour armour (got ${adTeam.armour} armour vs ${adTeam.magic} MR)`);
});

test('enemy penetration lowers what a point of resistance is worth', () => {
  /*
   * Effective health was computed as though nobody penetrates, so armour and
   * magic resistance were valued identically against a team holding Void Staff
   * and one holding nothing. Against heavy penetration, raw health is the
   * better buy, and the search should say so.
   */
  const build = (items) => {
    const threat = analyseThreat(engine.dataset, engine.registry,
      ['ahri', 'lux', 'veigar', 'brand', 'thresh'], { level: 18, items });
    const target = threatTarget(engine.dataset, threat, { immortal: true });
    target.threat = threat;
    return {
      threat,
      r: optimizeBuild({
        engine, champion: 'malphite', target, objective: 'survivability', slots: 4, beam: 3,
      }),
    };
  };

  const voidStaff = Object.values(engine.dataset.items).find((i) => i.name === 'Void Staff').id;
  const bare = build([]);
  const pen = build([voidStaff]);

  assert.equal(bare.threat.defenses.avgPercentMagicPen, 0, 'unitemised enemies penetrate nothing');
  assert.ok(pen.threat.defenses.avgPercentMagicPen > 0.2, 'Void Staff is counted');
  assert.ok(
    pen.r.best.survivability.effectiveDamageAbsorbed
      < bare.r.best.survivability.effectiveDamageAbsorbed,
    'the same champion survives less against penetration',
  );
});

test('form variants are limited to champions that actually have two forms', () => {
  /*
   * The alternate-form merge matched any bin entry whose icon shared the
   * champion's alias, which caught Ashe's per-rank Volley entries and Dr.
   * Mundo's recast. Since variants are evaluated as a maximum, that made her W
   * report rank 5 damage at every rank -- 319 instead of 200 at level 18, and
   * 84 at rank zero. Only slots Riot names for two forms are merged.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const spec = engine.registry.abilitySpec('ashe', 'w');
  const unit = engine.build({ champion: 'ashe', level: 18, items: [] });
  const hit = spec.hits[0];
  const withAlts = unit.abilityDamage('w', hit.calc, {
    target, alternatives: hit.alternatives, ceiling: true,
  });
  const base = unit.abilityDamage('w', hit.calc, { target });
  assert.equal(withAlts, base, 'Ashe has one form, so no variant may inflate her W');

  // Gnar does have two, and at the ceiling the higher form is the one that counts.
  const gnar = engine.build({ champion: 'gnar', level: 18, items: [] });
  const gq = engine.registry.abilitySpec('gnar', 'q').hits[0];
  assert.ok((gq.alternatives ?? []).length, 'Gnar Q carries its mega form');
  const gnarBase = gnar.abilityDamage('q', gq.calc, { target });
  assert.ok(
    gnar.abilityDamage('q', gq.calc, { target, alternatives: gq.alternatives, ceiling: true })
      > gnarBase,
    'the mega form is the larger and should be taken at the ceiling',
  );
  assert.equal(
    gnar.abilityDamage('q', gq.calc, { target, alternatives: gq.alternatives }),
    gnarBase,
    'but not in the simulation, where he is not always mega',
  );
});

test('declared variants raise only the ceiling; extra hits raise both', () => {
  /*
   * The two tables express different mechanics and must not be confused. An
   * alternative is one casting resolving differently -- a Fury-empowered
   * Renekton strike -- so it belongs to potential damage and not to the
   * simulation, where he is not empowered on every cast. An extra hit is a
   * second cast that genuinely lands, so it belongs to both.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const renekton = engine.build({ champion: 'renekton', level: 18, items: [] });
  const q = engine.registry.abilitySpec('renekton', 'q').hits[0];

  assert.deepEqual(q.alternatives, ['EmpDamage'], 'the empowered strike is declared');
  assert.ok(
    renekton.abilityDamage('q', q.calc, { target, alternatives: q.alternatives, ceiling: true })
      > renekton.abilityDamage('q', q.calc, { target }),
    'the ceiling takes the empowered value',
  );
  assert.equal(
    renekton.abilityDamage('q', q.calc, { target, alternatives: q.alternatives }),
    renekton.abilityDamage('q', q.calc, { target }),
    'the simulation does not',
  );

  // Akali's recast shuriken is a second cast, so it is a hit of its own.
  const akaliE = engine.registry.abilitySpec('akali', 'e');
  assert.equal(akaliE.hits.length, 2, 'both casts are counted');
  assert.ok(akaliE.hits.some((h) => h.calc === 'E2DamageCalc'));
});

test('every hydra deals its cleave', () => {
  /*
   * Stridebreaker, Profane Hydra and Ravenous Hydra each declared extra targets
   * and no damage, so the cleave they are bought for contributed nothing and
   * the active was a note in the spec. Titanic Hydra emitted its splash once
   * rather than for each extra target it declares, which put it below the
   * others despite being the one with a second empowered cleave.
   *
   * They cost within a few hundred gold of one another and do the same job, so
   * a large spread between them is a modelling fault rather than a balance
   * observation.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const id = (n) => Object.values(engine.dataset.items).find((i) => i.name === n).id;
  const base = evaluateBuild(
    engine.build({ champion: 'darius', level: 18, items: [] }),
    target, { duration: 10, registry: engine.registry },
  ).potentialDps;

  const values = ['Titanic Hydra', 'Profane Hydra', 'Ravenous Hydra', 'Stridebreaker']
    .map((n) => evaluateBuild(
      engine.build({ champion: 'darius', level: 18, items: [id(n)] }),
      target, { duration: 10, registry: engine.registry },
    ).potentialDps);

  /*
   * 1.3x rather than the 1.5x this was first written with: Darius's base now
   * includes Hemorrhage and Noxian Might, which were missing, so the same
   * cleave is a smaller multiple of a larger kit.
   */
  for (const v of values) assert.ok(v > base * 1.3, 'a hydra must add substantial area damage');
  assert.ok(Math.max(...values) / Math.min(...values) < 1.5,
    `hydras should land in one band, got ${values.map((v) => v.toFixed(0)).join(', ')}`);
});

test('situational context is reachable and changes the numbers', () => {
  /*
   * Sixteen config keys steer the model -- stack counts, own health, game time
   * -- and for most of the project only one of them could be set from the
   * command line. `selfHealthPct` alone decides Last Stand's amplifier, Olaf's
   * attack speed and Second Wind's healing.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const at = (selfHealthPct) => {
    const unit = engine.build({ champion: 'olaf', level: 18, items: [], config: { selfHealthPct } });
    return {
      attackSpeed: unit.stats.totalAttackSpeed(),
      potential: evaluateBuild(unit, target, { duration: 10, registry: engine.registry }).potentialDps,
    };
  };

  const healthy = at(1);
  const wounded = at(0.25);
  assert.ok(wounded.attackSpeed > healthy.attackSpeed, 'Berserker Rage scales on missing health');
  assert.ok(wounded.potential > healthy.potential, 'and that reaches the metric');

  // Stack counts are reachable the same way.
  const id = Object.values(engine.dataset.runes.perks).find((p) => p.name === 'Conqueror').id;
  const stacked = engine.build({
    champion: 'darius', level: 18, items: [], runes: [id], config: { conquerorStacks: 12 },
  });
  const unstacked = engine.build({
    champion: 'darius', level: 18, items: [], runes: [id], config: { conquerorStacks: 0 },
  });
  assert.ok(stacked.stats.totalOf('attackDamage') > unstacked.stats.totalOf('attackDamage'));
});

test('situational context reaches the build search', () => {
  /*
   * The search built every candidate unit with the window length alone and
   * dropped the rest of the context, so a recommendation asked for at a quarter
   * health was computed for a champion at full. Olaf is the clearest case: his
   * passive is attack speed from missing health, so the whole build should look
   * different.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const at = (config) => optimizeBuild({
    engine, champion: 'olaf', target, objective: 'damage', slots: 2, beam: 2, config,
  }).best.potentialDps;

  assert.ok(at({ selfHealthPct: 0.25 }) > at({}) * 1.1,
    'a wounded Olaf should be given a different answer from a healthy one');
});

test('a kit that adds damage to every attack counts on the attack side', () => {
  /*
   * Kai'Sa's Plasma, Warwick's Eternal Hunger and Nocturne's Umbra Blades are
   * declared through the `effect` hook rather than as ability flags, so they
   * appeared on neither side of the uptime ledger: not as attack-driven
   * abilities, and not as attack damage. Champions who do nothing but attack
   * read as casters and were given a caster's uptime.
   *
   * The fix is the measurement, not a flag: a passive that merely rewards
   * attacking should not make Orianna an auto-attacker, and her abilities still
   * dominate her damage.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const uptime = (champion) => attackUptimeFor(
    engine.build({ champion, level: 18, items: [] }), target,
  ).uptime;

  assert.ok(uptime('kaisa') > 0.4, 'an on-hit marksman is not a caster');
  assert.ok(uptime('warwick') > uptime('annie'), 'nor is an on-hit fighter');
  assert.ok(uptime('orianna') < uptime('kaisa'),
    'but a mage whose passive rewards attacking is still a mage');
  assert.ok(uptime('annie') <= 0.25, 'a real caster is unaffected');
});

test('damage aimed at other enemies never lands on a single target', () => {
  /*
   * Runaan's bolts fly at enemies *near* the target, so against one dummy they
   * reach nobody. Emitted as ordinary on-hit damage they were dealt to that
   * dummy anyway, reaching 22% of Yunara's simulated output from an item that
   * should have contributed only its attack speed and critical strike chance.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const id = (n) => Object.values(engine.dataset.items)
    .filter((i) => i.name === n && i.id < 100000).sort((a, b) => a.id - b.id)[0].id;

  const sim = engine.simulate({
    unit: engine.build({
      champion: 'yunara', level: 18,
      items: [id('Infinity Edge'), id("Runaan's Hurricane"), id('Yun Tal Wildarrows')],
    }),
    target,
    duration: 10,
  });
  assert.ok(!sim.breakdown.some((r) => r.source === 'Bolts'),
    'no bolt may damage the only target in the fight');

  // It still counts toward the multi-target ceiling, which is what it is for.
  const m = evaluateBuild(
    engine.build({
      champion: 'yunara', level: 18,
      items: [id('Infinity Edge'), id("Runaan's Hurricane"), id('Yun Tal Wildarrows')],
    }),
    target, { duration: 10, registry: engine.registry },
  );
  assert.ok(m.potentialBreakdown.some((r) => r.source === 'Bolts'),
    'but it belongs in the multi-target total');
});

test('hybrid opens both halves of the shop without disturbing single-type kits', () => {
  /*
   * The derived filter picks a side from the kit's damage profile, which for a
   * champion dealing 96% magic removes every attack damage item before the
   * search starts -- so Yunara, whose autos are physical and whose on-hit
   * passive scales with attack damage, could not be given the mixed build that
   * beats both pure ones.
   *
   * It stays opt-in rather than becoming the default because the filter earns
   * its place elsewhere: see the Lux note below.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const run = (champion, style) => optimizeBuild({
    engine, champion, target, objective: 'dps', slots: 4, beam: 3, style,
  });

  // Champions with one clear damage type are unaffected by opening both.
  for (const champion of ['annie', 'caitlyn', 'darius']) {
    assert.deepEqual(
      run(champion, 'hybrid').itemNames, run(champion, 'auto').itemNames,
      `${champion} should get the same build either way`,
    );
  }

  /*
   * Hybrid is a superset of both pools, so it can never score worse -- and on a
   * four item build it ties the attack damage one exactly, because the mixed
   * build only pulls ahead once there are enough slots for the boots to differ.
   * Asserting a strict win at four slots was wrong about the feature rather
   * than about the code.
   */
  const at = (style, slots) => optimizeBuild({
    engine, champion: 'yunara', target, objective: 'dps', slots, beam: 2, style,
  }).best.potentialDps;

  assert.ok(at('hybrid', 4) >= at('ap', 4));
  assert.ok(at('hybrid', 4) >= at('ad', 4));
  assert.ok(at('hybrid', 6) > at('ap', 6), 'a full mixed build beats the pure magic one');
});

test('a larger candidate pool never produces a worse build', () => {
  /*
   * The open pool is a superset of every narrowed one, so it cannot score
   * worse. It did: Yunara's burst read 7,897 with every item available against
   * 8,204 with only the attack damage half, which is the signature of a beam
   * too narrow to carry the right partial build through the extra candidates.
   *
   * Opening both halves doubled the pool to around 110 and the fixed default of
   * 4 had not moved with it. The invariant is worth asserting directly, because
   * it catches search quality failing without anyone having to know what the
   * right answer was.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const best = (style, objective) => optimizeBuild({
    engine, champion: 'yunara', target, objective, slots: 6, beam: 4, style,
  });

  for (const objective of ['burst', 'damage', 'dps']) {
    const open = best(undefined, objective);
    for (const style of ['ap', 'ad']) {
      const narrowed = best(style, objective);
      assert.ok(open.poolSize > narrowed.poolSize, 'the open pool is larger');
      const openScore = objective === 'burst' ? open.best.burstDamage
        : objective === 'dps' ? open.best.realisedDps : open.best.potentialDps;
      const narrowScore = objective === 'burst' ? narrowed.best.burstDamage
        : objective === 'dps' ? narrowed.best.realisedDps : narrowed.best.potentialDps;
      assert.ok(openScore >= narrowScore * 0.999,
        `${objective}: open pool scored ${openScore.toFixed(0)} against ${style} at ${narrowScore.toFixed(0)}`);
    }
  }
});

test('no single swap improves a finished build', () => {
  /*
   * The postcondition of the swap pass, checked the same way the pass works:
   * every legal one-item replacement of the finished build must score no
   * better. If the pass stops running or skips a slot, a swap turns up here.
   */
  const target = engine.target({ health: 2400, armor: 180, magicResist: 110, immortal: true });
  const params = {
    engine, champion: 'yunara', target, objective: 'damage', slots: 6, beam: 4,
    level: 18, duration: 10,
  };
  const built = optimizeBuild(params);
  const pool = candidateItems(engine.dataset, engine.registry, 'yunara', { level: 18 });

  const score = (items) => {
    const unit = engine.build({
      champion: 'yunara', level: 18, items, config: { duration: 10 },
    });
    return evaluateBuild(unit, target, { duration: 10, registry: engine.registry }).effectiveDps;
  };
  const baseline = score(built.items);

  for (let i = 0; i < built.items.length; i++) {
    const current = engine.dataset.items[built.items[i]];
    for (const item of pool) {
      if (built.items.includes(item.id)) continue;
      // Boots swap only for boots, so the build keeps exactly one pair.
      if (isBoots(current) !== isBoots(item)) continue;
      /*
       * And the swap has to be legal. Mortal Reminder outscores Blade of The
       * Ruined King in this build by 2%, but the build already holds Lord
       * Dominik's Regards and Riot caps that group at one -- it is not a build
       * anyone could buy, so it is not an improvement the search missed.
       */
      const rest = built.items.filter((_, j) => j !== i);
      if (!groupsAllow(engine.dataset, rest, item)) continue;
      const items = built.items.map((id, j) => (j === i ? item.id : id));
      let got;
      try { got = score(items); } catch { continue; }
      assert.ok(got <= baseline * 1.001,
        `swapping ${current.name} for ${item.name} scores ${got.toFixed(0)} `
        + `against the recommended ${baseline.toFixed(0)}`);
    }
  }
});

test('a build never holds two items from one exclusivity group', () => {
  /*
   * Riot caps each item group with `mMaxGroupOwnable`. The armour-penetration
   * family -- Terminus, Lord Dominik's Regards, Mortal Reminder, Black Cleaver,
   * Last Whisper, Serylda's Grudge -- shares one capped at a single item, which
   * their tooltips call Fatality.
   *
   * None of it was extracted, so the search paired them freely and recommended
   * builds that cannot be bought. Every recommendation is checked rather than
   * that one family, because the same cap governs 307 other groups.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });

  // The family exists and is capped, or the rest of this proves nothing.
  const named = (n) => Object.values(engine.dataset.items)
    .filter((i) => i.name === n && i.id < 100000).sort((a, b) => a.id - b.id)[0];
  const shared = named('Terminus').itemGroups.filter((g) => g.max === 1)
    .map((g) => g.group)
    .filter((g) => named("Lord Dominik's Regards").itemGroups.some((h) => h.group === g));
  assert.ok(shared.length > 0, 'Terminus and Lord Dominik share a capped group');

  for (const champion of ['yunara', 'caitlyn', 'darius']) {
    for (const objective of ['damage', 'dps', 'burst']) {
      const r = optimizeBuild({
        engine, champion, target, objective, slots: 6, beam: 3,
      });
      const held = new Map();
      for (const id of r.items) {
        for (const { group, max } of engine.dataset.items[id].itemGroups ?? []) {
          const n = (held.get(group) ?? 0) + 1;
          held.set(group, n);
          assert.ok(n <= max,
            `${champion}/${objective} holds ${n} of group ${group}, which allows ${max}`);
        }
      }
    }
  }
});
