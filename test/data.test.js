import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import { rankIndex } from '../src/data/calc.js';
import { rolesFromDescription, percentBasisFrom } from '../src/data/extract.js';

let engine;
before(async () => { engine = await createEngine(); });

test('rank arrays use the validated length-dependent indexing', () => {
  // Validated against 719 ground-truth cooldown/cost pairs across all
  // champions: 7+ entry arrays are 1-indexed, 6 entry arrays are 0-indexed.
  assert.equal(rankIndex(7, 1), 1);
  assert.equal(rankIndex(7, 5), 5);
  assert.equal(rankIndex(6, 1), 0);
  assert.equal(rankIndex(6, 5), 4);
});

test('Caitlyn Q resolves to its real per-rank values', () => {
  const dummy = engine.target({ health: 2000 });
  const base = [];
  const ratio = [];
  for (let r = 1; r <= 5; r++) {
    const zero = engine.build({ champion: 'caitlyn', level: 1, ranks: { q: r } });
    zero.stats.base.attackDamage = 0;
    base.push(Math.round(zero.abilityDamage('q', 'InitialDamage', { target: dummy })));

    const withAd = engine.build({ champion: 'caitlyn', level: 1, ranks: { q: r } });
    withAd.stats.base.attackDamage = 100;
    const v = withAd.abilityDamage('q', 'InitialDamage', { target: dummy });
    ratio.push(Math.round(v - base[r - 1]));
  }
  assert.deepEqual(base, [50, 90, 130, 170, 210]);
  assert.deepEqual(ratio, [125, 145, 165, 185, 205]);
});

test('damage type is derived from tooltip markup, not assumed', () => {
  const roles = rolesFromDescription(
    '<physicalDamage>@InitialDamage@ physical damage</physicalDamage> and ' +
    '<magicDamage>@NetDamage@ magic</magicDamage>');
  assert.equal(roles.InitialDamage.role, 'physical');
  assert.equal(roles.NetDamage.role, 'magic');
  assert.equal(roles.InitialDamage.kind, 'damage');
});

test('Vayne W is true damage scaling on target max health', () => {
  const champ = engine.dataset.champions.vayne;
  const w = champ.spells.find((s) => s.slot === 'w');
  const calc = w.damageCalcs.find((c) => c.name === 'TotalDamage');
  assert.equal(calc.type, 'true');
  assert.equal(calc.isPercent, true);
  assert.equal(calc.percentOf, 'maxHealth');

  // 10% of max health at rank 5.
  const unit = engine.build({ champion: 'vayne', level: 18, ranks: { w: 5 } });
  const target = engine.target({ health: 3000 });
  assert.equal(Math.round(unit.abilityDamage('w', 'TotalDamage', { target })), 300);
});

test('percentage basis is read from the words after the placeholder', () => {
  assert.equal(percentBasisFrom('@X@ max Health true damage', 'X'), 'maxHealth');
  assert.equal(percentBasisFrom('@X@ missing Health magic damage', 'X'), 'missingHealth');
  assert.equal(percentBasisFrom("@X@ of the target's max Health", 'X'), 'maxHealth');
  assert.equal(percentBasisFrom('@X@ physical damage', 'X'), null);
});

test('every damage calculation in the game evaluates to a finite number', () => {
  const target = engine.target({ health: 2000, armor: 100, magicResist: 50 });
  const failures = [];
  for (const champ of Object.values(engine.dataset.champions)) {
    const unit = engine.build({ champion: champ.alias, level: 18 });
    for (const spell of champ.spells) {
      for (const calc of spell.damageCalcs) {
        let v;
        try {
          v = unit.abilityDamage(spell.slot, calc.name, { target });
        } catch (e) {
          failures.push(`${champ.alias}.${spell.slot}.${calc.name}: ${e.message}`);
          continue;
        }
        if (!Number.isFinite(v)) {
          failures.push(`${champ.alias}.${spell.slot}.${calc.name}: ${v}`);
        }
      }
    }
  }
  assert.deepEqual(failures, [], `non-finite damage calcs:\n${failures.join('\n')}`);
});

test('no champion is missing base stats', () => {
  const required = ['hp', 'ad', 'adPerLevel', 'armor', 'mr', 'attackSpeed', 'attackSpeedRatio'];
  const bad = [];
  for (const c of Object.values(engine.dataset.champions)) {
    for (const k of required) {
      if (c.stats[k] === null || c.stats[k] === undefined) bad.push(`${c.alias}.${k}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('all hand-written specs still match the live patch', () => {
  assert.deepEqual(engine.registry.warnings, []);
});

test('every champion has its passive extracted', () => {
  /*
   * There is no naming convention for the passive spell in the bin: Rammus's
   * is `RammusP`, Malphite's `MalphiteShield`, Darius's `DariusHemoMarker`.
   * Matching on a name ending in "passive" silently dropped 42 of 173
   * champions, whose kits then read as having no passive at all. The character
   * record names it outright, so follow that instead.
   */
  const missing = Object.values(engine.dataset.champions)
    .filter((c) => !c.passive)
    .map((c) => c.name);
  assert.deepEqual(missing, []);
});

test("Rammus's passive converts resistances into attack damage", () => {
  // Spiked Shell is 15% of armour and 15% of magic resistance. Without it,
  // resistances buy him nothing but survivability and the search builds him
  // as a mage, because every one of his abilities deals magic damage.
  const at = (armor) => engine.build({
    champion: 'rammus', level: 18, items: [], config: { extraStats: { armor } },
  }).stats.totalOf('attackDamage');

  const base = at(0);
  assert.ok(at(300) > base, 'armour must raise attack damage');
  assert.ok(Math.abs((at(300) - base) - 45) < 1, '15% of 300 armour is 45 AD');
});
