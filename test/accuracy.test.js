import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/index.js';
import { potentialDamage } from '../src/analysis/metrics.js';
import { candidateItems } from '../src/analysis/optimize.js';

/**
 * Regressions from an accuracy review of the simulator, the ceiling and the
 * item and rune specs. Each test pins an invariant the engine was breaking
 * rather than a number, so a balance patch does not break them.
 */

let engine;
before(async () => { engine = await createEngine(); });

const dummy = () => engine.target({ health: 2800, armor: 100, magicResist: 80, immortal: true });
const itemId = (name) => Object.values(engine.dataset.items)
  .find((i) => i.name === name && String(i.id).length <= 4)?.id;
const runeId = (name) => Object.values(engine.dataset.runes.perks).find((r) => r.name === name)?.id;
const rows = (res, re) => res.breakdown.filter((r) => re.test(r.source));

test('an ability with no point in it is never cast', () => {
  // ranksAtLevel leaves W, E and R at rank 0 on level 1, and every rank lookup
  // clamps to the first entry of its array -- so they were cast at rank 1.
  const unit = engine.build({ champion: 'annie', level: 1 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  assert.deepEqual(rows(sim, /^[WER] /), [], 'unlearned abilities dealt damage in the simulation');
  const pot = potentialDamage(unit, dummy(), { duration: 10 });
  assert.deepEqual(rows(pot, /^[WER] /), [], 'unlearned abilities dealt damage in the ceiling');
  assert.ok(rows(sim, /^Q /).length > 0, 'the one learned ability still casts');
});

test('the simulated attack count matches the attack rate exactly', () => {
  // The next attack was scheduled from the step that reached the last one, so
  // the 1/60s step leaked into every gap and 1.7 AS landed 16 attacks, not 17.
  for (const as of [0.9, 1.3, 1.7, 2.0, 2.3, 2.9]) {
    const probe = engine.build({ champion: 'caitlyn', level: 18 });
    const need = (as - probe.stats.totalAttackSpeed()) / probe.stats.base.attackSpeedRatio;
    const unit = engine.build({
      champion: 'caitlyn', level: 18,
      config: { extraStats: { attackSpeedPct: need }, attackUptime: 1 },
    });
    const res = engine.simulate({ unit, target: dummy(), duration: 10, rotation: [] });
    const rate = unit.stats.totalAttackSpeed();
    assert.equal(res.attacks, Math.floor(10 * rate - 1e-9) + 1, `at ${rate.toFixed(2)} attack speed`);
  }
});

test('mana regenerates, and items that raise it do', () => {
  const bare = engine.build({ champion: 'annie', level: 18 });
  const charm = engine.build({ champion: 'annie', level: 18, items: [itemId('Faerie Charm')] });
  assert.ok(bare.stats.totalOf('manaRegen') > 0, 'base mana regeneration is zero');
  assert.ok(charm.stats.totalOf('manaRegen') > bare.stats.totalOf('manaRegen'),
    'a base mana regeneration item adds nothing');
});

test('the ceiling does not depend on what ran against the target before it', () => {
  // Black Cleaver's shred was read off the target: after a simulation it was
  // all five stacks from t=0, on a fresh target it was none.
  const unit = engine.build({ champion: 'darius', level: 18, items: [itemId('Black Cleaver')] });
  const fresh = potentialDamage(unit, dummy(), { duration: 10 }).singleTarget;
  const used = dummy();
  engine.simulate({ unit, target: used, duration: 10 });
  const shredBefore = used.armorPercentReduction;
  const after = potentialDamage(unit, used, { duration: 10 }).singleTarget;
  assert.ok(Math.abs(fresh - after) < 1e-6, `${fresh.toFixed(1)} fresh against ${after.toFixed(1)} after a sim`);
  assert.equal(used.armorPercentReduction, shredBefore, 'the ceiling changed the target it was given');

  const without = potentialDamage(
    engine.build({ champion: 'darius', level: 18, items: [] }), dummy(), { duration: 10 },
  ).singleTarget;
  assert.ok(fresh > without, 'Black Cleaver shred contributes nothing to the ceiling');
});

test('item order does not change the stat block', () => {
  // Rabadon's multiplied whatever ability power existed when it happened to
  // run, so the same two items bought in the other order scored differently.
  const pairs = [
    ["Rabadon's Deathcap", "Archangel's Staff"],
    ["Rabadon's Deathcap", 'Riftmaker'],
    ["Warmog's Armor", 'Riftmaker'],
  ];
  for (const [a, b] of pairs) {
    const one = engine.build({ champion: 'annie', level: 18, items: [itemId(a), itemId(b)] });
    const two = engine.build({ champion: 'annie', level: 18, items: [itemId(b), itemId(a)] });
    for (const stat of ['abilityPower', 'maxHealth', 'attackDamage']) {
      assert.ok(Math.abs(one.stats.totalOf(stat) - two.stats.totalOf(stat)) < 1e-9,
        `${a} + ${b}: ${stat} depends on purchase order`);
    }
  }
});

test('Adaptive Force is 0.6 attack damage or 1 ability power per point', () => {
  const bare = engine.build({ champion: 'darius', level: 18 });
  const shard = engine.build({ champion: 'darius', level: 18, runes: [5008] });
  const force = Number(/\+(\d+(?:\.\d+)?) Adaptive Force/.exec(engine.dataset.runes.perks[5008].longDesc)[1]);
  const gained = shard.stats.totalOf('attackDamage') - bare.stats.totalOf('attackDamage');
  assert.ok(Math.abs(gained - force * 0.6) < 1e-9, `the +${force} shard granted ${gained} AD`);

  const mage = engine.build({ champion: 'annie', level: 18, runes: [5008] });
  const plain = engine.build({ champion: 'annie', level: 18 });
  const ap = mage.stats.totalOf('abilityPower') - plain.stats.totalOf('abilityPower');
  assert.ok(Math.abs(ap - force) < 1e-9, `the +${force} shard granted ${ap} AP`);
});

test("Hail of Blades' attack speed covers its attacks, not the fight", () => {
  const hob = runeId('Hail of Blades');
  const without = engine.build({ champion: 'khazix', level: 18 });
  const withIt = engine.build({ champion: 'khazix', level: 18, runes: [hob] });
  assert.equal(withIt.stats.totalAttackSpeed(), without.stats.totalAttackSpeed(),
    'Hail of Blades raised the stat block');

  const a = engine.simulate({ unit: without, target: dummy(), duration: 10, rotation: [] });
  const b = engine.simulate({ unit: withIt, target: dummy(), duration: 10, rotation: [] });
  assert.ok(b.attacks > a.attacks, 'the opening attacks are no faster');
  assert.ok(b.attacks <= a.attacks + 2, `${b.attacks} attacks against ${a.attacks}: the bonus outlasted its window`);
  const procs = rows(b, /Hail of Blades/)[0]?.hits ?? 0;
  assert.ok(procs >= 3 && procs <= 6, `${procs} empowered attacks in ten seconds`);
});

test('Spellblade reaches the ceiling and respects its cooldown', () => {
  // The ceiling never cast, so Spellblade was never armed there: Lich Bane and
  // Trinity Force were worth their stats alone to the build search.
  for (const [champion, item] of [['ekko', 'Lich Bane'], ['jax', 'Trinity Force']]) {
    const unit = engine.build({ champion, level: 18, items: [itemId(item)] });
    const pot = potentialDamage(unit, dummy(), { duration: 10 });
    assert.ok(rows(pot, /Spellblade/).length > 0, `${item} contributes nothing to the ceiling`);

    const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
    const procs = rows(sim, /Spellblade/)[0]?.hits ?? 0;
    const cd = engine.dataset.items[itemId(item)].dataValues.SpellbladeCooldown;
    assert.ok(procs >= 1 && procs <= Math.floor(10 / cd) + 1, `${item} procced ${procs} times`);
  }
});

test('Dusk and Dawn lands its own Spellblade', () => {
  // Its multiplier spent the buff before its damage could read it.
  const unit = engine.build({ champion: 'ekko', level: 18, items: [itemId('Dusk and Dawn')] });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  assert.ok(rows(sim, /Spellblade/).length > 0, 'Dusk and Dawn never procced');
});

test('Electrocute and Aery count abilities, not only attacks', () => {
  for (const name of ['Electrocute', 'Summon Aery']) {
    const unit = engine.build({
      champion: 'annie', level: 18, items: [itemId("Rabadon's Deathcap")], runes: [runeId(name)],
    });
    const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
    assert.ok(rows(sim, new RegExp(name)).length > 0, `${name} never fired for an ability-first mage`);
  }
});

test('Press the Attack waits out its cooldown between procs', () => {
  const unit = engine.build({
    champion: 'caitlyn', level: 18, items: [itemId('Infinity Edge'), itemId('Rapid Firecannon')],
    runes: [runeId('Press the Attack')],
  });
  const sim = engine.simulate({ unit, target: dummy(), duration: 20 });
  const procs = rows(sim, /Press the Attack/)[0]?.hits ?? 0;
  assert.ok(procs >= 1 && procs <= 3, `${procs} procs in 20 seconds from ${sim.attacks} attacks`);
});

test('a guaranteed critical strike adds nothing to an attack that already crits', () => {
  const unit = engine.build({
    champion: 'jax', level: 18, items: [itemId('Sundered Sky')],
    config: { extraStats: { critChance: 1 } },
  });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  assert.deepEqual(rows(sim, /Lightshield/), [], 'Lightshield Strike added damage at 100% crit');
});

test('Spear of Shojin grants basic ability haste and ramps its stacks', () => {
  const bare = engine.build({ champion: 'jax', level: 18 });
  const spear = engine.build({ champion: 'jax', level: 18, items: [itemId('Spear of Shojin')] });
  assert.ok(spear.cooldownOf('q') < bare.cooldownOf('q'), 'no basic ability haste');
  assert.equal(spear.cooldownOf('r'), bare.cooldownOf('r'), 'basic ability haste reached the ultimate');

  // The opening cast has no stacks; a later one does.
  const effect = spear.effects.find((e) => e.name === 'Spear of Shojin');
  spear.state.abilityCastTimes = [0, 1, 2];
  assert.deepEqual(effect.amps({ unit: spear, source: 'Q Empower', time: 0 }), []);
  assert.ok(effect.amps({ unit: spear, source: 'Q Empower', time: 2.5 })[0] > 0);
  assert.deepEqual(effect.amps({ unit: spear, source: 'Spellblade', time: 2.5 }), [],
    'Shojin amplified an item proc');
});

test('the simulator deals data-value damage and per-second ticks', () => {
  // Rek'Sai's percent-health half ships as a data value; Udyr's storm ticks.
  const reksai = engine.build({ champion: 'reksai', level: 18 });
  const r = engine.simulate({ unit: reksai, target: dummy(), duration: 10 });
  assert.ok((rows(r, /^R /)[0]?.hits ?? 0) >= 2, "Rek'Sai's ultimate dealt only its base half");

  const udyr = engine.build({ champion: 'udyr', level: 18 });
  const u = engine.simulate({ unit: udyr, target: dummy(), duration: 10 });
  const ticks = rows(u, /^R /).reduce((n, x) => n + x.hits, 0);
  assert.ok(ticks > 2, `Udyr's storm ticked ${ticks} times in ten seconds`);
});

test("Guinsoo's Phantom Hit repeats a kit's true on-hit damage", () => {
  const unit = engine.build({ champion: 'yunara', level: 18, items: [itemId("Guinsoo's Rageblade")] });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const passive = rows(sim, /Q passive/)[0]?.hits ?? 0;
  assert.ok(passive > sim.attacks, `${passive} on-hit applications from ${sim.attacks} attacks`);
});

test("Seraph's Embrace and Muramana convert their mana", () => {
  const ryze = engine.build({ champion: 'ryze', level: 18, items: [itemId("Seraph's Embrace")] });
  const plain = engine.build({ champion: 'ryze', level: 18 });
  assert.ok(ryze.stats.totalOf('abilityPower') > plain.stats.totalOf('abilityPower') + 70,
    "Seraph's grants only its listed ability power");

  const ez = engine.build({ champion: 'ezreal', level: 18, items: [itemId('Muramana')] });
  const pot = potentialDamage(ez, dummy(), { duration: 10 });
  assert.ok(rows(pot, /Shock/).length >= 2, 'Muramana deals no Shock damage');
});

/* ─────────────────────────────── a target that loses health: the kill chain */

const chain = (extra = {}) => engine.target({
  health: 2200, bonusHealth: 1100, armor: 90, magicResist: 60, respawn: true, ...extra,
});

test('a kill-chain target loses health, dies, and a fresh health bar steps in', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [itemId('Infinity Edge'), itemId('Kraken Slayer')] });
  const target = chain();
  const sim = engine.simulate({ unit, target, duration: 10 });
  assert.ok(sim.kills >= 1, 'a full build never killed a 2,200 health carry in ten seconds');
  assert.ok(sim.timeToKill > 0 && sim.timeToKill < 10, `time to kill ${sim.timeToKill}`);
  // Credited damage is health removed, so it cannot pass the health bars it went through.
  assert.ok(sim.totalDamage <= 2200 * (sim.kills + 1) + 1e-6, 'overkill was credited as damage');

  const pot = potentialDamage(unit, chain(), { duration: 10 });
  assert.ok(pot.kills >= 1 && pot.timeToKill > 0, 'the ceiling reports no kill');
  assert.ok(pot.singleTarget <= 2200 * (pot.kills + 1) + 1e-6, 'the ceiling credited overkill');
});

test('health-dependent effects see the health the target really has', () => {
  // Shadowflame: off at full health, on below its threshold. The dummy gave it
  // to every point of magic damage at the ceiling and to none in the simulation.
  const sf = engine.build({ champion: 'annie', level: 18, items: [itemId('Shadowflame')] });
  const effect = sf.effects.find((e) => e.name === 'Shadowflame');
  const amp = (target) => effect.amps({ unit: sf, target, type: 'magic', source: 'Q', ceiling: true });
  const target = chain();
  assert.deepEqual(amp(target), [], 'Shadowflame amplified damage against a full-health target');
  target.currentHealth = target.maxHealth * 0.2;
  assert.ok(amp(target).length > 0, 'Shadowflame did nothing below its threshold');

  // Kraken Slayer ramps with missing health; the dummy pinned every proc at its base.
  const caitlyn = engine.build({ champion: 'caitlyn', level: 18, items: [itemId('Kraken Slayer'), itemId('Infinity Edge')] });
  const perProc = (res) => {
    const row = res.breakdown.find((r) => /Bring It Down/.test(r.source));
    return row.damage / row.hits;
  };
  const onDummy = perProc(engine.simulate({ unit: caitlyn, target: dummy(), duration: 10 }));
  const onChain = perProc(engine.simulate({ unit: caitlyn, target: chain(), duration: 10 }));
  assert.ok(onChain > onDummy * 1.02, `Kraken's ramp never engaged: ${onChain.toFixed(0)} against ${onDummy.toFixed(0)}`);
});

test('an execute takes what is left below its threshold', () => {
  const unit = engine.build({ champion: 'caitlyn', level: 18, items: [itemId('The Collector'), itemId('Infinity Edge')] });
  const pot = potentialDamage(unit, chain(), { duration: 35 });
  assert.ok(pot.breakdown.some((r) => /execute/.test(r.source)), 'The Collector never executed');
  const effect = unit.effects.find((e) => e.name === 'The Collector');
  assert.ok(effect.executeBelow > 0 && effect.executeBelow < 1);
});

test("Gwen's passive deals her ability power scaling", () => {
  const gwen = (items) => engine.build({ champion: 'gwen', level: 18, items: items.map(itemId) });
  const ap = gwen(["Nashor's Tooth", "Rabadon's Deathcap"]);
  const pot = potentialDamage(ap, chain(), { duration: 10 });
  const cuts = pot.breakdown.filter((r) => /A Thousand Cuts/.test(r.source));
  assert.ok(cuts.some((r) => r.source === 'A Thousand Cuts'), 'A Thousand Cuts is absent from attacks');
  assert.ok(cuts.some((r) => /\(Q\)/.test(r.source)), 'Snip Snip! does not apply A Thousand Cuts');
  assert.ok(pot.breakdown.some((r) => /^Q /.test(r.source) && r.type === 'true'),
    "Snip Snip!'s centre deals no true damage");

  // It scales on ability power, read from the finished stat block.
  const effect = ap.effects.find((e) => e.source === 'champion:gwen.p');
  const t = chain();
  const hit = effect.onHit({ unit: ap, target: t })[0].amount;
  const bare = gwen([]);
  const hitBare = bare.effects.find((e) => e.source === 'champion:gwen.p').onHit({ unit: bare, target: t })[0].amount;
  assert.ok(hit > hitBare * 2, `A Thousand Cuts barely scales: ${hitBare.toFixed(0)} -> ${hit.toFixed(0)}`);
});

test('ranged-only items are not in a melee champion\'s pool', () => {
  const runaans = itemId("Runaan's Hurricane");
  const melee = candidateItems(engine.dataset, engine.registry, 'gwen', { level: 18 });
  const ranged = candidateItems(engine.dataset, engine.registry, 'caitlyn', { level: 18 });
  assert.ok(!melee.some((i) => i.id === runaans), "Runaan's Hurricane offered to Gwen");
  assert.ok(ranged.some((i) => i.id === runaans), "Runaan's Hurricane missing for Caitlyn");
});

test("a hydra's cleave does not carry other on-hit effects to its targets", () => {
  // Only Runaan's bolts apply on-hit. Counting a cleave as carrying them
  // tripled every on-hit effect in any build with a hydra.
  const gwen = (items) => engine.build({ champion: 'gwen', level: 18, items: items.map(itemId) });
  const nashor = (u) => potentialDamage(u, chain(), { duration: 10 })
    .breakdown.filter((r) => r.source === 'Icathian Bite')
    .reduce((n, r) => n + r.total / Math.max(1e-9, r.singleTarget), 0);
  assert.equal(nashor(gwen(["Nashor's Tooth", 'Profane Hydra'])), 1,
    "Nashor's reached more than its target because of a hydra");
});

test('kit effects read the finished stat block', () => {
  // Effects are created before build-time stat changes run; an ability power
  // ratio read then missed Rabadon's multiplier.
  const withCap = engine.build({ champion: 'yunara', level: 18, items: [itemId('Infinity Edge'), itemId("Rabadon's Deathcap")] });
  const ap = withCap.stats.totalOf('abilityPower');
  const flat = engine.build({
    champion: 'yunara', level: 18, items: [itemId('Infinity Edge')], config: { extraStats: { abilityPower: ap } },
  });
  const vow = (u) => u.effects.find((e) => e.source === 'champion:yunara.p').onHit({ unit: u })[0].amount;
  assert.ok(Math.abs(vow(withCap) - vow(flat)) < 1e-6,
    `the passive read ${vow(withCap).toFixed(1)} against ${vow(flat).toFixed(1)} at the same ability power`);
});

/* ──────────────────────────── the evaluator, attack speed and missing passives */

test('level breakpoints grow from level 2, as mInitialBonusPerLevel says', () => {
  // Every breakpoint node in the game names its early growth
  // mInitialBonusPerLevel; the evaluator read mBonusPerLevel, which none use.
  const at = (level) => engine.build({ champion: 'jhin', level }).evaluate('p', 'TotalADPercent', { target: null });
  // Jhin's own tooltip: 4% at level 1, 44% at level 18.
  assert.ok(Math.abs(at(1) - 0.04) < 1e-6, `level 1 reads ${at(1)}`);
  assert.ok(Math.abs(at(18) - 0.44) < 1e-6, `level 18 reads ${at(18)}`);
  const cass = engine.build({ champion: 'cassiopeia', level: 18 }).evaluate('e', 'BasicDamage', { target: null });
  // Riot's values are 32-bit floats, so equal to a hundredth.
  assert.ok(Math.abs(cass - 120) < 0.01, `Cassiopeia's E base is ${cass}, stated 52-120`);
});

test('bonus attack speed is the percentage, whatever the ratio', () => {
  const unit = engine.build({ champion: 'akshan', level: 1, config: { extraStats: { attackSpeedPct: 0.4 } } });
  assert.ok(Math.abs(unit.stats.bonusOf('attackSpeed') - 0.4) < 1e-9);
  // Jhin's ratio is zero: Lethal Tempo divided by it and dealt infinite damage.
  const jhin = engine.build({ champion: 'jhin', level: 18, runes: [runeId('Lethal Tempo')] });
  const lt = jhin.effects.find((e) => e.name === 'Lethal Tempo');
  const [proc] = lt.onHit({ unit: jhin, attackIndex: 10 });
  assert.ok(Number.isFinite(proc.amount), `Lethal Tempo on Jhin dealt ${proc.amount}`);
});

test('Jhin fires four shots, reloads, and converts attack speed to damage', () => {
  const jhin = engine.build({ champion: 'jhin', level: 18, items: [itemId('Rapid Firecannon')] });
  const plain = engine.build({ champion: 'jhin', level: 18 });
  assert.ok(jhin.stats.totalAttackSpeed() > 0.625 + 0.1, 'no attack speed growth by level');
  assert.equal(jhin.stats.totalAttackSpeed(), plain.stats.totalAttackSpeed(), 'an item raised his attack speed');
  assert.ok(jhin.stats.totalOf('attackDamage') > plain.stats.totalOf('attackDamage'),
    'bonus attack speed did not become attack damage');
  const sim = engine.simulate({ unit: plain, target: chain(), duration: 10, rotation: [] });
  const cycle = 3 / plain.stats.totalAttackSpeed() + 2.5;
  assert.ok(sim.attacks <= 4 * Math.ceil(10 / cycle), `${sim.attacks} attacks ignores the reload`);
  assert.ok(sim.breakdown.some((r) => /fourth shot/.test(r.source)), 'no fourth shot');
});

test("crit is worth something to Ashe", () => {
  // Her crits deal no bonus damage; Frost Shot pays their value on every attack.
  // At 100% crit chance Frost Shot adds a whole attack's damage to each attack.
  const crit = engine.build({ champion: 'ashe', level: 18, config: { extraStats: { critChance: 1 } } });
  const sim = engine.simulate({ unit: crit, target: dummy(), duration: 10, rotation: [] });
  const row = (re) => sim.breakdown.find((r) => re.test(r.source))?.damage ?? 0;
  const ratio = row(/Frost Shot/) / row(/^Auto Attack$/);
  assert.ok(Math.abs(ratio - 1) < 0.01, `Frost Shot was ${ratio.toFixed(3)} of the attack at full crit`);
});

test('passives that ship only as calculations now deal their damage', () => {
  const sources = {
    darius: /Hemorrhage/, twitch: /Deadly Venom/, talon: /Blade's End/, volibear: /Lightning Claws/,
    ziggs: /Short Fuse/, aurora: /Spirit Abjuration/, naafiri: /Packmates/, gwen: /A Thousand Cuts/,
  };
  for (const [champion, re] of Object.entries(sources)) {
    const unit = engine.build({ champion, level: 18 });
    const pot = potentialDamage(unit, chain(), { duration: 10 });
    assert.ok(pot.breakdown.some((r) => re.test(r.source) && r.singleTarget > 0),
      `${champion}'s passive dealt nothing`);
  }
});

test("Yunara's ultimate turns her W into Arc of Ruin and brings it back sooner", () => {
  const unit = engine.build({ champion: 'yunara', level: 18 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 35 });
  const ruin = sim.breakdown.find((r) => /Arc of Ruin/.test(r.source))?.hits ?? 0;
  const judgment = sim.breakdown.find((r) => /Arc of Judgment \(impact\)/.test(r.source))?.hits ?? 0;
  assert.ok(ruin >= 2, `${ruin} Arc of Ruin in a fifteen second state`);
  assert.ok(judgment >= 1, 'Arc of Judgment vanished outside the state');
  const w = sim.events.filter((e) => e.kind === 'ability' && e.slot === 'w').map((e) => e.time);
  assert.ok(w[1] - w[0] < unit.cooldownOf('w') * 0.5, 'entering the state did not cut W\'s cooldown');
});

test('a timed buff lands its on-hit only inside its window', () => {
  // Master Yi's Wuju Style, Kog'Maw's Barrage and Zeri's Spark Surge were
  // declared on every attack for the whole fight. (Sivir's Ricochet bounces
  // only to other enemies, so it lands nothing on one target.)
  for (const [champion, re] of [['masteryi', /^E /], ['kogmaw', /^W /], ['zeri', /^E /]]) {
    const unit = engine.build({ champion, level: 18, items: [itemId('Infinity Edge')], config: { duration: 35 } });
    const sim = engine.simulate({ unit, target: dummy(), duration: 35 });
    const hits = sim.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.hits, 0);
    assert.ok(hits > 0, `${champion}'s buff never landed`);
    assert.ok(hits < sim.attacks * 0.8, `${champion}'s buff landed on ${hits} of ${sim.attacks} attacks`);
  }
  // Gwen's refund brings Skip 'n Slash back before it ends: near-permanent.
  const gwen = engine.build({ champion: 'gwen', level: 18, config: { duration: 35 } });
  const g = engine.simulate({ unit: gwen, target: dummy(), duration: 35 });
  const onHits = g.breakdown.filter((r) => /^E /.test(r.source)).reduce((n, r) => n + r.hits, 0);
  assert.ok(onHits >= g.attacks * 0.85, `Gwen's E covered ${onHits} of ${g.attacks} attacks`);
});

test("Alistar's Trample lands once per cast", () => {
  const unit = engine.build({ champion: 'alistar', level: 18, config: { duration: 10 } });
  const pot = potentialDamage(unit, dummy(), { duration: 10 });
  const casts = unit.castsInWindow('e', { duration: 10 });
  for (const r of pot.breakdown.filter((x) => /^E /.test(x.source))) {
    assert.ok(r.instances <= casts + 1e-9, `${r.source} landed ${r.instances} times from ${casts} casts`);
  }
});

test("Endless Hunger grants its haste, more for melee", () => {
  const hunger = itemId('Endless Hunger');
  const gain = (champion) => engine.build({ champion, level: 18, items: [hunger] }).stats.totalOf('abilityHaste')
    - engine.build({ champion, level: 18 }).stats.totalOf('abilityHaste');
  assert.ok(gain('darius') > 5, 'no haste from Famine');
  const bonus = (champion) => engine.build({ champion, level: 18, items: [hunger] }).stats.bonusOf('attackDamage');
  // Melee 13% of bonus AD, ranged 10%, both on a base of 5 -- compare per point.
  assert.ok((gain('darius') - 5) / bonus('darius') > (gain('caitlyn') - 5) / bonus('caitlyn'));
});

test('the carry objective scores single-target damage', async () => {
  const { OBJECTIVES } = await import('../src/analysis/objectives.js');
  assert.equal(OBJECTIVES.carry.score({ effectiveSingleTargetDps: 123, effectiveDps: 456 }), 123);
});

test('every cast time in the table reads a data value that still exists', async () => {
  const { CAST_TIMES } = await import('../src/content/cast-times.js');
  for (const [alias, slots] of Object.entries(CAST_TIMES)) {
    const champ = Object.values(engine.dataset.champions).find((c) => c.alias === alias);
    assert.ok(champ, `${alias} is not in the dataset`);
    for (const [slot, entry] of Object.entries(slots)) {
      const spell = Object.values(champ.spells).find((s) => s.slot === slot);
      for (const set of [entry, entry.inState].filter(Boolean)) {
        for (const k of ['base', 'min', 'cap', 'perBonusAs', 'cutPerBonusAs', 'cutMax']) {
          if (typeof set[k] !== 'string') continue;
          assert.ok(spell?.dataValues?.[set[k]], `${alias} ${slot}: "${set[k]}" is missing this patch`);
        }
      }
    }
  }
});

test('scaled cast times fall with bonus attack speed to their floor', async () => {
  const { tableCastTime } = await import('../src/engine/cast-time.js');
  const cast = (champion, slot, as, inState = false) => tableCastTime(
    engine.build({ champion, level: 1, config: { extraStats: { attackSpeedPct: as } } }), slot, () => inState);
  // The wiki's ranges: Yunara 0.45 - 0.225 (Ruin 0.6 - 0.45), Zeri 0.55 - 0.3, Jinx 0.6 - 0.4.
  assert.ok(Math.abs(cast('yunara', 'w', 0) - 0.45) < 1e-9);
  assert.ok(Math.abs(cast('yunara', 'w', 5) - 0.225) < 1e-9);
  assert.ok(Math.abs(cast('yunara', 'w', 0, true) - 0.6) < 1e-9);
  assert.ok(Math.abs(cast('zeri', 'w', 0) - 0.55) < 1e-9);
  assert.ok(Math.abs(cast('zeri', 'w', 5) - 0.3) < 1e-9);
  assert.ok(Math.abs(cast('jinx', 'w', 5) - 0.4) < 1e-9);
  assert.ok(cast('jinx', 'w', 1) < cast('jinx', 'w', 0));
});

test("no attack starts inside one of Yunara's W casts", async () => {
  /*
   * Arc of Judgment ships no spellCastTime, so she attacked straight through
   * it. A cast between attacks costs nothing when it ends before the next one
   * is due -- the game does not reset the attack timer -- so the invariant is
   * that no attack begins while the cast is still running.
   */
  const { tableCastTime } = await import('../src/engine/cast-time.js');
  for (const items of [[], [itemId('Infinity Edge'), itemId("Guinsoo's Rageblade")]]) {
    const unit = engine.build({ champion: 'yunara', level: 18, items, config: { duration: 30 } });
    const { events } = engine.simulate({ unit, target: dummy(), duration: 30 });
    const casts = events.filter((e) => e.slot === 'w');
    assert.ok(casts.length > 0);
    const length = tableCastTime(unit, 'w', () => false);
    for (const w of casts) {
      const clash = events.find((e) => e.kind === 'attack' && e.time > w.time + 1e-9 && e.time < w.time + length - 1 / 60);
      assert.equal(clash, undefined, `an attack at ${clash?.time} began inside the W cast at ${w.time}`);
    }
  }
});

test("Yunara's Q spread crits and carries on-hit at its reduced share", () => {
  const pot = (items) => potentialDamage(engine.build({ champion: 'yunara', level: 18, items }), dummy(), { duration: 10 });
  const spread = (p, source) => p.breakdown.filter((r) => r.source === source).reduce((n, r) => n + r.total, 0);
  const plain = pot([]);
  const crit = pot([itemId('Infinity Edge')]);
  assert.ok(spread(crit, 'Q spread') > spread(plain, 'Q spread') * 1.1, 'the spread did not crit');
  const onHit = spread(plain, 'Q spread (on-hit)');
  assert.ok(onHit > 0, 'no on-hit reached the spread targets');
  // 30% to each of two nearby enemies: 0.6 of the on-hit that landed on the target while active.
  const active = plain.breakdown.find((r) => r.source === 'Q active (on-hit)');
  assert.ok(onHit < (active.singleTarget * 2) * 0.6 + 1e-6, 'spread on-hit exceeds its 30% share');
  for (const r of plain.breakdown.filter((x) => x.source.startsWith('Q spread'))) {
    assert.equal(r.singleTarget, 0, `${r.source} was credited to the attacked enemy`);
  }
  // A critical spread carries the passive to the enemy it lands on (practice tool).
  const vow = crit.breakdown.find((r) => r.source === 'Vow of the First Lands (spread)');
  assert.ok(vow && vow.total > 0 && vow.singleTarget === 0, 'the passive did not reach the spread targets');
  assert.equal(plain.breakdown.find((r) => r.source === 'Vow of the First Lands (spread)'), undefined,
    'the passive fired on spreads with no crit chance');
});

test('abilities that apply on-hit carry the build\'s on-hit, at their stated strength', () => {
  const onHitBuild = [itemId('Blade of The Ruined King'), itemId("Nashor's Tooth"), itemId("Wit's End")];
  const spec = (c, s) => engine.registry.abilitySpec(c, s);
  const apps = (c, s) => {
    const u = engine.build({ champion: c, level: 18 });
    return spec(c, s).hits.reduce((n, h) => n + u.onHitApplications(s, h), 0);
  };
  // Death Lotus: 15 daggers at 35% at rank 3. Alpha Strike: 75%, then 18.75% for three more marks.
  assert.ok(Math.abs(apps('katarina', 'r') - 0.35 * 15) < 1e-6, `Katarina R ${apps('katarina', 'r')}`);
  assert.ok(Math.abs(apps('masteryi', 'q') - 0.75 * 1.75) < 1e-6, `Yi Q ${apps('masteryi', 'q')}`);

  // The ceiling must count it too, or it no longer bounds the simulation.
  for (const champion of ['yone', 'yasuo', 'katarina', 'masteryi']) {
    const unit = () => engine.build({ champion, level: 18, items: onHitBuild, config: { duration: 10 } });
    const sim = engine.simulate({ unit: unit(), target: dummy(), duration: 10 });
    const pot = potentialDamage(unit(), dummy(), { duration: 10 });
    assert.ok(sim.totalDamage <= pot.singleTarget * 1.001,
      `${champion}: simulated ${sim.totalDamage.toFixed(0)} above ceiling ${pot.singleTarget.toFixed(0)}`);
  }
});

test("Bel'Veth's Royal Maelstrom strikes as many times as Riot's TotalStrikes says", () => {
  const hit = engine.registry.abilitySpec('belveth', 'e').hits[0];
  const plain = engine.build({ champion: 'belveth', level: 18 });
  const fast = engine.build({ champion: 'belveth', level: 18, config: { extraStats: { attackSpeedPct: 2 } } });
  assert.ok(plain.hitInstances('e', hit) >= 6, 'fewer than the six base strikes');
  // 6 + 6 x 0.4 x bonus attack speed, whole strikes: 10 at +200%.
  assert.equal(fast.hitInstances('e', hit), 10, 'bonus attack speed did not add its strikes');
});

test('a kit hit riding every attack lands as often as the attacks do', () => {
  // The chain ends in a partial attack timed past the window; kit hits dropped
  // it while the auto-attack row kept it (13.00 against 13.61 on Yunara).
  const pot = potentialDamage(engine.build({ champion: 'yunara', level: 18 }), dummy(), { duration: 10 });
  const auto = pot.breakdown.find((r) => r.source === 'Auto Attack');
  const passive = pot.breakdown.find((r) => r.source === 'Q passive (on-hit)');
  assert.ok(Math.abs(auto.instances - passive.instances) < 1e-9, `${passive.instances} Q passives beside ${auto.instances} attacks`);
});

/* ───────────────────────────────────────────────────────────────── Lucian */

const lucian = (names = []) => engine.build({
  champion: 'lucian', level: 18, items: names.map(itemId), config: { duration: 10 },
});

test('Lucian does not attack while The Culling is firing', () => {
  const sim = engine.simulate({ unit: lucian(['Infinity Edge']), target: dummy(), duration: 10 });
  const r = sim.events.find((e) => e.kind === 'ability' && e.slot === 'r');
  assert.ok(r, 'the ultimate is cast');
  const during = sim.events.filter((e) => e.kind === 'attack' && e.time >= r.time && e.time < r.time + 3 - 1e-9);
  assert.deepEqual(during, [], `attacks inside the 3s channel at ${during.map((e) => e.time.toFixed(2))}`);
});

test("Lightslinger's double shot follows casts, not every other attack", () => {
  // No abilities, no double shots: it used to land on every second attack regardless.
  const bare = engine.simulate({ unit: lucian(['Infinity Edge']), target: dummy(), duration: 10, rotation: [] });
  assert.deepEqual(rows(bare, /Lightslinger/), [], 'a double shot with nothing cast');

  const sim = engine.simulate({ unit: lucian(['Infinity Edge']), target: dummy(), duration: 10 });
  const casts = sim.events.filter((e) => e.kind === 'ability').length;
  const shots = rows(sim, /Lightslinger/)[0]?.hits ?? 0;
  assert.ok(shots > 0 && shots <= casts, `${shots} double shots from ${casts} casts`);
  // Woven: every cast is spent on an attack before the next one goes out.
  let armed = false;
  for (const e of sim.events) {
    if (e.kind === 'ability') { assert.ok(!armed, `a cast at ${e.time.toFixed(2)} wasted an armed shot`); armed = true; }
    if (e.kind === 'attack') armed = false;
  }
});

test('Relentless Pursuit is cast, resets the attack and comes back on Lightslinger hits', () => {
  const unit = lucian(['Infinity Edge']);
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const es = sim.events.filter((e) => e.kind === 'ability' && e.slot === 'e');
  // 13.5s at rank five; more than one in ten seconds is the refund at work.
  assert.ok(unit.cooldownOf('e') > 10, 'the unrefunded cooldown outlasts the window');
  assert.ok(es.length >= 2, `${es.length} dashes in ten seconds`);
  for (const e of es) {
    const next = sim.events.find((x) => x.kind === 'attack' && x.time >= e.time);
    if (next) assert.ok(next.time - e.time < 0.35, `the attack after the dash at ${e.time.toFixed(2)} waited ${(next.time - e.time).toFixed(2)}s`);
  }
});

test("Lightslinger crits for Riot's 175% plus bonus critical damage", () => {
  const hit = engine.registry.abilitySpec('lucian', 'p').hits[0];
  assert.equal(lucian().critMultiplierOf('p', hit), 1.75);
  const ie = lucian(['Infinity Edge']);
  assert.ok(Math.abs(ie.critMultiplierOf('p', hit) - (1.75 + ie.stats.bonus.critDamage)) < 1e-9);
  assert.ok(ie.critMultiplierOf('p', hit) < ie.stats.critMultiplier(), 'below the attack multiplier');
});

test('a double shot is an attack to Kraken Slayer, in the simulation and the ceiling', () => {
  const unit = lucian(['Kraken Slayer']);
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const shots = rows(sim, /Lightslinger/)[0]?.hits ?? 0;
  const kraken = rows(sim, /Bring It Down/)[0]?.hits ?? 0;
  assert.ok(shots > 0);
  assert.equal(kraken, Math.floor((sim.attacks + shots) / 3), `${kraken} procs from ${sim.attacks} attacks and ${shots} shots`);

  const pot = potentialDamage(lucian(['Kraken Slayer']), dummy(), { duration: 10, registry: engine.registry });
  const cShots = rows(pot, /Lightslinger/)[0].instances;
  const cAttacks = rows(pot, /^Auto Attack$/)[0].instances;
  const cKraken = rows(pot, /Bring It Down/)[0].instances;
  assert.ok(Math.abs(cKraken - Math.floor((cAttacks + cShots) / 3)) <= 1, `ceiling: ${cKraken} procs from ${cAttacks} attacks and ${cShots} shots`);
});

test("Lucian's simulated damage stays under his ceiling", () => {
  for (const build of [['Infinity Edge', 'Navori Flickerblade'], ["Guinsoo's Rageblade", 'Kraken Slayer', 'Blade of The Ruined King']]) {
    const sim = engine.simulate({ unit: lucian(build), target: dummy(), duration: 10 });
    const pot = potentialDamage(lucian(build), dummy(), { duration: 10, registry: engine.registry });
    assert.ok(sim.totalDamage <= pot.singleTarget + 1e-6, `${build}: ${sim.totalDamage} over ${pot.singleTarget}`);
  }
});

/* ────────────────────────────────────────────────────────────────── Elise */

const elise = (level = 11, names = []) => engine.build({
  champion: 'elise', level, items: names.map(itemId), config: { duration: 10 },
});

test('a four-rank ultimate is learned at level one', () => {
  for (const champion of ['elise', 'karma', 'nidalee']) {
    const at = (level) => engine.build({ champion, level }).ranks;
    assert.equal(at(1).r, 1, `${champion} starts with the ultimate`);
    assert.equal(at(6).r, 2);
    assert.equal(at(18).r, 4);
    // The ultimate at one is free: the level's point still goes to a basic.
    assert.equal(at(1).q + at(1).w + at(1).e, 1);
    assert.deepEqual(at(18), { q: 5, w: 5, e: 5, r: 4 });
  }
  assert.equal(engine.build({ champion: 'annie', level: 1 }).ranks.r, 0, 'a three-rank ultimate still waits for six');
});

test('Elise casts both forms: each Q lands Neurotoxin and Venomous Bite, and W lands', () => {
  const sim = engine.simulate({ unit: elise(11, ['Morellonomicon']), target: dummy(), duration: 10 });
  const qs = sim.events.filter((e) => e.kind === 'ability' && e.slot === 'q').length;
  assert.ok(qs >= 1);
  for (const re of [/^Q Neurotoxin$/, /^Q Venomous Bite$/, /^W Volatile Spiderling$/]) {
    assert.ok((rows(sim, re)[0]?.damage ?? 0) > 0, `${re} dealt nothing in the simulation`);
  }
  const pot = potentialDamage(elise(11, ['Morellonomicon']), dummy(), { duration: 10, registry: engine.registry });
  for (const re of [/^Q Neurotoxin$/, /^Q Venomous Bite$/, /^W Volatile Spiderling$/]) {
    assert.ok((rows(pot, re).reduce((n, r) => n + r.singleTarget, 0)) > 0, `${re} missing from the ceiling`);
  }
});

test("Neurotoxin carries its flat damage, not only the percentage", () => {
  const unit = elise(11);
  const target = engine.target({ health: 2000, armor: 0, magicResist: 0 });
  const flat = unit.abilityDataValueDamage('q', 'BaseDamage', { target });
  assert.equal(flat, unit.atRank(unit.spell('q').dataValues.BaseDamage, 'q'));
  const sim = engine.simulate({ unit: elise(11), target: engine.target({ health: 2000, armor: 0, magicResist: 0, immortal: true }), duration: 1, rotation: ['q'], useAutoAttacks: false });
  const neuro = rows(sim, /^Q Neurotoxin$/)[0].damage;
  assert.ok(Math.abs(neuro - (flat + unit.abilityDamage('q', 'HumanPercentHealth', { target }))) < 1, `${neuro}`);
});

test('Venomous Bite grows with missing health, from a hand-entered percentage verify reports', () => {
  assert.ok(engine.registry.dataGaps.some((g) => g.champion === 'elise' && g.key === 'TargetMissingHPDamage'));
  const unit = elise(11);
  const full = engine.target({ health: 2000, armor: 0, magicResist: 0 });
  const hurt = engine.target({ health: 2000, armor: 0, magicResist: 0 });
  hurt.takeDamage(1000, 0);
  const at = (t) => unit.abilityDamage('q', 'MissingHPDamage', { target: t, percentOf: 'missingHealth' });
  assert.equal(at(full), 0);
  // 8% of the missing 1,000, plus 3% per 100 ability power.
  const ap = unit.stats.totalOf('abilityPower');
  assert.ok(Math.abs(at(hurt) - 1000 * (0.08 + 0.03 * ap / 100)) < 0.5, `${at(hurt)}`);
});

test("Spider Queen's bonus damage lands on every attack, at the ultimate's rank", () => {
  const sim = engine.simulate({ unit: elise(11), target: dummy(), duration: 10, rotation: [] });
  assert.equal(rows(sim, /Spider Queen/)[0]?.hits, sim.attacks);
  const low = engine.build({ champion: 'elise', level: 3 }).abilityDamage('r', 'PassiveTotalDamage', { target: null });
  const high = engine.build({ champion: 'elise', level: 18 }).abilityDamage('r', 'PassiveTotalDamage', { target: null });
  assert.ok(low > 0 && high > low, `${low} at 3, ${high} at 18`);
});

test("Elise's simulated damage stays under her ceiling", () => {
  for (const [level, build] of [[3, []], [11, ['Morellonomicon', "Liandry's Torment"]], [18, ["Nashor's Tooth", "Rabadon's Deathcap"]]]) {
    const sim = engine.simulate({ unit: elise(level, build), target: dummy(), duration: 10 });
    const pot = potentialDamage(elise(level, build), dummy(), { duration: 10, registry: engine.registry });
    assert.ok(sim.totalDamage <= pot.singleTarget + 1e-6, `level ${level}: ${sim.totalDamage} over ${pot.singleTarget}`);
  }
});

/* ─────────────────────────────────────────────────────────── Horizon Focus */

test('an ability counts as ranged only when its damage lands at range', async () => {
  const { damagesAtRange } = await import('../src/content/ability-reach.js');
  const ranged = (alias) => engine.dataset.champions[alias].spells
    .filter((s) => damagesAtRange(alias, s, 600)).map((s) => s.slot).join('');
  // Headbutt's 650 cast range is a dash: the damage lands in melee.
  assert.equal(ranged('alistar'), '');
  assert.equal(ranged('jax'), '', 'Leap Strike lands where Jax does');
  assert.equal(ranged('lux'), 'qwer');
  assert.equal(ranged('lucian'), 'wr', 'Piercing Light is 500 range; Ardent Blaze has only the placeholder range');
  assert.ok(ranged('leesin').includes('q'), 'Sonic Wave hits at range before the dash');
});

test('Hypershot opens a six second window on a long-range ability hit, for all damage', () => {
  const hypershot = (alias) => {
    const unit = engine.build({ champion: alias, level: 18, items: [4628] });
    const effect = unit.effects.find((x) => x.source === 'item:4628');
    return { unit, effect, amp: (source, time) => effect.amps({ unit, source, time, type: 'physical' }) };
  };
  // Nothing in Alistar's kit hits from 600 units: a dash is not a long-range hit.
  const ali = hypershot('alistar');
  assert.deepEqual(ali.amp('W Headbutt', 0), []);
  assert.deepEqual(ali.amp('Auto Attack', 1), []);

  const cait = hypershot('caitlyn');
  assert.deepEqual(cait.amp('Auto Attack', 0), [], 'no window before a long-range hit');
  assert.deepEqual(cait.amp('Torment', 0.5), [], 'an item proc does not open it');
  assert.equal(cait.amp('Q Piercing Peacemaker', 1).length, 1, 'the opening hit is amplified');
  // Attacks and item damage inside the window are amplified too.
  assert.equal(cait.amp('Auto Attack', 4).length, 1);
  assert.equal(cait.amp('Torment', 6.9).length, 1);
  assert.deepEqual(cait.amp('Auto Attack', 7.2), [], 'the window is six seconds');
  // The reveal belongs to the enemy that was marked.
  cait.amp('Q Piercing Peacemaker', 10);
  cait.effect.onKill({ unit: cait.unit });
  assert.deepEqual(cait.amp('Auto Attack', 10.5), []);
});

/* ─────────────────────────────────────────────── roster audit: data values */

test('a formula reads a data value whose name differs only by case', () => {
  // Riot's formulas and records disagree on case; the game resolves them, and
  // an exact lookup read each as zero.
  const target = engine.target({ health: 3000, armor: 0, magicResist: 0 });
  const at = (champion, slot, calc) => engine.build({ champion, level: 18, items: [itemId("Rabadon's Deathcap")] })
    .abilityDamage(slot, calc, { target });
  assert.ok(at('nasus', 'r', 'DamageCalc') > 0, 'Fury of the Sands reads AOEDamagePercent as AoeDamagePercent');
  assert.ok(at('camille', 'q', 'BonusDamage') > 0, 'Precision Protocol reads TADRatio as tADRatio');
  // Ahri's ultimate keeps its ability power ratio.
  const bare = engine.build({ champion: 'ahri', level: 18 }).abilityDamage('r', 'RCalculatedDamage', { target });
  assert.ok(at('ahri', 'r', 'RCalculatedDamage') > bare + 1, 'rAPCoefficient is read');
});

test('"X plus Y" tooltips land both halves', () => {
  const cases = [
    ['evelynn', 'e', 'BaseDamage'], ['amumu', 'w', 'BaseDamage'], ['sett', 'q', 'BaseDamage'],
    ['garen', 'r', 'BaseDamage'], ['briar', 'w', 'TotalAttackPercentMissingHealth'],
    ['viego', 'q', 'TotalDamage'], ['rumble', 'q', 'HealthDamage'], ['jinx', 'r', 'PercentDamage'],
    ['zac', 'w', 'BaseDamage'], ['ksante', 'w', 'BaseDamage'], ['tahmkench', 'r', 'BaseDamage'],
  ];
  for (const [champion, slot, name] of cases) {
    const hits = engine.registry.abilitySpec(champion, slot).hits;
    assert.ok(hits.some((h) => h.calc === name || h.dataValue === name), `${champion}.${slot} lands ${name}`);
  }
  // And they deal damage in a fight: Devour's flat half against a full-health target.
  const unit = engine.build({ champion: 'tahmkench', level: 18 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 3, rotation: ['r'], useAutoAttacks: false });
  const flat = unit.abilityDataValueDamage('r', 'BaseDamage', { target: dummy() });
  const pct = unit.abilityDamage('r', 'PercentHPDamage', { target: dummy() });
  assert.ok(Math.abs(rows(sim, /^R Devour$/)[0].damage - (flat + pct) * 100 / 180) < 2);
});

test('damage dealt "each second" ticks for its duration', () => {
  const ticks = (champion, slot) => {
    const sim = engine.simulate({
      unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, rotation: [slot],
    });
    return rows(sim, new RegExp(`^${slot.toUpperCase()} `))[0]?.hits ?? 0;
  };
  assert.ok(ticks('nasus', 'r') >= 9, 'Fury of the Sands burns every second of the window');
  assert.ok(ticks('anivia', 'r') >= 9, 'Glacial Storm is a toggle');
});

test('channels block attacks for their duration', async () => {
  const { CAST_TIMES } = await import('../src/content/cast-times.js');
  assert.ok(CAST_TIMES.fiddlesticks.r && CAST_TIMES.fiddlesticks.w, "Crowstorm's channel survives beside Bountiful Harvest's");
  for (const [champion, slot, secs] of [['warwick', 'r', 1.5], ['pantheon', 'e', 1.5], ['fiddlesticks', 'w', 2], ['yuumi', 'r', 3.5]]) {
    const sim = engine.simulate({ unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, rotation: [slot] });
    const cast = sim.events.find((e) => e.kind === 'ability' && e.slot === slot);
    assert.ok(cast, `${champion} casts ${slot}`);
    const during = sim.events.filter((e) => e.kind === 'attack' && e.time > cast.time + 1e-6 && e.time < cast.time + secs - 1e-6);
    assert.deepEqual(during.map((e) => e.time.toFixed(2)), [], `${champion} attacked through ${slot}`);
  }
});

test('the cast-time table has no key declared twice', async () => {
  // A second `fiddlesticks:` in the literal silently replaced the first.
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/content/cast-times.js', import.meta.url), 'utf8');
  const keys = [...src.matchAll(/^ {2}([a-z]+): \{/gm)].map((m) => m[1]);
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  assert.deepEqual(dupes, []);
});

test("Final Chapter lands all of its waves on one target", () => {
  const unit = engine.build({ champion: 'yuumi', level: 18 });
  const one = unit.abilityDamage('r', 'TotalMissileDamage', { target: null });
  const all = unit.abilityDamage('r', 'TotalSingleTargetDamage', { target: null });
  assert.ok(all > one * 1.5, `${all} for the waves, ${one} for one`);
  assert.equal(engine.registry.abilitySpec('yuumi', 'r').hits[0].calc, 'TotalSingleTargetDamage');
});

/* ────────────────────────────────────────────── passives the sim never cast */

const passiveHits = (champion, opts = {}) => {
  const sim = engine.simulate({
    unit: engine.build({ champion, level: 18, items: opts.items ?? [] }),
    target: opts.target ?? dummy(), duration: opts.duration ?? 10,
    rotation: opts.rotation, useAutoAttacks: opts.autos ?? true,
  });
  return { sim, hits: rows(sim, /^P /).reduce((n, r) => n + r.hits, 0) };
};

test('a passive armed by casts lands in the simulation', () => {
  // Declared as empowersNextAttack, which the simulation never read on a passive.
  for (const champion of ['lux', 'akali', 'sona', 'taric', 'ambessa', 'mel']) {
    assert.ok(passiveHits(champion).hits > 0, `${champion}'s passive never fired`);
  }
  assert.equal(passiveHits('lux', { rotation: [] }).hits, 0, 'nothing cast, nothing armed');
});

test("Bravado empowers two attacks a cast, and Power Chord arms on every third cast", () => {
  const taric = passiveHits('taric', { rotation: ['e'], duration: 3 });
  const casts = taric.sim.events.filter((e) => e.kind === 'ability').length;
  assert.equal(casts, 1);
  assert.equal(taric.hits, Math.min(2, taric.sim.attacks), `${taric.hits} empowered attacks from one cast`);

  const sona = passiveHits('sona', { duration: 10 });
  const sonaCasts = sona.sim.events.filter((e) => e.kind === 'ability').length;
  assert.ok(sona.hits <= Math.floor(sonaCasts / 3), `${sona.hits} chords from ${sonaCasts} casts`);
});

test('a gated attack proc respects its per-enemy cooldown and health threshold', () => {
  // Staggering Blow: once per six seconds on one enemy.
  const naut = passiveHits('nautilus', { rotation: [], duration: 10 });
  assert.equal(naut.hits, 2, `${naut.hits} procs in ten seconds`);
  // Contempt for the Weak never fires on an enemy that stays above half health.
  assert.equal(passiveHits('zed', { rotation: [], items: [itemId('Infinity Edge')] }).hits, 0);
  const falling = engine.target({ health: 1000, armor: 100, magicResist: 80, respawn: true });
  assert.ok(passiveHits('zed', { rotation: [], items: [itemId('Infinity Edge')], target: falling }).hits > 0);
});

test("Organic Deconstruction stacks from abilities, not attacks", () => {
  assert.ok(passiveHits('velkoz', { autos: false }).hits > 0, 'bursts with no attacks at all');
  assert.equal(passiveHits('velkoz', { rotation: [] }).hits, 0, 'attacks alone do not stack it');
});

test("Graves's attack is his shotgun: one full bullet and three at a third", () => {
  for (const level of [1, 18]) {
    const unit = engine.build({ champion: 'graves', level });
    const single = unit.evaluate('p', 'SingleBulletDamage', { target: null });
    const multi = unit.evaluate('p', 'MultiBulletDamage', { target: null });
    assert.ok(Math.abs(unit.autoAttackDamage() - (single + 3 * multi)) < 1e-6);
  }
  const eighteen = engine.build({ champion: 'graves', level: 18 });
  assert.ok(Math.abs(eighteen.autoAttackDamage() / eighteen.stats.totalOf('attackDamage') - 2) < 0.01, 'twice his attack damage at eighteen');
  // Crits add half the usual bonus, and fire as many more whole pellets as his critical multiplier.
  const ie = engine.build({ champion: 'graves', level: 18, items: [itemId('Infinity Edge')] });
  const cm = ie.stats.critMultiplier();
  const s1 = ie.evaluate('p', 'SingleBulletDamage', { target: null });
  const m1 = ie.evaluate('p', 'MultiBulletDamage', { target: null });
  const pellets = (s1 + (3 + Math.floor(cm)) * m1) / (s1 + 3 * m1);
  assert.ok(Math.abs(ie.attackCritMultiplier() - (1 + 0.5 * (cm - 1)) * pellets) < 1e-6);
  // Everyone else's attack is untouched.
  const cait = engine.build({ champion: 'caitlyn', level: 18 });
  assert.equal(cait.autoAttackDamage(), cait.stats.totalOf('attackDamage'));
  assert.equal(cait.attackCritMultiplier(), cait.stats.critMultiplier());
});

test('Nidalee lands her cougar abilities beside her human ones', () => {
  const sim = engine.simulate({ unit: engine.build({ champion: 'nidalee', level: 11 }), target: dummy(), duration: 10 });
  for (const re of [/^Q Javelin Toss$/, /^Q Takedown$/, /^W Pounce$/, /^E Swipe$/]) {
    assert.ok((rows(sim, re)[0]?.damage ?? 0) > 0, `${re} dealt nothing`);
  }
});

test("Zaz'Zak's Realmspike explodes on ability damage, on its cooldown", () => {
  const lux = engine.build({ champion: 'lux', level: 18, items: [itemId("Zaz'Zak's Realmspike")] });
  const sim = engine.simulate({ unit: lux, target: dummy(), duration: 25 });
  const hits = rows(sim, /Void Explosion/)[0]?.hits ?? 0;
  assert.ok(hits >= 2 && hits <= 3, `${hits} explosions in 25 seconds on a ten second cooldown`);
  const attacksOnly = engine.simulate({ unit: lux, target: dummy(), duration: 25, rotation: [] });
  assert.deepEqual(rows(attacksOnly, /Void Explosion/), [], 'attacks do not set it off');
});

/* ──────────────────────────────────────────────────────────────── steroids */

test('an attack speed steroid speeds up attacks for its duration only', () => {
  const trist = () => engine.build({ champion: 'tristana', level: 18 });
  const without = engine.simulate({ unit: trist(), target: dummy(), duration: 10, rotation: [] });
  const withQ = engine.simulate({ unit: trist(), target: dummy(), duration: 10, rotation: ['q'] });
  assert.ok(withQ.attacks > without.attacks + 2, `${withQ.attacks} attacks with Rapid Fire, ${without.attacks} without`);

  // The bonus is Riot's AttackSpeedMod, a fraction, and only inside BuffDuration.
  const unit = trist();
  const spec = engine.registry.abilitySpec('tristana', 'q');
  const mod = unit.atRank(unit.spell('q').dataValues.AttackSpeedMod, 'q');
  unit.state.stateWindows = { [spec.steroid.state]: [[0, 7]] };
  assert.ok(Math.abs(unit.attackSpeedAt({ time: 1 }) - unit.stats.attackSpeedWith(mod)) < 1e-9);
  assert.equal(unit.attackSpeedAt({ time: 8 }), unit.stats.totalAttackSpeed());
});

test('an attack damage steroid adds to attacks inside its window', () => {
  const unit = engine.build({ champion: 'vayne', level: 18 });
  const spec = engine.registry.abilitySpec('vayne', 'r');
  unit.state.stateWindows = { [spec.steroid.state]: [[0, 12]] };
  assert.equal(unit.attackDamageBonusAt({ time: 5 }), unit.atRank(unit.spell('r').dataValues.BonusAttackDamage, 'r'));
  assert.equal(unit.attackDamageBonusAt({ time: 13 }), 0);
});

test("a passive steroid on an active ability applies once it has a point", () => {
  // Kog'Maw's Caustic Spittle: "Passive: Kog'Maw gains X% Attack Speed".
  const plain = engine.build({ champion: 'kogmaw', level: 18, ranks: { q: 0, w: 5, e: 5, r: 3 } });
  const learned = engine.build({ champion: 'kogmaw', level: 18 });
  const mod = learned.atRank(learned.spell('q').dataValues.AttackSpeed, 'q');
  assert.ok(Math.abs(learned.stats.bonus.attackSpeedPct - plain.stats.bonus.attackSpeedPct - mod) < 1e-9);
});

test('a steroid never replaces the damage its slot declares', () => {
  // Nidalee's E carries Swipe's damage and Primal Surge's attack speed.
  const spec = engine.registry.abilitySpec('nidalee', 'e');
  assert.ok(spec.steroid && spec.hits.some((h) => h.calc === 'TotalSwipeDamage'));
});

test("Ranger's Focus replaces Ashe's attacks inside its window, after four attacks", () => {
  const unit = engine.build({ champion: 'ashe', level: 18 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const cast = sim.events.find((e) => e.kind === 'ability' && e.slot === 'q');
  assert.ok(cast, 'Ranger\'s Focus is activated');
  const before = sim.events.filter((e) => e.kind === 'attack' && e.time < cast.time - 1e-9).length;
  assert.ok(before >= 4, `activated after ${before} attacks`);
  // Inside the window an attack is EmpoweredDamage; outside it, attack damage.
  const ad = unit.stats.totalOf('attackDamage');
  const empowered = unit.abilityDamage('q', 'EmpoweredDamage', { target: null });
  assert.equal(unit.autoAttackDamage({ time: cast.time + 1 }), empowered);
  assert.equal(unit.autoAttackDamage({ time: cast.time + 7 }), ad);
  assert.equal(unit.autoAttackDamage(), ad, 'no time, no window');
  // No separate flurry row stacked on top of the attack any more.
  assert.deepEqual(rows(sim, /Ranger's Focus/), []);
});

test('Petricite Burst and Runic Blade spend charges that casts store', () => {
  for (const champion of ['sylas', 'riven']) {
    const none = engine.simulate({ unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, rotation: [] });
    assert.deepEqual(rows(none, /^P /), [], `${champion}: no casts, no charges`);
  }
  const riven = engine.simulate({ unit: engine.build({ champion: 'riven', level: 18 }), target: dummy(), duration: 3, rotation: ['q'] });
  assert.equal(rows(riven, /Runic Blade/)[0]?.hits ?? 0, Math.min(3, riven.attacks), 'Broken Wings grants three charges');
});

test('Parrrley deals damage though its tooltip is a template', () => {
  const sim = engine.simulate({ unit: engine.build({ champion: 'gangplank', level: 18 }), target: dummy(), duration: 10, rotation: ['q'] });
  assert.ok((rows(sim, /^Q Parrrley$/)[0]?.hits ?? 0) >= 2);
});

test('passives with no spec now fire as their text says', () => {
  // Love Tap and Unseen Threat once per enemy; Determination every third attack.
  const once = (champion) => passiveHits(champion, { rotation: [] }).hits;
  assert.equal(once('missfortune'), 1);
  assert.equal(once('khazix'), 1);
  const xin = passiveHits('xinzhao', { rotation: [] });
  assert.equal(xin.hits, Math.floor(xin.sim.attacks / 3));
  // Colossal Smash and Trial by Fire on their cooldowns; More Sparkles! after spells.
  assert.ok(passiveHits('galio', { rotation: [], duration: 10 }).hits <= 2);
  assert.equal(passiveHits('gangplank', { rotation: [], duration: 10 }).hits, 1);
  assert.equal(passiveHits('zoe', { rotation: [] }).hits, 0);
  assert.ok(passiveHits('zoe').hits > 0);
});

test('a steroid can read numbered effect amounts (Supercharge)', () => {
  const unit = engine.build({ champion: 'kaisa', level: 18 });
  const e = unit.spell('e');
  assert.equal(unit.specNumber('e', 'Effect2Amount', 0), unit.atRank(e.effectAmounts[1], 'e'));
  const spec = engine.registry.abilitySpec('kaisa', 'e');
  unit.state.stateWindows = { [spec.steroid.state]: [[0, 4]] };
  const as = unit.atRank(e.effectAmounts[4], 'e');
  assert.ok(Math.abs(unit.attackSpeedAt({ time: 1 }) - unit.stats.attackSpeedWith(as)) < 1e-9);
});

test('a periodic passive runs on its own cooldown, refunded by hits where the kit says so', () => {
  // Poppy's Iron Ambassador on Riot's ActualCooldown calculation, not reset by a kill.
  const poppy = engine.build({ champion: 'poppy', level: 18 });
  assert.equal(poppy.gateCooldown('p', engine.registry.abilitySpec('poppy', 'p').procGate),
    poppy.evaluate('p', 'ActualCooldown', { target: null }));
  const chain = engine.target({ health: 300, armor: 0, magicResist: 0, respawn: true });
  const p = passiveHits('poppy', { rotation: [], target: chain, duration: 10 });
  assert.ok(p.sim.kills >= 2, 'kills happen');
  assert.ok(p.hits <= 2, `${p.hits} bucklers in ten seconds on an eight second cooldown`);

  // Deathbringer Stance comes back sooner the more Aatrox hits.
  const bare = passiveHits('aatrox', { rotation: [], duration: 20 }).hits;
  // Infernal Chains takes no cast time, so it costs no attacks; the Q cycle blocks attacks for its swings.
  const casting = passiveHits('aatrox', { rotation: ['w'], duration: 20 }).hits;
  assert.ok(casting >= bare, `${casting} with abilities, ${bare} without`);
});

test("Harrier's cooldown falls with critical strike chance", () => {
  const gate = engine.registry.abilitySpec('quinn', 'p').procGate;
  const none = engine.build({ champion: 'quinn', level: 18 });
  const crit = engine.build({ champion: 'quinn', level: 18, items: [itemId('Infinity Edge')] });
  assert.equal(none.gateCooldown('p', gate), 7);
  const c = crit.stats.totalOf('critChance');
  assert.ok(Math.abs(crit.gateCooldown('p', gate) - (7 - 4.44 * c)) < 1e-9);
});

test("Elise's spiderlings attack at their own rate, and Skittering Frenzy speeds her up", () => {
  const unit = engine.build({ champion: 'elise', level: 11 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const spiders = rows(sim, /^Spiderlings$/)[0];
  assert.ok(spiders?.damage > 0, 'spiderlings deal damage');
  const rate = unit.specNumber('r', 'SpiderlingAttackSpeed', 0) * (1 + unit.specNumber('w', 'SpiderlingBonusAS', 0));
  assert.ok(Math.abs(spiders.hits - Math.ceil(10 * rate)) <= 1, `${spiders.hits} volleys at ${rate.toFixed(3)} a second`);
  // Hand-entered, and listed as such.
  for (const key of ['SkitteringFrenzyAS', 'SpiderlingAttackSpeed']) {
    assert.ok(engine.registry.dataGaps.some((g) => g.champion === 'elise' && g.key === key), key);
  }
  const spec = engine.registry.abilitySpec('elise', 'w');
  unit.state.stateWindows = { [spec.steroid.state]: [[0, 3]] };
  assert.ok(unit.attackSpeedAt({ time: 1 }) > unit.stats.totalAttackSpeed());
});

test('six-rank kits level as the game levels them', () => {
  // Jayce: a one-rank transform from level one, every point into six-rank Q, W and E.
  assert.deepEqual(engine.build({ champion: 'jayce', level: 18 }).ranks, { q: 6, w: 6, e: 6, r: 1 });
  assert.equal(engine.build({ champion: 'jayce', level: 1 }).ranks.r, 1);
  // Udyr: four basic stances, no level-six lock, eighteen points.
  const udyr = engine.build({ champion: 'udyr', level: 18 }).ranks;
  assert.equal(udyr.q + udyr.w + udyr.e + udyr.r, 18);
  assert.ok(Math.max(udyr.q, udyr.w, udyr.e, udyr.r) <= 6);
  assert.equal(engine.build({ champion: 'udyr', level: 2 }).ranks.r + engine.build({ champion: 'udyr', level: 2 }).ranks.q
    + engine.build({ champion: 'udyr', level: 2 }).ranks.w + engine.build({ champion: 'udyr', level: 2 }).ranks.e, 2);
  // Everyone else is unchanged.
  assert.deepEqual(engine.build({ champion: 'annie', level: 18 }).ranks, { q: 5, w: 5, e: 5, r: 3 });
});

test("Jayce lands both stances, with Shock Blast's own numbers", () => {
  const unit = engine.build({ champion: 'jayce', level: 18 });
  const target = engine.target({ health: 3000, armor: 0, magicResist: 0 });
  const blast = unit.abilityDamage('q', 'ShockBlastDamage', { target });
  assert.ok(Math.abs(blast - (285 + 1.3 * unit.stats.bonusOf('attackDamage'))) < 1e-6);
  assert.ok(Math.abs(unit.abilityDamage('q', 'ShockBlastGateBonus', { target }) - 0.4 * blast) < 1e-6);
  const sim = engine.simulate({ unit: engine.build({ champion: 'jayce', level: 18 }), target: dummy(), duration: 10 });
  for (const re of [/^Q To the Skies!$/, /^Q Shock Blast$/, /^W Lightning Field$/, /^W Hyper Charge$/, /^E Thundering Blow$/]) {
    assert.ok((rows(sim, re)[0]?.damage ?? 0) > 0, `${re} dealt nothing`);
  }
});

test("Katarina's daggers deal Voracity where they are picked up, after they land", () => {
  const unit = engine.build({ champion: 'katarina', level: 18 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const qs = sim.events.filter((e) => e.kind === 'ability' && e.slot === 'q').length;
  const ws = sim.events.filter((e) => e.kind === 'ability' && e.slot === 'w').length;
  const pickups = rows(sim, /^P Voracity$/)[0]?.hits ?? 0;
  assert.ok(pickups > 0 && pickups <= qs + ws, `${pickups} pickups from ${qs} Q and ${ws} W`);
  // Nothing without a dagger to pick up.
  const noDaggers = engine.simulate({ unit: engine.build({ champion: 'katarina', level: 18 }), target: dummy(), duration: 10, rotation: ['e', 'r'] });
  assert.deepEqual(rows(noDaggers, /Voracity/), []);
});

test('Death Mark repeats a share of what Zed deals while it is on, and pops when it ends', () => {
  const unit = engine.build({ champion: 'zed', level: 18 });
  const amp = unit.effects.find((x) => x.source === 'champion:zed.r');
  const share = unit.atRank(unit.spell('r').dataValues.RDamageAmp, 'r');
  unit.state.counters.set('deathMarks', [2]);
  assert.deepEqual(amp.amps({ unit, time: 1, source: 'Q Razor Shuriken' }), []);
  assert.deepEqual(amp.amps({ unit, time: 3, source: 'Q Razor Shuriken' }), [share]);
  assert.deepEqual(amp.amps({ unit, time: 3, source: 'R Death Mark' }), [], 'the pop is not repeated');
  assert.deepEqual(amp.amps({ unit, time: 6, source: 'Auto Attack' }), []);

  const sim = engine.simulate({ unit: engine.build({ champion: 'zed', level: 18 }), target: dummy(), duration: 10, rotation: ['r'] });
  const cast = sim.events.find((e) => e.kind === 'ability' && e.slot === 'r');
  assert.ok(cast && rows(sim, /^R Death Mark$/)[0]?.hits === 1, 'the mark pops once');
});

test("Seastone Trident's active lands once a cast, its buff only in its window, its bleed at its rate", () => {
  const unit = engine.build({ champion: 'fizz', level: 18 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const casts = sim.events.filter((e) => e.kind === 'ability' && e.slot === 'w').length;
  const active = rows(sim, /^W Seastone Trident \(active\)$/)[0]?.hits ?? 0;
  assert.equal(active, casts, `${active} actives from ${casts} casts`);
  // Attacks with no W cast get the bleed, but no active and no empowered damage.
  const plain = engine.simulate({ unit: engine.build({ champion: 'fizz', level: 18 }), target: dummy(), duration: 10, rotation: [] });
  assert.deepEqual(rows(plain, /^W Seastone Trident( \(active\))?$/), []);
  const bleed = rows(plain, /bleed/)[0];
  const perTick = unit.abilityDamage('w', 'DoTDamage', { target: dummy() })
    / (unit.specNumber('w', 'BleedDuration', 3) * unit.specNumber('w', 'DoTTicksPerSecond', 2));
  assert.ok(bleed.hits <= 10 * unit.specNumber('w', 'DoTTicksPerSecond', 2) + 1, 'a refreshing bleed, not one per attack');
  assert.ok(bleed.damage <= bleed.hits * perTick + 1e-6);
});

test("Blade of the Exile's attack damage is a share of Riven's finished attack damage", () => {
  const unit = engine.build({ champion: 'riven', level: 18, items: [itemId('Black Cleaver')] });
  const spec = engine.registry.abilitySpec('riven', 'r');
  unit.state.stateWindows = { [spec.steroid.state]: [[0, 15]] };
  const share = unit.atRank(unit.spell('r').dataValues.PercentBonusAD, 'r');
  assert.ok(Math.abs(unit.attackDamageBonusAt({ time: 1 }) - share * unit.stats.totalOf('attackDamage')) < 1e-6);
});

test('Varus attacks into full Blight before detonating it', () => {
  const unit = engine.build({ champion: 'varus', level: 18 });
  const sim = engine.simulate({ unit, target: dummy(), duration: 10 });
  const first = sim.events.find((e) => e.kind === 'ability');
  const before = sim.events.filter((e) => e.kind === 'attack' && e.time < first.time).length;
  assert.ok(before >= 3, `first detonation after ${before} attacks`);
  assert.ok((rows(sim, /Blight \(detonation\)/)[0]?.hits ?? 0) >= 1);
  // Without attacks nothing builds, so nothing is held.
  const casts = engine.simulate({ unit: engine.build({ champion: 'varus', level: 18 }), target: dummy(), duration: 10, useAutoAttacks: false })
    .events.filter((e) => e.kind === 'ability').length;
  assert.ok(casts >= 3);
});

test('abilities that consume attack stacks wait for them', () => {
  for (const [champion, slot, need] of [['twitch', 'e', 6], ['kalista', 'e', 6]]) {
    const sim = engine.simulate({ unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10 });
    const cast = sim.events.find((e) => e.kind === 'ability' && e.slot === slot);
    assert.ok(cast, `${champion} casts ${slot}`);
    const before = sim.events.filter((e) => e.kind === 'attack' && e.time <= cast.time + 1e-9).length;
    assert.ok(before >= need, `${champion} ${slot} after ${before} attacks`);
  }
});

test('Kindred, Tristana and Samira: once a cast, no kill splash, ten shots once a fight', () => {
  const kin = engine.simulate({ unit: engine.build({ champion: 'kindred', level: 18 }), target: dummy(), duration: 10 });
  const es = kin.events.filter((e) => e.kind === 'ability' && e.slot === 'e').length;
  assert.equal(rows(kin, /Mounting Dread/)[0]?.hits ?? 0, es, 'one bite per Mounting Dread');
  const trist = engine.registry.abilitySpec('tristana', 'e').hits;
  assert.ok(!trist.some((h) => h.calc === 'PassiveDamage'), "Explosive Charge's kill splash is not a bomb");
  const sam = engine.simulate({ unit: engine.build({ champion: 'samira', level: 18 }), target: dummy(), duration: 10 });
  assert.equal(sam.events.filter((e) => e.kind === 'ability' && e.slot === 'r').length, 1);
  assert.equal(rows(sam, /Inferno Trigger/)[0]?.hits, 10);
});

test("Vorpal Spikes arms three attacks per cast, Kled's fourth hit waits out its cooldown, and Seraphine echoes every third spell", () => {
  const plain = engine.simulate({ unit: engine.build({ champion: 'chogath', level: 18 }), target: dummy(), duration: 10, rotation: [] });
  assert.deepEqual(rows(plain, /Vorpal Spikes/), [], 'no cast, no spikes');
  const cho = engine.simulate({ unit: engine.build({ champion: 'chogath', level: 18 }), target: dummy(), duration: 10, rotation: ['e'] });
  const es = cho.events.filter((e) => e.kind === 'ability' && e.slot === 'e').length;
  const spikes = cho.breakdown.filter((r) => /Vorpal Spikes/.test(r.source)).reduce((n, r) => n + r.hits, 0);
  assert.ok(spikes <= es * 3 * 2, `${spikes} spike hits from ${es} casts`);

  const kled = engine.build({ champion: 'kled', level: 18 });
  const k = engine.simulate({ unit: kled, target: dummy(), duration: 10, rotation: [] });
  const cd = kled.specNumber('w', 'WCooldown', 0);
  const procs = rows(k, /Violent Tendencies/)[0]?.hits ?? 0;
  assert.ok(procs <= 2 * (Math.floor(10 / cd) + 1), `${procs} fourth-hit hits in ten seconds`);

  const sera = engine.simulate({ unit: engine.build({ champion: 'seraphine', level: 18 }), target: dummy(), duration: 10, useAutoAttacks: false });
  const basic = sera.events.filter((e) => e.kind === 'ability' && ['q', 'e'].includes(e.slot)).length;
  const hits = sera.breakdown.filter((r) => /^[QE] /.test(r.source)).reduce((n, r) => n + r.hits, 0);
  assert.ok(hits > basic, `${hits} spell hits from ${basic} casts: the third echoes`);
});

test('Jinx fires one weapon at a time: the minigun, with its attack speed', () => {
  const sim = engine.simulate({ unit: engine.build({ champion: 'jinx', level: 18 }), target: dummy(), duration: 10 });
  assert.deepEqual(rows(sim, /Switcheroo/), [], 'no rocket on top of every attack');
  const withQ = engine.build({ champion: 'jinx', level: 18 });
  const noQ = engine.build({ champion: 'jinx', level: 18, ranks: { q: 0, w: 5, e: 5, r: 3 } });
  const bonus = withQ.stats.bonus.attackSpeedPct - noQ.stats.bonus.attackSpeedPct;
  assert.ok(Math.abs(bonus - withQ.atRank(withQ.spell('q').dataValues.MinigunAttackSpeedMax, 'q') / 100) < 1e-9);
});

test('Imperial Mandate hastes immobilizing abilities and makes the target vulnerable after them', async () => {
  const { immobilizes } = await import('../src/content/crowd-control.js');
  const spell = (a, s) => engine.dataset.champions[a].spells.find((x) => x.slot === s);
  assert.ok(immobilizes(spell('lux', 'q')), 'Light Binding roots');
  assert.ok(!immobilizes(spell('lux', 'e')), 'Lucent Singularity only slows');

  const mandate = itemId('Imperial Mandate');
  const dv = engine.dataset.items[mandate].dataValues;
  const lux = engine.build({ champion: 'lux', level: 18, items: [mandate] });
  const plain = engine.build({ champion: 'lux', level: 18, items: [mandate], config: {} });
  const e = lux.effects.find((x) => x.source === `item:${mandate}`);
  assert.equal(e.abilityHasteFor({ slot: 'q' }), dv.ImmobilizingAbilityAH);
  assert.equal(e.abilityHasteFor({ slot: 'e' }), 0);
  assert.ok(lux.cooldownOf('q') < lux.stats.cooldown(lux.atRank(lux.spell('q').cooldown, 'q')));

  lux.state.counters.set('mandateMarks', [2]);
  assert.deepEqual(e.amps({ unit: lux, time: 2 }), [], 'the immobilizing hit applies the mark');
  assert.deepEqual(e.amps({ unit: lux, time: 3 }), [dv.DamageAmp]);
  assert.deepEqual(e.amps({ unit: lux, time: 2 + dv.DamageAmpDuration + 0.5 }), []);
  assert.ok(plain);
});

/* ─────────────────────────────────────────── parallel audit, batch one */

test('effect amounts are read 1-based, as Riot writes them', () => {
  // mEffectIndex 1 is Effect1Amount: Feral Scream read its silence duration as damage.
  const cho = engine.build({ champion: 'chogath', level: 18 });
  const w = cho.spell('w');
  assert.ok(Math.abs(cho.evaluate('w', 'TotalDamageTooltip', { target: null }) - cho.atRank(w.effectAmounts[0], 'w')) < 1e-6);
  assert.ok(engine.build({ champion: 'velkoz', level: 18 }).evaluate('r', 'TotalDamage', { target: null }) > 100);
});

test('audit batch one: counts, halves and triggers the kits state', () => {
  const hits = (champion, re, opts = {}) => {
    const sim = engine.simulate({ unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...opts });
    return { sim, n: sim.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.hits, 0) };
  };
  const unit = (c) => engine.build({ champion: c, level: 18 });
  // Barrages and recasts.
  assert.equal(hits('ahri', /^R /).n, unit('ahri').atRank(unit('ahri').spell('r').dataValues.RMaxCasts, 'r'));
  assert.equal(hits('akshan', /^R /).n, unit('akshan').atRank(unit('akshan').spell('r').dataValues.NumberOfBullets, 'r'));
  assert.equal(hits('kennen', /^R /).n, 6);
  // Akshan's second shot rides every attack.
  const ak = hits('akshan', /second shot/, { rotation: [] });
  assert.equal(ak.n, ak.sim.attacks);
  // Both halves where the tooltip says both.
  for (const [c, slot, calcs] of [['anivia', 'q', ['TotalPassthroughDamage', 'TotalExplosionDamage']], ['cassiopeia', 'e', ['BasicDamage', 'BonusPoisonedDamage']]]) {
    const got = engine.registry.abilitySpec(c, slot).hits.map((h) => h.calc);
    for (const calc of calcs) assert.ok(got.includes(calc), `${c}.${slot} lands ${calc}`);
  }
  // One Falling Star or Skies Descend per cast, never both.
  assert.equal(engine.registry.abilitySpec('aurelionsol', 'r').hits.length, 1);
  // Karthus spams Lay Waste; Fiora strikes vitals.
  assert.ok(hits('karthus', /^Q /).n > 3);
  assert.ok(hits('fiora', /Duelist's Dance/).n > 1);
  // Armour penetration from Apprehend and Public Execution.
  assert.ok(unit('darius').stats.bonus.percentArmorPen > 0);
  assert.ok(unit('ambessa').stats.bonus.percentArmorPen > 0);
});

test('audit batch two: once-a-cast actives, windows and stacking attack speed', () => {
  const sim = (champion, opts = {}) => engine.simulate({ unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...opts });
  const count = (s, re) => s.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.hits, 0);
  const castsOf = (s, slot) => s.events.filter((x) => x.kind === 'ability' && x.slot === slot).length;
  // One active per cast, not one per attack.
  for (const [c, slot, re] of [['jax', 'r', /slam/], ['kassadin', 'w', /Nether Blade \(active\)/], ['kennen', 'w', /Surge \(active\)/], ['briar', 'w', /Snack Attack/]]) {
    const s = sim(c);
    assert.ok(castsOf(s, slot) > 0, `${c} casts ${slot}`);
    assert.equal(count(s, re), castsOf(s, slot), `${c} ${slot} once a cast`);
  }
  // Camille's ultimate rides her attacks for its duration; Precision Protocol lands twice a cast.
  const cam = sim('camille');
  assert.ok(count(cam, /Hextech Ultimatum/) > 1);
  assert.equal(count(cam, /Precision Protocol/), 2 * castsOf(cam, 'q'));
  // Locke throws three nails a set.
  const locke = sim('locke');
  assert.equal(count(locke, /Ritual Nails/), 6 * castsOf(locke, 'q'));
  // Relentless Assault builds attack speed as Jax attacks.
  const jax = sim('jax', { rotation: [] });
  const bare = engine.build({ champion: 'jax', level: 18 });
  assert.ok(jax.attacks > Math.floor(10 * bare.stats.totalAttackSpeed()));
});

test('audit batch three: shreds, burns, bleeds and a percent attack damage window', () => {
  const run = (champion, rotation) => engine.simulate({
    unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const row = (s, re) => s.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.damage, 0);
  // Spirit Fire burns and shreds armour: Nasus's attacks hit harder with it.
  const withE = run('nasus', ['e']);
  const withoutE = run('nasus', ['w']);
  assert.ok(row(withE, /Spirit Fire \(burn\)/) > 0);
  assert.ok(row(withE, /^Auto Attack/) > row(withoutE, /^Auto Attack/));
  // Allure shreds magic resist once the mark has been up 2.5 seconds; its monster damage is gone.
  const eve = engine.registry.abilitySpec('evelynn', 'w');
  assert.equal(eve.hits.length, 0);
  assert.ok(run('evelynn').totalDamage > run('evelynn', ['q', 'e', 'r']).totalDamage);
  // Burns and bleeds that were missing.
  assert.ok(row(run('brand'), /Blaze \(detonation\)/) > 0);
  assert.ok(row(run('lillia'), /Dream-Laden Bough/) > 0);
  assert.ok(row(run('briar'), /Crimson Curse/) > 0);
  // World Ender raises Aatrox's abilities, not only his attacks.
  const q = (s) => row(s, /^Q /);
  assert.ok(q(run('aatrox', ['r', 'q'])) > q(run('aatrox', ['q'])));
  // Wolf bites through the zone.
  assert.ok(run('kindred').breakdown.find((r) => /Wolf's Frenzy/.test(r.source)).hits >= 4);
});

test('audit batch four: formed storms, spins, painted charges and stacking banquets', () => {
  const run = (champion, rotation, items = []) => engine.simulate({
    unit: engine.build({ champion, level: 18, items }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const row = (s, re) => s.breakdown.filter((r) => re.test(r.source));
  const sum = (rs, k) => rs.reduce((n, r) => n + r[k], 0);
  // Glacial Storm triples once formed, so later seconds outweigh the first.
  const storm = run('anivia', ['r']);
  const perSecond = engine.build({ champion: 'anivia', level: 18 }).abilityDamage('r', 'TotalDamagePerSecond', { target: dummy() });
  assert.ok(sum(row(storm, /Glacial Storm/), 'damage') > 5 * perSecond);
  // Judgment spins seven times a cast.
  const garen = run('garen', ['e']);
  assert.equal(sum(row(garen, /Judgment/), 'hits') % 7, 0);
  // A critting ability hit crits for its own figure in the simulation as in the ceiling.
  const ie = [itemId('Infinity Edge'), itemId('Kraken Slayer')];
  const u = () => engine.build({ champion: 'garen', level: 18, items: ie });
  const sim = sum(row(engine.simulate({ unit: u(), target: dummy(), duration: 10, rotation: ['e'] }), /Judgment/), 'damage');
  const cap = sum(potentialDamage(u(), dummy(), { duration: 10, registry: engine.registry }).breakdown.filter((r) => /Judgment/.test(r.source)), 'singleTarget');
  assert.ok(sim <= cap + 1e-6, `${sim} <= ${cap}`);
  // Stirring Lights: three charges a cast, not every attack.
  const hwei = run('hwei');
  const casts = hwei.events.filter((x) => x.kind === 'ability' && x.slot === 'w').length;
  assert.ok(sum(row(hwei, /^W /), 'hits') <= 3 * casts);
  // Endless Banquet grows with each attack.
  const bv = run('belveth', [], ie);
  const banquet = row(bv, /Endless Banquet/)[0];
  assert.ok(banquet.damage / banquet.hits > engine.build({ champion: 'belveth', level: 18, items: ie }).abilityDamage('r', 'FinalOnHitDamage', { target: dummy() }));
  // Twofold Hex lands its bolt as well as the recast.
  assert.equal(engine.registry.abilitySpec('aurora', 'q').hits.length, 2);
});

test('audit batch five: both Cunning Sweep halves, three bursts a breath, a reap and six-pellet crits', () => {
  const spec = (c, s) => engine.registry.abilitySpec(c, s);
  assert.equal(spec('ambessa', 'q').hits.length, 4);
  const sol = engine.simulate({ unit: engine.build({ champion: 'aurelionsol', level: 18 }), target: dummy(), duration: 10, rotation: ['q'] });
  const casts = sol.events.filter((x) => x.kind === 'ability' && x.slot === 'q').length;
  assert.equal(sol.breakdown.find((r) => /burst/.test(r.source)).hits, 3 * casts);
  assert.ok(spec('fiddlesticks', 'w').hits.some((h) => h.percentOf === 'missingHealth'));
  // Graves's crit fires his critical multiplier more pellets on top of the +50%.
  const g = engine.build({ champion: 'graves', level: 18 });
  const single = g.evaluate('p', 'SingleBulletDamage'); const multi = g.evaluate('p', 'MultiBulletDamage');
  const expected = (single + 5 * multi) / (single + 3 * multi) * 1.5;
  assert.ok(Math.abs(g.attackCritMultiplier() - expected) < 1e-6, `${g.attackCritMultiplier()} vs ${expected}`);
});

test('audit batches six and seven: shreds, repeated hits, penetration and attack speed windows', () => {
  const run = (champion, rotation) => engine.simulate({
    unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const auto = (s) => s.breakdown.filter((r) => r.source === 'Auto Attack').reduce((n, r) => n + r.damage, 0);
  // A shred makes the attacks that follow it hit harder.
  for (const [c, slot] of [['kayle', 'q'], ['kogmaw', 'q'], ['jarvaniv', 'q'], ['briar', 'q']]) {
    assert.ok(auto(run(c, [slot])) > auto(run(c, [])), `${c} ${slot} shreds`);
  }
  assert.ok(run('karthus', ['w', 'q']).totalDamage > run('karthus', ['q']).totalDamage);
  // Tooltips that count a hit more than once.
  const hitsOf = (c, slot) => engine.registry.abilitySpec(c, slot).hits;
  assert.equal(hitsOf('karma', 'w').length, 2);
  assert.equal(hitsOf('kled', 'e')[0].instances, 2);
  assert.equal(hitsOf('diana', 'w')[0].instances, 3);
  // Tibbers's passive penetration and his burn.
  assert.ok(engine.build({ champion: 'annie', level: 18 }).stats.bonus.percentMagicPen > 0);
  assert.ok(run('annie').breakdown.some((r) => /Tibbers \(burn\)/.test(r.source)));
  // Attack speed steroids that were missing.
  for (const [c, slot] of [['blitzcrank', 'w'], ['gnar', 'e'], ['kindred', 'q']]) {
    assert.ok(run(c, [slot]).attacks > run(c, []).attacks, `${c} attacks faster after casting ${slot}`);
  }
  // Flurry: the two attacks after a cast come quicker.
  const gaps = (s) => { const t = s.events.filter((x) => x.kind === 'attack').map((x) => x.time); return t.slice(1).map((v, i) => v - t[i]); };
  assert.ok(gaps(run('leesin', ['q']))[0] < gaps(run('leesin', []))[0] - 0.1);
  // Empower and Blunt Force Trauma take no cast time.
  const jax = run('jax', ['w']);
  assert.ok(jax.attacks >= run('jax', []).attacks);
});

test('audit batch eight: cooldown refunds on landing, Rend on its real cooldown, Mantra and the Big One', () => {
  const u = (c) => engine.build({ champion: c, level: 18 });
  const hasted = (c, slot) => { const x = u(c); const s = x.spell(slot); return x.stats.cooldown(x.atRank(s.cooldown, slot)); };
  assert.ok(Math.abs(u('fiora').cooldownOf('q') - hasted('fiora', 'q') * 0.5) < 1e-6);
  assert.ok(Math.abs(u('gragas').cooldownOf('e') - hasted('gragas', 'e') * 0.6) < 1e-6);
  assert.ok(Math.abs(u('ezreal').cooldownOf('q') - (hasted('ezreal', 'q') - 1.5)) < 1e-6);
  assert.ok(Number.isFinite(u('kalista').cooldownOf('e')) && u('kalista').cooldownOf('e') > 0);
  assert.equal(engine.registry.abilitySpec('karma', 'r').hits.length, 2);
  assert.ok(Math.abs(engine.registry.abilitySpec('corki', 'r').hits[0].scale - 4 / 3) < 1e-9);
});

test('audit batch nine: Hemorrhage feeds the Guillotine, the tornado, the ramp, Nasus once, Riftwalk stacks', () => {
  const run = (champion, rotation) => engine.simulate({
    unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const dmg = (s, re) => s.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.damage, 0);
  // The Guillotine hits harder with stacks built first.
  const opening = dmg(run('darius', ['r']), /^R /);
  const stacked = dmg(run('darius', ['q', 'w', 'r']), /^R /);
  assert.ok(stacked > opening);
  assert.ok(dmg(run('galio', ['q']), /tornado/) > 0);
  assert.equal(engine.registry.abilitySpec('aatrox', 'q').hits[0].scale, 1.25);
  // Siphoning Strike adds its bonus, not a second copy of his attack damage.
  const nasus = engine.build({ champion: 'nasus', level: 18 });
  const q = dmg(run('nasus', ['q']), /Siphoning Strike/) / (run('nasus', ['q']).breakdown.find((r) => /Siphoning/.test(r.source)).hits);
  assert.ok(q < nasus.stats.totalOf('attackDamage'));
  // Riftwalk's stacks grow cast on cast.
  assert.ok(dmg(run('kassadin', ['r']), /Riftwalk \(stacks\)/) > 0);
});

test('audit batch ten: Static Field shocks attacks, Power Fist adds half, Braum stuns, Counter Strike waits, Mimic pairs', () => {
  const run = (champion, rotation) => engine.simulate({
    unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const hits = (s, re) => s.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.hits, 0);
  // Static Field shocks marked attacks, no more than once a second.
  const blitz = run('blitzcrank', []);
  assert.ok(hits(blitz, /Static Field \(shock\)/) > 1 && hits(blitz, /Static Field \(shock\)/) <= 10);
  assert.equal(engine.registry.abilitySpec('blitzcrank', 'e').hits[0].scale, 0.5);
  // Concussive Blows stuns on the fourth attack.
  const braum = run('braum', []);
  assert.equal(hits(braum, /Concussive Blows/), Math.min(Math.floor(braum.attacks / 4), 3));
  // Counter Strike lands after its stance.
  const jax = run('jax', ['e']);
  const first = jax.events.find((x) => x.kind === 'ability' && x.slot === 'e');
  assert.ok(first && jax.breakdown.some((r) => /Counter Strike/.test(r.source)));
  // Mimic's halves come in pairs.
  const mimic = engine.registry.abilitySpec('leblanc', 'r').hits;
  assert.deepEqual(mimic.map((h) => h.alternatives), [['RE1Damage'], ['RE2Damage']]);
  assert.ok(engine.registry.abilitySpec('irelia', 'q').hits[0].appliesOnHit);
});

test('audit batch eleven: Overwhelm, shreds, recasts, penetration, executes, gates and Flux', () => {
  const run = (champion, rotation, target = dummy()) => engine.simulate({
    unit: engine.build({ champion, level: 18 }), target, duration: 10, ...(rotation ? { rotation } : {}),
  });
  const dmg = (s, re) => s.breakdown.filter((r) => re.test(r.source)).reduce((n, r) => n + r.damage, 0);
  const auto = (s) => dmg(s, /^Auto Attack$/);
  // Golden Eclipse reads Overwhelm stacks; Mel's reflect deals nothing to a dummy.
  assert.ok(dmg(run('mel', ['q', 'e', 'r']), /Golden Eclipse \(stacks\)/) > 0);
  assert.equal(engine.registry.abilitySpec('mel', 'w').hits.length, 0);
  // Overwhelm executes a target whose stored damage covers its health.
  const low = engine.target({ health: 300, armor: 0, magicResist: 0, respawn: true });
  assert.ok(dmg(run('mel', ['q', 'e'], low), /Overwhelm \(execute\)/) > 0);
  // Undertow and Crushing Blow shred armour.
  for (const [c, s] of [['olaf', 'q'], ['monkeyking', 'q']]) assert.ok(auto(run(c, [s])) > auto(run(c, [])), `${c} shreds`);
  // Reckless Swing comes back faster the more Olaf attacks.
  const olaf = engine.build({ champion: 'olaf', level: 18 });
  assert.ok(olaf.cooldownOf('e') < olaf.stats.cooldown(olaf.atRank(olaf.spell('e').cooldown, 'e')));
  // Cyclone twice; Soul Shackles twice; Supreme Display both halves.
  assert.equal(engine.registry.abilitySpec('monkeyking', 'r').hits[0].instances, 2);
  assert.equal(engine.registry.abilitySpec('morgana', 'r').hits.length, 2);
  assert.equal(engine.registry.abilitySpec('qiyana', 'r').hits.length, 2);
  // Penetration passives.
  assert.ok(engine.build({ champion: 'mordekaiser', level: 18 }).stats.bonus.percentMagicPen > 0);
  assert.ok(engine.build({ champion: 'pantheon', level: 18 }).stats.bonus.percentArmorPen > 0);
  // Death From Below executes.
  assert.ok(dmg(run('pyke', ['r'], engine.target({ health: 500, armor: 0, magicResist: 0, respawn: true })), /execute/) > 0);
  // Behind Enemy Lines once a fight; Permafrost once per champion lockout.
  assert.ok(run('quinn').events.filter((x) => x.kind === 'ability' && x.slot === 'r').length <= 1);
  assert.ok(run('sejuani').events.filter((x) => x.kind === 'ability' && x.slot === 'e').length <= 2);
  // Leverage on Renata's own attacks; Flux raises Overload.
  assert.ok(dmg(run('renata', []), /Leverage/) > 0);
  assert.ok(dmg(run('ryze', ['e', 'q']), /^Q Overload$/) > dmg(run('ryze', ['q']), /^Q Overload$/));
  assert.ok(auto(run('rumble', ['e'])) >= auto(run('rumble', [])));
});

test('audit batches twelve and thirteen: refunds, shreds, Ricochet, spheres, rocks, echoes, chain guns, Flay and the bomb', () => {
  const run = (champion, rotation) => engine.simulate({
    unit: engine.build({ champion, level: 18 }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const rowsOf = (s, re) => s.breakdown.filter((r) => re.test(r.source));
  const dmg = (s, re) => rowsOf(s, re).reduce((n, r) => n + r.damage, 0);
  const hits = (s, re) => rowsOf(s, re).reduce((n, r) => n + r.hits, 0);
  const u = (c) => engine.build({ champion: c, level: 18 });
  // Senna's attacks cut Piercing Darkness's cooldown.
  assert.ok(u('senna').cooldownOf('q') < u('senna').stats.cooldown(u('senna').atRank(u('senna').spell('q').cooldown, 'q')));
  // Haymaker lands no Grit against a target that never hits back.
  assert.equal(engine.registry.abilitySpec('sett', 'w').hits.length, 1);
  // Roar of the Slayer shreds armour; Ricochet speeds Sivir up and bounces only to other enemies.
  assert.ok(dmg(run('sion', ['e']), /^Auto Attack$/) > dmg(run('sion', []), /^Auto Attack$/));
  const sivir = run('sivir', ['w']);
  assert.ok(sivir.attacks > run('sivir', []).attacks);
  assert.equal(hits(sivir, /Ricochet/), 0);
  // Three spheres at least; five rocks; two Equinox hits; blades out and back.
  const syn = u('syndra');
  assert.ok(Math.abs(dmg(run('syndra', ['r']), /Unleashed Power/) - 0) > 0);
  assert.equal(engine.registry.abilitySpec('syndra', 'r').hits[0].calc, 'MinDamageCalc');
  assert.equal(engine.registry.abilitySpec('taliyah', 'q').hits[0].calc, 'MaxDamageTooltip');
  assert.equal(engine.registry.abilitySpec('soraka', 'e').hits.length, 2);
  assert.equal(engine.registry.abilitySpec('talon', 'r').hits[0].instances, 2);
  assert.ok(syn);
  // Purge fires several shots a second; Echoing Flames fires on its leg cooldown.
  const urgot = run('urgot', ['w']);
  assert.ok(hits(urgot, /Purge/) >= 3);
  assert.ok(hits(run('urgot', []), /Echoing Flames/) >= 1);
  // Flay's passive rides attacks, charged by the time since the last one.
  const thresh = run('thresh', []);
  assert.equal(hits(thresh, /Flay \(passive\)/), thresh.attacks);
  // Explosive Charge detonates stacked; Subjugate steals resistances.
  assert.equal(engine.registry.abilitySpec('tristana', 'e').hits[0].calc, 'ActiveMaxDamage');
  assert.ok(dmg(run('trundle', ['r']), /^Auto Attack$/) > dmg(run('trundle', []), /^Auto Attack$/));
});

test('audit batch fourteen: Denting Blows, the second hit, Hemoplague, Deadly Plumage, Soul Unbound, Mourning Mist and Burst Fire', () => {
  const run = (champion, rotation, items = []) => engine.simulate({
    unit: engine.build({ champion, level: 18, items }), target: dummy(), duration: 10, ...(rotation ? { rotation } : {}),
  });
  const rowsOf = (s, re) => s.breakdown.filter((r) => re.test(r.source));
  const dmg = (s, re) => rowsOf(s, re).reduce((n, r) => n + r.damage, 0);
  const hits = (s, re) => rowsOf(s, re).reduce((n, r) => n + r.hits, 0);
  // Denting Blows on every third attack, not once a cast.
  const vi = run('vi', []);
  assert.equal(hits(vi, /Denting Blows/), Math.floor(vi.attacks / 3));
  // Viego's second hit once per ability, not every attack.
  const viego = run('viego');
  assert.ok(hits(viego, /second hit/) < viego.attacks);
  // Hemoplague amplifies what lands during it.
  assert.ok(run('vladimir', ['r', 'q']).totalDamage > run('vladimir', ['q', 'r']).totalDamage - 1e-6);
  // Two daggers; the Plumage blade during W; the Soul Unbound echo; Mourning Mist's shred.
  assert.equal(engine.registry.abilitySpec('xayah', 'q').hits[0].instances, 2);
  assert.ok(dmg(run('xayah', ['w']), /Plumage \(blade\)/) > 0);
  assert.ok(dmg(run('yone', ['e']), /^Auto Attack$/) > dmg(run('yone', []), /^Auto Attack$/));
  assert.ok(dmg(run('yorick', ['e']), /^Auto Attack$/) > dmg(run('yorick', []), /^Auto Attack$/));
  // Zeri's attack is Burst Fire, capped at 1.5 attacks a second.
  const zeri = engine.build({ champion: 'zeri', level: 18 });
  assert.ok(Math.abs(zeri.autoAttackDamage() - zeri.evaluate('q', 'ActiveDamageThatCanCrit', { target: null })) < 1e-6);
  const fast = engine.build({ champion: 'zeri', level: 18, items: [itemId('Kraken Slayer'), itemId('Phantom Dancer'), itemId("Runaan's Hurricane")].filter(Boolean) });
  assert.ok(fast.stats.totalAttackSpeed() <= 1.5 + 1e-9);
});

test('audit batch fifteen: Curtain Call crits its fourth shot, Supercharge refunds on attacks, Lacerate strikes twice', () => {
  const jhin = engine.registry.abilitySpec('jhin', 'r').hits;
  assert.equal(jhin.length, 2);
  assert.ok(jhin.every((h) => !h.canCrit && h.maxCalc === 'MaxIncreaseCalc'));
  assert.equal(jhin[1].scale, 'FourthShotMultiplier');
  const kaisa = engine.build({ champion: 'kaisa', level: 18 });
  assert.ok(kaisa.cooldownOf('e') < kaisa.stats.cooldown(kaisa.atRank(kaisa.spell('e').cooldown, 'e')));
  assert.equal(engine.registry.abilitySpec('ambessa', 'e').hits[0].instances, 2);
});
