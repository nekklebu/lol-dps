import { Unit } from '../engine/unit.js';
import { Target } from '../engine/target.js';
import { Stats } from '../engine/stats.js';
import { ENGINE_ASSUMPTIONS } from '../engine/constants.js';

/**
 * What the enemy actually threatens you with, and what they are resistant to.
 *
 * This is the grounding for every recommendation: the damage split is computed
 * from the enemies' own ability damage types, which are auto-derived from
 * Riot's tooltip markup rather than assumed from a champion's class. A "mage"
 * who does half their damage physically shows up as such.
 */

/**
 * Damage composition of a single champion's kit, weighted by the actual damage
 * each ability produces at the given level rather than by ability count -- a
 * champion with one big magic nuke and three small physical pokes is mostly
 * magic damage, and counting abilities would say the opposite.
 */
export function championDamageProfile(dataset, registry, alias, opts = {}) {
  /*
   * `items` gives every enemy the same representative build. Without it each
   * enemy is a champion with no items at all, which at level 18 means roughly
   * 100 armour and 50 magic resistance -- a target any build fully penetrates,
   * so penetration reads as worthless and the recommendation is drawn against
   * an opponent nobody plays against.
   */
  const { level = 13, items = [] } = opts;
  const champ = dataset.champions[alias];
  if (!champ) throw new Error(`Unknown champion: ${alias}`);

  const unit = new Unit({ dataset, registry, champion: alias, level });
  // A neutral reference target so % max-health terms resolve sensibly.
  const ref = new Target({
    health: 2200, armor: 0, magicResist: 0,
    constants: dataset.constants, immortal: true,
  });

  const byType = { physical: 0, magic: 0, true: 0 };
  const abilities = [];

  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spell = unit.spell(slot);
    if (!spell) continue;
    const spec = registry.abilitySpec(alias, slot);
    const hits = spec?.hits?.length ? spec.hits : spell.damageCalcs.map(
      (c) => ({ calc: c.name, type: c.type }));

    for (const hit of hits) {
      // The same reading the simulation makes: another slot's spell, a data value, counts and scales by name.
      const src = hit.from ?? slot;
      const v = hit.dataValue
        ? unit.abilityDataValueDamage(src, hit.dataValue, { target: ref, percentOf: hit.percentOf })
        : unit.abilityDamage(src, hit.calc, { target: ref, percentOf: hit.percentOf, maxCalc: hit.maxCalc, lerpBy: hit.lerpBy });
      if (!v || !Number.isFinite(v) || v <= 0) continue;
      const amount = v * unit.hitInstances(slot, hit) * unit.hitScale(slot, hit);
      byType[hit.type] = (byType[hit.type] ?? 0) + amount;
      abilities.push({ slot, calc: hit.calc, type: hit.type, amount });
    }
  }

  // Auto-attacks count toward physical pressure.
  const aa = unit.autoAttackDamage() * unit.stats.totalAttackSpeed() * 3;
  byType.physical += aa;

  const total = byType.physical + byType.magic + byType.true || 1;
  return {
    alias,
    name: champ.name,
    level,
    physical: byType.physical / total,
    magic: byType.magic / total,
    true: byType.true / total,
    totalDamage: total,
    attackRange: champ.stats.attackRange,
    abilities,
  };
}

/** Defensive stats of an enemy at a level, optionally with items. */
export function championDefenses(dataset, alias, { level = 13, items = [] } = {}) {
  const champ = dataset.champions[alias];
  const stats = new Stats(champ, level, dataset.constants);
  for (const id of items) {
    const item = dataset.items[id];
    if (item) stats.addAll(item.stats);
  }
  return {
    alias,
    name: champ.name,
    health: stats.totalOf('maxHealth'),
    armor: stats.totalOf('armor'),
    magicResist: stats.totalOf('magicResist'),
    /*
     * Health above the champion's own base, which several items scale on --
     * Giant Slayer, Titanic Hydra, Eclipse. Without it those read zero against
     * any enemy, including a fully built tank.
     */
    bonusHealth: stats.bonusOf?.('health') ?? Math.max(0, stats.totalOf('maxHealth')
      - new Stats(champ, level, dataset.constants).totalOf('maxHealth')),
    /*
     * What this enemy carries that cuts through resistances. Your own armour
     * and magic resistance are worth less against a team holding Void Staff,
     * and that was not being accounted for at all -- effective health was
     * computed as though nobody penetrates.
     */
    flatArmorPen: (stats.totalOf('flatArmorPen') ?? 0)
      + (stats.totalOf('lethality') ?? 0) * ENGINE_ASSUMPTIONS.lethalityToFlatPen,
    percentArmorPen: stats.totalOf('percentArmorPen') ?? 0,
    flatMagicPen: stats.totalOf('flatMagicPen') ?? 0,
    percentMagicPen: stats.totalOf('percentMagicPen') ?? 0,
    itemised: items.length > 0,
  };
}

/**
 * Aggregate threat from one or more enemies.
 *
 * Returns both what they deal (so you know which resistance to buy) and what
 * they hold (so you know which penetration is worth buying).
 */
export function analyseThreat(dataset, registry, aliases, opts = {}) {
  /*
   * `items` gives every enemy the same representative build. Without it each
   * enemy is a champion with no items at all, which at level 18 means roughly
   * 100 armour and 50 magic resistance -- a target any build fully penetrates,
   * so penetration reads as worthless and the recommendation is drawn against
   * an opponent nobody plays against.
   */
  const { level = 13, items = [] } = opts;
  const profiles = aliases.map((a) => championDamageProfile(dataset, registry, a, { level }));
  const defenses = aliases.map((a) => championDefenses(dataset, a, { level, items }));

  const totalDamage = profiles.reduce((a, p) => a + p.totalDamage, 0) || 1;
  const share = (k) => profiles.reduce((a, p) => a + p[k] * p.totalDamage, 0) / totalDamage;

  const avg = (arr, k) => arr.reduce((a, x) => a + x[k], 0) / (arr.length || 1);

  return {
    level,
    enemies: profiles.map((p, i) => ({ ...p, ...defenses[i] })),
    /** Share of incoming damage by type -- drives armour vs MR decisions. */
    incoming: {
      physical: share('physical'),
      magic: share('magic'),
      true: share('true'),
    },
    /** What the enemy holds -- drives penetration decisions. */
    defenses: {
      avgHealth: avg(defenses, 'health'),
      avgBonusHealth: avg(defenses, 'bonusHealth'),
      avgFlatArmorPen: avg(defenses, 'flatArmorPen'),
      avgPercentArmorPen: avg(defenses, 'percentArmorPen'),
      avgFlatMagicPen: avg(defenses, 'flatMagicPen'),
      avgPercentMagicPen: avg(defenses, 'percentMagicPen'),
      /** Whether these enemies were given items at all; see championDefenses. */
      itemised: defenses.some((d) => d.itemised),
      avgArmor: avg(defenses, 'armor'),
      avgMagicResist: avg(defenses, 'magicResist'),
      maxHealth: Math.max(...defenses.map((d) => d.health)),
    },
  };
}

/**
 * Turn a threat analysis into the target a build should be optimised against:
 * a representative enemy carrying the team's average defenses.
 */
export function threatTarget(dataset, threat, opts = {}) {
  return new Target({
    name: opts.name ?? 'Enemy (team average)',
    health: threat.defenses.avgHealth,
    armor: threat.defenses.avgArmor,
    magicResist: threat.defenses.avgMagicResist,
    /*
     * Bonus health carried through so health-scaling items are worth what they
     * are worth against this team rather than zero.
     */
    bonusHealth: threat.defenses.avgBonusHealth ?? 0,
    constants: dataset.constants,
    // A kill chain unless the caller asks for the dummy or a single kill.
    immortal: opts.immortal === true,
    respawn: opts.respawn ?? opts.immortal !== true,
  });
}
