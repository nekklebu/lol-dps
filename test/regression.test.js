import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import { evaluateBuild } from '../src/analysis/metrics.js';

/**
 * Regressions for bugs found by simulating Yunara, all of which were general
 * rather than champion-specific.
 */

let engine;
before(async () => { engine = await createEngine(); });

test('no ability can be cast faster than its cooldown', () => {
  // Yunara's W carries no cooldown field in Riot's data. Treating that as
  // "ready immediately" let the simulator cast it on every step: 1800 casts in
  // ten seconds, and a 29,000 DPS figure that looked authoritative.
  const target = engine.target({ health: 2800, armor: 90, magicResist: 60, immortal: true });
  const unit = engine.build({ champion: 'yunara', level: 18, items: [3031] });
  const res = engine.simulate({ unit, target, duration: 10 });

  for (const row of res.breakdown) {
    if (!row.source.startsWith('W ') && !row.source.startsWith('R ')) continue;
    assert.ok(row.hits <= 12,
      `${row.source} landed ${row.hits} hits in 10s, which implies a runaway cast loop`);
  }
  assert.ok(res.dps < 5000, `implausible DPS ${res.dps}: a runaway cast loop is back`);
});

test('every champion simulates to a plausible DPS', () => {
  // A blanket sanity bound across the roster: any champion exceeding it points
  // at a structural bug (runaway casts, a mis-scaled percentage) rather than a
  // balance outlier.
  const target = engine.target({ health: 2800, armor: 90, magicResist: 60, immortal: true });
  const bad = [];
  for (const champ of Object.values(engine.dataset.champions)) {
    const unit = engine.build({ champion: champ.alias, level: 18, items: [3031] });
    const res = engine.simulate({ unit, target, duration: 10 });
    if (!Number.isFinite(res.dps) || res.dps > 8000) {
      bad.push(`${champ.name}: ${Math.round(res.dps)} DPS`);
    }
  }
  assert.deepEqual(bad, [], `implausible DPS values:\n${bad.join('\n')}`);
});

test('a champion passive can contribute an amplifier effect', () => {
  // Yunara's passive turns critical strikes into bonus magic damage scaling
  // with ability power. It is not expressible as a `hits` entry, so without the
  // kit effect hook it contributed nothing -- which silently deleted the entire
  // reason to build ability power on her.
  const target = engine.target({ health: 2500, armor: 100, magicResist: 60, immortal: true });

  const measure = (ap) => {
    // Passed as part of the build rather than mutated in afterwards: metrics
    // rebuild the unit for the burst window and for the ceiling, and a
    // post-construction mutation does not survive that.
    const unit = engine.build({
      champion: 'yunara', level: 18, items: [3031],
      config: { extraStats: { abilityPower: ap, critChance: 0.5 } },
    });
    const m = evaluateBuild(unit, target, { registry: engine.registry, duration: 10 });
    const row = m.potentialBreakdown.find((r) => r.source.includes('Vow'));
    return row?.total ?? 0;
  };

  const base = measure(0);
  const withAp = measure(400);
  assert.ok(base > 0, 'passive must contribute damage at zero ability power');
  assert.ok(withAp > base * 2,
    `passive must scale with ability power: ${base} -> ${withAp}`);
});

test('self-cast abilities keep their damage radius', () => {
  // Self-centred abilities report castRange 0, so comparing radius against
  // range rejected every one of them. 16 abilities were wrongly classified as
  // single target, including Malphite's Ground Slam and Nasus's ultimate.
  const cases = [['malphite', 'e'], ['nasus', 'r'], ['jax', 'r']];
  for (const [alias, slot] of cases) {
    const spell = engine.dataset.champions[alias].spells.find((s) => s.slot === slot);
    assert.notEqual(spell.aoe.kind, 'single',
      `${alias}.${slot} is centred on the caster and should not read as single target`);
  }
});

test('an absurd radius is still rejected', () => {
  // Shen's Twilight Assault reports castRadius 35000, which cannot be a blast
  // radius; the absolute sanity bound must still catch it.
  const q = engine.dataset.champions.shen.spells.find((s) => s.slot === 'q');
  assert.equal(q.aoe.kind, 'single');
});

test('cross-spell tooltip references resolve to damage types', () => {
  // Form-swap champions describe their abilities with @spell.Other:Calc@
  // references. Matching only the bare form left Jayce, Gnar and Kha'Zix with
  // no derived damage type at all.
  for (const alias of ['jayce', 'gnar', 'khazix']) {
    const champ = engine.dataset.champions[alias];
    const typed = champ.spells.filter((s) => s.damageCalcs.length > 0);
    assert.ok(typed.length > 0,
      `${alias} should have at least one ability with a derived damage type`);
  }
});

/* ─────────────────────────────────── amplifier scoping */

test('amplifiers receive the damage type and source they are scoped by', () => {
  // The hook originally received only { unit, target, time }. Scoped amplifiers
  // therefore either over-applied to every damage type (Shadowflame raising
  // physical damage) or silently returned nothing at all when they branched on
  // source (Spear of Shojin contributing zero).
  const target = engine.target({ health: 2000, armor: 0, magicResist: 0 });
  target.currentHealth = 600; // below Shadowflame's health threshold

  const ampFor = (itemId, name, type, source) => {
    const unit = engine.build({ champion: 'kaisa', level: 18, items: [itemId] });
    // One damaging cast a second earlier, so a stacking amplifier has a stack.
    unit.state.abilityCastTimes = [4];
    const effect = unit.effects.find((e) => e.name === name);
    const out = effect?.amps?.({ unit, target, time: 5, type, source }) ?? [];
    return out.length ? out[0] : 0;
  };

  // Shadowflame: magic and true only.
  assert.ok(ampFor(4645, 'Shadowflame', 'magic', 'Auto Attack') > 0);
  assert.ok(ampFor(4645, 'Shadowflame', 'true', 'Auto Attack') > 0);
  assert.equal(ampFor(4645, 'Shadowflame', 'physical', 'Auto Attack'), 0,
    'Shadowflame must not amplify physical damage');

  // Abyssal Mask: magic only.
  assert.ok(ampFor(8020, 'Abyssal Mask', 'magic', 'Auto Attack') > 0);
  assert.equal(ampFor(8020, 'Abyssal Mask', 'physical', 'Auto Attack'), 0);
  assert.equal(ampFor(8020, 'Abyssal Mask', 'true', 'Auto Attack'), 0);

  // Spear of Shojin: abilities, never basic attacks.
  assert.ok(ampFor(3161, 'Spear of Shojin', 'physical', 'Q Icathian Rain') > 0,
    'Spear of Shojin must amplify ability damage');
  assert.equal(ampFor(3161, 'Spear of Shojin', 'physical', 'Auto Attack'), 0);

  // Hexoptics C44: basic attacks only.
  assert.ok(ampFor(2523, 'Hexoptics C44', 'physical', 'Auto Attack') > 0);
  assert.equal(ampFor(2523, 'Hexoptics C44', 'magic', 'Q Icathian Rain'), 0);
});

test('Shadowflame does not inflate a physical build', () => {
  // End to end: adding Shadowflame to a purely physical build must not raise
  // its physical damage, only whatever magic damage the kit already deals.
  const target = engine.target({ health: 2000, armor: 50, magicResist: 50, immortal: true });
  target.currentHealth = 500; // below the threshold

  const physicalOnly = (items) => {
    const unit = engine.build({ champion: 'caitlyn', level: 18, items });
    const m = evaluateBuild(unit, target, { registry: engine.registry, duration: 10 });
    return m.potentialBreakdown
      .filter((r) => r.type === 'physical')
      .reduce((a, r) => a + r.total, 0);
  };

  const withoutItem = physicalOnly([3031]);
  const withItem = physicalOnly([3031, 4645]);
  assert.ok(Math.abs(withItem - withoutItem) < 1,
    `Shadowflame changed physical damage ${withoutItem} -> ${withItem}`);
});

/* ─────────────────────────────────── ceiling semantics */

test('potential damage assumes situational conditions are met', () => {
  // `potential damage` is defined as the ceiling: the most a build can produce
  // with everything connecting. A threshold passive that never fires because
  // the dummy sits at full health is not a ceiling, it is an omission.
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });

  const ldr = engine.build({ champion: 'caitlyn', level: 18, items: [3036] });
  const effect = ldr.effects.find((e) => e.name === "Lord Dominik's Regards");
  const ctx = { unit: ldr, target, time: 1, type: 'physical', source: 'Auto Attack' };

  const simulated = effect.amps({ ...ctx })[0] ?? 0;
  const ceiling = effect.amps({ ...ctx, ceiling: true })[0] ?? 0;
  assert.equal(simulated, 0, 'a dummy with no bonus health gives Giant Slayer nothing');
  assert.ok(ceiling > 0, 'the ceiling must assume a target worth the item');
});

test('a ceiling does not bypass mechanical restrictions', () => {
  // Assuming conditions are met must not erase what an item fundamentally is.
  // Shadowflame amplifies magic and true damage; that is a property of the
  // item, not a situation, so it stays scoped even at the ceiling.
  const target = engine.target({ health: 2400, armor: 0, magicResist: 0, immortal: true });
  // Below the threshold: the health condition is read, not assumed, at the ceiling too.
  target.currentHealth = 500;
  const unit = engine.build({ champion: 'annie', level: 18, items: [4645] });
  const effect = unit.effects.find((e) => e.name === 'Shadowflame');
  const at = (type) => effect.amps({
    unit, target, time: 1, type, source: 'Q Disintegrate', ceiling: true,
  });

  assert.ok(at('magic').length > 0, 'magic damage is amplified');
  assert.deepEqual(at('physical'), [], 'physical damage must never be amplified');
});

test('conditional builds show a lower execution ratio', () => {
  // The gap between potential and realised now carries meaning: it is how much
  // of a build depends on its conditions actually being met.
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });

  const ratio = (items, runes) => {
    const unit = engine.build({ champion: 'caitlyn', level: 18, items, runes });
    return evaluateBuild(unit, target, { registry: engine.registry, duration: 10 })
      .executionRatio;
  };

  const plain = ratio([3031, 3006], []);
  const conditional = ratio([3031, 3036, 4645], [8014]);
  assert.ok(conditional < plain,
    `a condition-heavy build should realise less of its ceiling: ${conditional} vs ${plain}`);
});

/* ─────────────────────────────────── rune page legality */

test('recommended rune pages are legal', async () => {
  const { optimizeRunes } = await import('../src/analysis/optimize.js');
  const { validateRunePage } = await import('../src/analysis/runes.js');
  // Runes were previously chosen from a flat pool, producing pages with two
  // keystones, three trees, missing rows and no stat shards -- sets no player
  // could equip, so any damage figure attached to them was meaningless.
  const target = engine.target({ health: 2800, armor: 90, magicResist: 60, immortal: true });
  for (const champ of ['caitlyn', 'annie', 'zed', 'yunara', 'darius']) {
    const page = optimizeRunes({
      engine, champion: champ, target, objective: 'damage', items: [3031],
    });
    const problems = validateRunePage(engine.dataset, page.runes);
    assert.deepEqual(problems, [], `${champ} page is illegal: ${problems.join('; ')}`);

    const kinds = page.layout.map((l) => l.kind);
    assert.equal(kinds.filter((k) => k === 'keystone').length, 1,
      `${champ} must take exactly one keystone`);
    assert.equal(kinds.filter((k) => k === 'shard').length, 3,
      `${champ} must take exactly three stat shards`);
    assert.equal(kinds.filter((k) => k === 'minor').length, 5,
      `${champ} must take three primary minors and two secondary minors`);
  }
});

test('runes absent from every tree are not selectable', async () => {
  const { selectableRunes } = await import('../src/analysis/runes.js');
  // Predator exists in the perk data but sits in no current tree, so it cannot
  // be equipped. It was previously chosen because placement was optional.
  const selectable = selectableRunes(engine.dataset, engine.registry);
  assert.ok(!selectable.includes(8124), 'Predator is not in any tree this patch');
});

/* ─────────────────────────────────── attack uptime */

test('attack uptime separates auto-attackers from casters', async () => {
  const { deriveAttackUptime } = await import('../src/engine/uptime.js');
  // Every champion previously attacked continuously, which handed attack-gated
  // keystones to mages: Press the Attack won on Annie, who is 95% abilities.
  const target = engine.target({ health: 2800, armor: 90, magicResist: 60, immortal: true });
  const uptime = (champ) => deriveAttackUptime(
    engine.build({ champion: champ, level: 18, items: [3031] }), target).uptime;

  for (const marksman of ['caitlyn', 'vayne', 'kogmaw']) {
    assert.ok(uptime(marksman) > 0.8, `${marksman} should attack nearly continuously`);
  }
  for (const caster of ['annie', 'lux', 'veigar']) {
    assert.ok(uptime(caster) < 0.5, `${caster} should not be modelled as an auto-attacker`);
  }
  // Empowering a single attack is not an attack pattern.
  assert.ok(uptime('lux') < 0.5, 'Illumination must not mark Lux as a marksman');
  assert.ok(uptime('malphite') < 0.6, 'Thunderclap must not mark Malphite as a marksman');
  // An ability that *is* an auto-attack counts on the attack side.
  assert.ok(uptime('nasus') > 0.6, 'Siphoning Strike is an attack, not a spell');
});

test('uptime lowers realised damage but never the ceiling', () => {
  // `potential damage` is defined as the ceiling with no lost uptime, so it
  // must be unaffected; uptime shapes only the realised figure.
  const target = engine.target({ health: 2800, armor: 90, magicResist: 60, immortal: true });
  const at = (uptimeValue) => {
    const unit = engine.build({
      champion: 'annie', level: 18, items: [3089],
      config: { attackUptime: uptimeValue, duration: 10 },
    });
    return evaluateBuild(unit, target, { registry: engine.registry, duration: 10 });
  };
  const low = at(0.1);
  const full = at(1.0);
  assert.ok(low.realisedDps < full.realisedDps, 'lower uptime must realise less damage');
  assert.ok(Math.abs(low.potentialDps - full.potentialDps) < 1,
    'potential damage is a ceiling and must ignore uptime');
});

test('an explicit attack uptime overrides the derived default', async () => {
  const { attackUptimeFor } = await import('../src/engine/uptime.js');
  const unit = engine.build({
    champion: 'annie', level: 18, items: [3089], config: { attackUptime: 0.75 },
  });
  const { uptime, reason } = attackUptimeFor(unit, null);
  assert.equal(uptime, 0.75);
  assert.match(reason, /explicit/);
});

/* ─────────────────────────────────── item formula ASTs */

test('item passive magnitudes come from Riot formula ASTs', () => {
  // 137 items ship `mItemCalculations`. Before reading them, these magnitudes
  // were taken from descriptions with the number stripped out, so the items
  // were modelled as stats-only and Kraken Slayer carried the project's single
  // hand-entered constant.
  const target = engine.target({ health: 2500, armor: 100, magicResist: 60, immortal: true });
  const cases = [
    ['caitlyn', 3091, "OnHitDamage"],
    ['jax', 3057, 'SpellbladeDamage'],
    ['jax', 3302, 'OnHitDamage'],
    ['caitlyn', 3095, 'TotalProcDamage'],
    ['jax', 6660, 'DamagePerTick'],
    ['ezreal', 3004, 'BonusADFromMana'],
  ];
  for (const [champ, id, calc] of cases) {
    const unit = engine.build({ champion: champ, level: 18, items: [id] });
    const v = unit.itemDamage(id, calc, { target });
    assert.ok(Number.isFinite(v) && v > 0,
      `${engine.dataset.items[id].name}.${calc} should evaluate, got ${v}`);
  }
});

test('the ranged multiplier on item calculations is applied', () => {
  // Kraken Slayer's DamageAmount carries `mRangedMultiplier`, so a ranged
  // holder must receive strictly less than a melee one.
  const melee = engine.build({ champion: 'jax', level: 18, items: [6672] });
  const ranged = engine.build({ champion: 'caitlyn', level: 18, items: [6672] });
  const m = melee.itemDamage(6672, 'DamageAmount');
  const r = ranged.itemDamage(6672, 'DamageAmount');
  assert.ok(r < m, `ranged (${r}) must be reduced against melee (${m})`);

  // MaximumDamage is the fully amplified value and must exceed the base.
  assert.ok(ranged.itemDamage(6672, 'MaximumDamage') > r);
});

test('no hand-entered values remain', async () => {
  // Every magnitude once believed unpublished turned out to be in the data.
  const { collectAudit } = await import('../src/cli/audit.js');
  const { manual } = collectAudit(engine.dataset, engine.registry);
  assert.deepEqual(manual, [],
    `hand-entered values should be derivable: ${manual.map((m) => m.key).join(', ')}`);
});

test("Wit's End contributes on-hit magic damage in a simulation", () => {
  // End to end: the item was previously stats-only, so its on-hit damage was
  // simply missing from every result.
  const target = engine.target({ health: 3000, armor: 90, magicResist: 60, immortal: true });
  const unit = engine.build({ champion: 'jax', level: 18, items: [3091] });
  const res = engine.simulate({ unit, target, duration: 10 });
  const fray = res.breakdown.find((b) => b.source === 'Fray');
  assert.ok(fray && fray.damage > 0, "Wit's End on-hit damage must appear in the breakdown");
  assert.equal(fray.type, 'magic');
});

test("every continuous on-hit ability records whether Runaan bolts carry it", () => {
  /*
   * Runaan's bolts "apply on-hit effects", so a kit's own on-hit damage reaches
   * the bolt targets. An attack *modifier* -- Ranger's Focus, Ricochet,
   * Spinning Axe -- rewrites the attack instead and never rides a bolt.
   *
   * Inferring one from the other is what this guards against: defaulting to
   * "propagates" would triple Ashe's Q on a Runaan's build and hand the
   * optimizer a reason to buy the item for champions who should never hold it,
   * while defaulting to "does not" silently undercounts the real on-hit kits.
   * So the decision is recorded per ability and this test fails when one is
   * missing, rather than letting a new champion pick up a default.
   *
   * `everyNthAttack` needs no such flag: those counters advance on the
   * champion's own attack, not once per bolt.
   */
  const missing = [];
  for (const alias of Object.keys(engine.dataset.champions)) {
    for (const slot of ['p', 'q', 'w', 'e', 'r']) {
      const spec = engine.registry.abilitySpec(alias, slot);
      if (!spec?.onHitWhileActive) continue;
      if (typeof spec.propagatesOnHit !== 'boolean') missing.push(`${alias} ${slot}`);
    }
  }
  assert.deepEqual(missing, [],
    `on-hit abilities with no recorded Runaan's propagation: ${missing.join(', ')}`);
});

test("Runaan's carries a kit's on-hit damage but not an attack modifier", () => {
  /*
   * Yunara's Q is on-hit magic damage, so a bolt carries it and her Q total
   * should scale with the extra targets exactly as Nashor's does. Ashe's Q is
   * an attack modifier, so hers must not move at all.
   *
   * This was reported single-target for both: her Q showed x1.00 in the
   * potential breakdown beside a Nashor's proc from the very same attack that
   * was correctly credited across three targets.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const runaan = Object.values(engine.dataset.items)
    .filter((i) => i.name === "Runaan's Hurricane" && i.id < 100000)
    .sort((a, b) => a.id - b.id)[0].id;

  const qTotal = (champion, items) => {
    const m = evaluateBuild(engine.build({ champion, level: 18, items }), target,
      { duration: 10, registry: engine.registry });
    return m.potentialBreakdown
      // Her Q's own spread to nearby enemies is not on-hit and bolts do not carry it.
      .filter((r) => r.source.startsWith('Q ') && !r.extraTargetsOnly)
      .reduce((n, r) => n + r.total, 0);
  };

  const yunaraAlone = qTotal('yunara', [3031]);
  const yunaraBolts = qTotal('yunara', [3031, runaan]);
  assert.ok(yunaraBolts > yunaraAlone * 2.5,
    `Yunara Q should reach the bolt targets: ${yunaraAlone.toFixed(0)} -> ${yunaraBolts.toFixed(0)}`);

  /*
   * Ranger's Focus is an attack modifier: it now replaces the attack's damage
   * inside its window rather than riding it as a separate on-hit row, so there
   * is no Q row for bolts to carry at all -- with or without Runaan's.
   */
  assert.equal(qTotal('ashe', [3031]), 0);
  assert.equal(qTotal('ashe', [3031, runaan]), 0, "Runaan's gave Ranger's Focus an on-hit row");
});

test('a champion casts one ability at a time', () => {
  /*
   * Every ready ability used to go off in the same instant. Each cast pushed
   * the next auto-attack to `time + castTime` with Math.max, so four 0.25s
   * casts at t=0 cost 0.25s of attack time between them instead of a full
   * second -- and `--rotation`, documented as a priority order, could not
   * change anything, because nothing was ever chosen over anything else.
   */
  const target = engine.target({ health: 20000, armor: 100, magicResist: 50, immortal: true });
  const unit = () => engine.build({ champion: 'lux', level: 18, items: [3031, 3089] });

  // One second fits one 0.25s cast plus its follow-up, not the whole kit.
  const leadQ = engine.simulate({ unit: unit(), target, duration: 1, rotation: ['q', 'w', 'e', 'r'] });
  const leadR = engine.simulate({ unit: unit(), target, duration: 1, rotation: ['r', 'e', 'q', 'w'] });
  assert.notEqual(leadQ.totalDamage.toFixed(2), leadR.totalDamage.toFixed(2),
    'rotation priority must decide what gets cast when the window is too short for everything');

  // Given enough time, priority stops mattering: everything is cast either way.
  const longQ = engine.simulate({ unit: unit(), target, duration: 10, rotation: ['q', 'w', 'e', 'r'] });
  const longR = engine.simulate({ unit: unit(), target, duration: 10, rotation: ['r', 'e', 'q', 'w'] });
  assert.equal(longQ.totalDamage.toFixed(2), longR.totalDamage.toFixed(2),
    'over a long window every ability is cast regardless of priority');

  // No two casts may overlap.
  const casts = engine.simulate({ unit: unit(), target, duration: 10, rotation: ['q', 'w', 'e', 'r'] })
    .events.filter((ev) => ev.kind === 'ability')
    .sort((a, b) => a.time - b.time);
  assert.ok(casts.length >= 3, `expected several casts to check, got ${casts.length}`);
  for (let i = 1; i < casts.length; i++) {
    const prev = engine.dataset.champions.lux.spells.find((sp) => sp.slot === casts[i - 1].slot);
    const gap = casts[i].time - casts[i - 1].time;
    assert.ok(gap >= (prev?.castTime ?? 0) - 1e-9,
      `casts overlapped: ${casts[i - 1].slot} at ${casts[i - 1].time} then ${casts[i].slot} ${gap}s later`);
  }
});

test('no potential ceiling needs more casting time than the window holds', () => {
  /*
   * Potential assumes every ability connects, but not that a champion can cast
   * more than one at a time. Bel'Veth's Endless Banquet failed this outright:
   * it ships a flat 1-second cooldown that is really a cast lockout, so reading
   * it literally gave eleven casts of a 1-second ability inside a ten-second
   * window.
   *
   * Read the scope honestly: this measures *published cast time*, so it can
   * only speak for the 450 of 692 abilities that publish one. Void Surge is not
   * among them -- its `castTime` is null, so it contributes zero here however
   * many casts are credited to it, and the test that guards its rate is the
   * charge-count one below, not this. The invariant is still worth having: it
   * is a physical impossibility rather than a balance opinion, which is what
   * makes it safe to assert across the whole roster.
   *
   * The cast count comes from `Unit.castsInWindow`, the same call the ceiling
   * makes. A local copy of that formula would keep passing after the real one
   * changed, which is the failure mode a roster-wide invariant can least afford.
   */
  const over = [];
  const skipped = [];
  let measured = 0;
  for (const alias of Object.keys(engine.dataset.champions)) {
    let unit;
    try { unit = engine.build({ champion: alias, level: 18, items: [3031, 3089] }); }
    catch (e) { skipped.push(`${alias}: ${e.message}`); continue; }

    for (const duration of [3, 10]) {
      let casting = 0;
      for (const slot of ['q', 'w', 'e', 'r']) {
        const spec = engine.registry.abilitySpec(alias, slot);
        if (!spec?.hits?.length) continue;
        if (spec.everyNthAttack || spec.onHitWhileActive) continue;
        const spell = unit.spell(slot);
        if (!spell) continue;
        if (spell.castTime > 0) measured += 1;
        casting += unit.castsInWindow(slot, { duration }) * (spell.castTime ?? 0);
      }
      if (casting > duration) over.push(`${alias} needs ${casting.toFixed(1)}s of casting in ${duration}s`);
    }
  }
  // A champion that stops building drops silently out of a roster-wide sweep
  // and takes its coverage with it, so the sweep says so rather than shrinking.
  assert.deepEqual(skipped, [], `champions that failed to build:\n${skipped.join('\n')}`);
  assert.ok(measured > 500, `only ${measured} abilities published a cast time; the invariant has gone vacuous`);
  assert.deepEqual(over, [], over.join('; '));
});

test('a spec that declares mechanics but no hits keeps its derived damage', () => {
  /*
   * A hand spec makes the derived path unreachable, so declaring Bel'Veth's
   * charges silently deleted her Q damage entirely. A spec marked
   * `derivesDamage` now merges with the derived hits; anything else, including
   * an effect-only spec with no `hits` at all, keeps its own meaning.
   */
  const q = engine.registry.abilitySpec('belveth', 'q');
  assert.equal(q.charges?.max, 6, 'the declared mechanics survive');
  assert.ok(q.hits?.length > 0, 'and the derived damage is still there');

  const unit = engine.build({ champion: 'belveth', level: 18, items: [3031, 3089] });
  /*
   * Assert the recharge rate, not just the charge count. At a ten-second window
   * six charges recharging every twelve seconds and six charges that never
   * recharge at all both come to exactly six, so the obvious assertion cannot
   * tell a correctly-read `PerSideCooldown` from one that has been renamed out
   * of the data. A window longer than the recharge period can.
   */
  assert.equal(unit.ammoOf('q')?.max, 6);
  assert.equal(unit.ammoOf('q')?.recharge, 12, 'the published per-side cooldown at rank 5');
  assert.equal(unit.chargeLimitedCasts('q', { duration: 10 }), 6, 'six sides, none recharged yet');
  assert.equal(unit.chargeLimitedCasts('q', { duration: 30 }), 8,
    'six sides plus two recharges, which a recharge of zero could not produce');

  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const rows = evaluateBuild(unit, target, { duration: 10, registry: engine.registry })
    .potentialBreakdown.filter((r) => r.source.startsWith('Q '));
  assert.ok(rows.length && rows.every((r) => r.total > 0), 'Void Surge deals damage');

  // A champion that explicitly deals no damage keeps that meaning.
  assert.deepEqual(engine.registry.abilitySpec('belveth', 'p').hits, []);
});

test('the recommended rune page is actually the best one scored', async () => {
  /*
   * The page scorer reached for the caller's argument object from a scope that
   * did not have it, so every call threw a ReferenceError into its own catch
   * and every rune scored -Infinity. No candidate ever beat another, so the
   * picker took whichever rune came first in each row and the objective made
   * no difference at all -- `damage` and `burst` returned the same page.
   *
   * Nothing failed, because an inert optimiser still returns a legal page. So
   * the test is optimality, not legality: no single-keystone swap may beat what
   * the optimiser chose.
   */
  const { optimizeRunePage, validateRunePage } = await import('../src/analysis/runes.js');
  const { OBJECTIVES } = await import('../src/analysis/objectives.js');
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const items = [3031, 3089];

  for (const objective of ['damage', 'burst']) {
    const page = optimizeRunePage({
      engine, champion: 'yunara', target, objective, items, level: 18, duration: 10,
    });
    const obj = OBJECTIVES[objective];
    const chosenScore = obj.score(page.best, page.baseline);
    assert.ok(Number.isFinite(chosenScore) && chosenScore > 0,
      `${objective}: the chosen page scored ${chosenScore}, so nothing was really evaluated`);

    const keystone = page.layout.find((r) => r.kind === 'keystone');
    const rivals = page.layout.filter((r) => r.kind !== 'keystone').map((r) => r.id);
    for (const id of Object.keys(engine.dataset.runes.perks).map(Number)) {
      if (id === keystone.id || rivals.includes(id)) continue;
      const swapped = [id, ...rivals];
      /*
       * Only pages a player could equip count as rivals. A keystone from
       * another tree beside these minors is not a better page, it is an
       * illegal one -- the optimiser reaches those combinations by searching
       * tree pairings, which rebuilds the whole page.
       */
      if (validateRunePage(engine.dataset, swapped).length) continue;
      let score;
      try {
        score = obj.score(evaluateBuild(
          engine.build({ champion: 'yunara', level: 18, items, runes: swapped }),
          target, { duration: 10, registry: engine.registry }), page.baseline);
      } catch { continue; }
      if (!Number.isFinite(score)) continue;
      assert.ok(score <= chosenScore + 1e-6,
        `${objective}: ${engine.dataset.runes.perks[id].name} scores ${score.toFixed(1)} `
        + `against the chosen ${engine.dataset.runes.perks[keystone.id].name} at ${chosenScore.toFixed(1)}`);
    }
  }
});

test('a ramping buff is worth its average over the window, not its endpoint', () => {
  /*
   * Lethal Tempo gains one stack per attack and the buff is live for the whole
   * fight, but the stack count was taken at the end of the window and applied
   * as a flat stat from the first attack. In a three-second window that handed
   * it six stacks of attack speed on the opening auto -- the exact ramp the
   * rune is built around, modelled as instant -- and it won burst comparisons
   * against Press the Attack, which is the keystone actually built for a short
   * trade.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const runeId = (name) => Number(Object.entries(engine.dataset.runes.perks)
    .find(([, r]) => r.name === name)[0]);
  const items = [3031, 3089];

  const lethal = runeId('Lethal Tempo');
  const short = engine.build({
    champion: 'yunara', level: 18, items, runes: [lethal],
    config: { duration: 3, ceiling: true },
  });
  const long = engine.build({
    champion: 'yunara', level: 18, items, runes: [lethal],
    config: { duration: 10, ceiling: true },
  });
  assert.ok(short.stats.totalAttackSpeed() < long.stats.totalAttackSpeed() - 1e-9,
    'a three-second window must not reach the same ramp as a ten-second one');

  // The average trails the endpoint, and converges on it as the fight runs long.
  const probe = engine.build({ champion: 'yunara', level: 18, items, config: { duration: 3 } });
  assert.ok(probe.averageStacks(6, 1, { duration: 3 }) < probe.reachableStacks(6, 1, { duration: 3 }));
  assert.ok(probe.averageStacks(6, 1, { duration: 60 }) > 5.5,
    'over a long fight the average should sit close to the maximum');

  // Press the Attack is built for the short trade and should win it.
  const burstOf = (keystone) => evaluateBuild(
    engine.build({ champion: 'yunara', level: 18, items, runes: [runeId(keystone)] }),
    target, { duration: 10, registry: engine.registry }).burstDamage;
  assert.ok(burstOf('Press the Attack') > burstOf('Lethal Tempo'),
    'Press the Attack should out-burst a rune that has not finished ramping');
});

test('attack speed always moves the ceiling, at every window length', async () => {
  /*
   * Attacks were counted as `floor(duration * AS) + 1`, a step function. Every
   * attack speed between 1.67 and 2.0 lands the same six attacks in three
   * seconds, so across that whole band attack speed was worth exactly nothing
   * to burst: on Kled, Berserker's Greaves and plain 300g Boots scored
   * identically to the decimal, and the slot went to magic penetration boots on
   * a kit that is 7% magic -- because a sliver of continuous benefit beats a
   * large one that the metric cannot see.
   *
   * Sliding the window moved the winner on every 0.2s step, which is the real
   * tell: the number was reporting where its boundary fell.
   */
  const { potentialDamage } = await import('../src/analysis/metrics.js');
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const itemId = (name) => Object.values(engine.dataset.items)
    .filter((i) => i.name === name && i.id < 100000)
    .sort((a, b) => a.id - b.id)[0].id;

  const core = ['Kraken Slayer', 'Yun Tal Wildarrows', "Lord Dominik's Regards",
    'Bastionbreaker', 'Voltaic Cyclosword'].map(itemId);

  const ceiling = (boot, duration) => potentialDamage(
    engine.build({ champion: 'kled', level: 18, items: [...core, itemId(boot)] }),
    target, { duration, registry: engine.registry }).singleTarget;

  // More attack speed is more damage, in every window, with no dead bands.
  for (const duration of [2.5, 3, 3.2, 4, 10]) {
    const plain = ceiling('Boots', duration);
    const berserker = ceiling("Berserker's Greaves", duration);
    const gunmetal = ceiling('Gunmetal Greaves', duration);
    assert.ok(berserker > plain,
      `${duration}s: 30% attack speed must beat plain Boots (${berserker} vs ${plain})`);
    assert.ok(gunmetal > berserker,
      `${duration}s: 45% attack speed must beat 30% (${gunmetal} vs ${berserker})`);
    assert.ok(gunmetal > ceiling("Spellslinger's Shoes", duration),
      `${duration}s: attack speed must beat magic penetration on a 7%-magic kit`);
  }
});

test('a proc on a cooldown lands once per cooldown, not once per trigger', () => {
  /*
   * Bastionbreaker's Shaped Charge has a twenty second cooldown, published as a
   * `Cooldown` data value. The ability hook fired every effect on every ability
   * that landed, under a comment asserting "the cooldown-gated ones gate
   * themselves" -- they do not -- so a four-ability rotation produced four
   * procs of a passive that can produce one in twenty seconds.
   *
   * The gate is keyed on the damage instance rather than the item, because one
   * item's published cooldown governs one named part of it and not the rest. A
   * hydra's Cleave is its passive splash on every attack while the Crescent
   * beside it is on a cooldown; Blade of the Ruined King's fifteen seconds
   * belong to Clawing Shadows, a slow that deals no damage whatsoever. Those
   * on-hits must keep firing every attack.
   */
  const target = engine.target({ health: 2400, armor: 100, magicResist: 50, immortal: true });
  const itemId = (name) => Object.values(engine.dataset.items)
    .filter((i) => i.name === name && i.id < 100000)
    .sort((a, b) => a.id - b.id)[0].id;

  const rowsFor = (items, match) => evaluateBuild(
    engine.build({ champion: 'kled', level: 18, items }), target,
    { duration: 10, registry: engine.registry },
  ).potentialBreakdown.filter((r) => match.test(r.source));

  const charge = rowsFor([itemId('Bastionbreaker'), 3031], /Shaped Charge/);
  assert.equal(charge.length, 1,
    `Shaped Charge should appear once in ten seconds, got ${charge.length}`);

  // A twenty second cooldown cannot fire twice as often in twice the window.
  const once = charge[0].total;
  const longer = evaluateBuild(
    engine.build({ champion: 'kled', level: 18, items: [itemId('Bastionbreaker'), 3031] }),
    target, { duration: 40, registry: engine.registry },
  ).potentialBreakdown.filter((r) => /Shaped Charge/.test(r.source))
    .reduce((n, r) => n + r.total, 0);
  assert.ok(longer > once && longer <= once * 3.5,
    `40s should fit about three procs, not one per ability: ${once} -> ${longer}`);

  // The ungated half of a mixed item must be untouched.
  const cleave = rowsFor([itemId('Ravenous Hydra')], /^Cleave$/);
  assert.ok(cleave.length === 1 && cleave[0].total > 0,
    'a hydra cleaves on every attack; its cooldown belongs to the Crescent');
  const mist = rowsFor([itemId('Blade of The Ruined King')], /Mist/);
  assert.ok(mist.length === 1 && mist[0].total > 0,
    "Mist's Edge is an on-hit; the published cooldown belongs to Clawing Shadows");
});

test('a form is taken whole, never mixed with the other', async () => {
  /*
   * `alternatives` picks the stronger calculation per ability, which is right
   * for an empowered cast and wrong for a form. Shyvana's dragon values shipped
   * as per-ability alternatives, so the ceiling took her dragon Q beside her
   * human E -- a champion who does not exist. A form is a state: transform and
   * every ability changes together.
   */
  const { potentialDamage } = await import('../src/analysis/metrics.js');
  const target = engine.target({ health: 2400, armor: 180, magicResist: 110, immortal: true });
  const unit = () => engine.build({ champion: 'shyvana', level: 18, items: [3031, 3089] });

  const human = potentialDamage(unit(), target, { duration: 10, registry: engine.registry }).singleTarget;
  const dragon = potentialDamage(unit(), target, { duration: 10, registry: engine.registry, form: 'dragon' }).singleTarget;
  assert.ok(human > 0 && dragon > 0, 'both forms must evaluate');

  const rows = evaluateBuild(unit(), target, { duration: 10, registry: engine.registry })
    .potentialBreakdown.filter((r) => /^[PQWER] /.test(r.source));
  const tagged = rows.filter((r) => r.source.includes('(dragon)')).length;
  assert.ok(tagged === rows.length || tagged === 0,
    `every ability must come from one form, got ${tagged} of ${rows.length} in dragon form`);

  // And the kit taken whole is what gets scored, not the better half of each.
  const chosen = evaluateBuild(unit(), target, { duration: 10, registry: engine.registry });
  assert.ok(chosen.potentialDps > 0);
  assert.equal(
    Math.max(human, dragon).toFixed(2),
    (chosen.singleTargetDps * 10).toFixed(2),
    'the ceiling is the stronger whole form',
  );
});

test('declaring a champion twice never deletes the rest of their kit', async () => {
  /*
   * The registry keyed ability specs by champion, so a second `add('gwen', ...)`
   * anywhere in the spec files silently replaced the first. Nine champions lost
   * abilities that way in one sitting -- Darius his Q and R, Blitzcrank his R,
   * Gwen her Q and R -- and nothing failed, because a missing spec just falls
   * back to the derived path and still returns a number.
   */
  const { ABILITY_SPECS } = await import('../src/content/abilities/index.js');
  const declared = new Map();
  for (const spec of ABILITY_SPECS) {
    const set = declared.get(spec.champion) ?? new Set();
    for (const [slot, ability] of Object.entries(spec.abilities ?? {})) {
      // A partial spec declares mechanics and no `hits`, and stays derived on
      // purpose -- Bel'Veth's Q contributes only its charge system.
      if (ability?.hits) set.add(slot);
    }
    declared.set(spec.champion, set);
  }

  const lost = [];
  for (const [champion, slots] of declared) {
    for (const slot of slots) {
      const spec = engine.registry.abilitySpec(champion, slot);
      if (spec?.confidence !== 'modeled') lost.push(`${champion} ${slot}`);
    }
  }
  assert.deepEqual(lost, [], `hand specs that no longer reach the engine: ${lost.join(', ')}`);
});

test("Guinsoo's doubling reaches the ceiling, not only the simulation", () => {
  /*
   * "Applies On-Hit effects twice" on every third attack was applied in the
   * simulation and not in the ceiling, so on a Guinsoo build the simulated
   * damage climbed above the bound that is supposed to contain it: Kled's
   * realised DPS came out 1,704 against a ceiling of 1,657. A ceiling violation
   * is structurally impossible, which makes it a reliable signal that the two
   * paths have drifted -- this is the third time it has caught one.
   */
  const itemId = (name) => Object.values(engine.dataset.items)
    .filter((i) => i.name === name && i.id < 100000)
    .sort((a, b) => a.id - b.id)[0].id;
  const target = engine.target({ health: 2400, armor: 180, magicResist: 110, immortal: true });
  const items = ['Blade of The Ruined King', 'Yun Tal Wildarrows', 'Terminus',
    "Guinsoo's Rageblade", 'Stormrazor', "Spellslinger's Shoes"].map(itemId);

  const over = [];
  for (const champion of Object.keys(engine.dataset.champions)) {
    let m;
    try { m = evaluateBuild(engine.build({ champion, level: 18, items }), target,
      { duration: 10, registry: engine.registry }); } catch { continue; }
    if (m.realisedDps > m.potentialDps + 1e-6) {
      over.push(`${champion}: ${m.realisedDps.toFixed(0)} > ${m.potentialDps.toFixed(0)}`);
    }
  }
  assert.deepEqual(over, [], over.join('; '));

  // And an on-hit effect reports how often it actually landed, not the attack
  // count -- which used to be reported regardless of any gating at all.
  const rows = evaluateBuild(engine.build({ champion: 'kled', level: 18, items }), target,
    { duration: 10, registry: engine.registry }).potentialBreakdown;
  const bolt = rows.find((r) => r.source === 'Bolt');
  const mist = rows.find((r) => r.source === "Mist's Edge");
  assert.ok(bolt && mist, 'both on-hit effects should appear');
  assert.ok(bolt.instances < mist.instances / 2,
    `an energized proc fires far less often than an on-hit: ${bolt.instances} vs ${mist.instances}`);
});
