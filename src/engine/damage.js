import { ENGINE_ASSUMPTIONS as A } from './constants.js';

/**
 * The damage pipeline.
 *
 * Ordering matters enormously and is the difference between a calculator that
 * agrees with the game and one that quietly drifts. The sequence implemented
 * here is:
 *
 *   1. raw damage (ability formula, or AD for an auto-attack)
 *   2. critical strike multiplier
 *   3. pre-mitigation amplifiers  (multiplicative with each other)
 *   4. resistance, after penetration                    <- see resolveResist
 *   5. post-mitigation multipliers (damage reduction)
 *   6. post-mitigation flat reduction (e.g. Bone Plating)
 *
 * Resistance modification has its own strict order, and reduction is NOT the
 * same thing as penetration:
 *
 *   flat reduction -> percent reduction -> percent penetration -> flat penetration
 *
 * Reduction lowers the target's actual resistance and may drive it negative
 * (negative resistance amplifies damage). Penetration only affects this
 * attacker's calculation and can never push the value below zero.
 */

/**
 * Resolve the resistance an attack actually sees.
 * @param {number} resist   target's current armour or MR
 * @param {object} mods     { flatReduction, percentReduction, percentPen, flatPen }
 */
export function resolveResist(resist, mods = {}) {
  const {
    flatReduction = 0,
    percentReduction = 0,
    percentPen = 0,
    flatPen = 0,
  } = mods;

  // 1 & 2: reduction. May legitimately produce a negative resistance.
  let r = resist - flatReduction;
  r *= 1 - percentReduction;

  // 3 & 4: penetration. Never applies to an already-negative resistance, and
  // never takes a positive resistance below zero.
  if (r > 0) {
    r *= 1 - percentPen;
    r = Math.max(0, r - flatPen);
  }
  return r;
}

/** Damage multiplier implied by a resistance value. */
export const mitigationMultiplier = (resist) => A.resistMultiplier(resist);

/**
 * Compute one instance of damage end to end.
 *
 * @param {object} p
 * @param {number} p.amount       pre-mitigation damage
 * @param {'physical'|'magic'|'true'} p.type
 * @param {import('./stats.js').Stats} p.attacker
 * @param {object} p.target       target with resists and resistance debuffs
 * @param {boolean} [p.crit]
 * @param {number}  [p.critMultiplier]  overrides the attacker's own
 * @param {number[]} [p.amps]           pre-mitigation multipliers, e.g. [0.08]
 * @param {number[]} [p.postMitigation] post-mitigation multipliers, e.g. [-0.1]
 * @param {number}  [p.flatPostReduction]
 * @param {boolean} [p.ignoresResist]   true damage-style bypass
 */
export function computeDamage(p) {
  const {
    amount, type, attacker, target,
    crit = false, amps = [], postMitigation = [],
    flatPostReduction = 0, ignoresResist = false,
  } = p;

  const raw = amount;

  // 2. critical strike
  // 200%, matching the champion records; see Stats.critMultiplier.
  const critMult = p.critMultiplier ?? attacker?.critMultiplier?.() ?? 2;
  const afterCrit = crit ? raw * critMult : raw;

  // 3. pre-mitigation amplification, multiplicative
  let ampMult = 1;
  for (const a of amps) ampMult *= 1 + a;
  const afterAmps = afterCrit * ampMult;

  // 4. resistance
  let effectiveResist = 0;
  let mitigation = 1;
  if (type !== 'true' && !ignoresResist) {
    const isPhysical = type === 'physical';
    const baseResist = isPhysical ? target.armor() : target.magicResist();
    const mods = isPhysical
      ? {
          flatReduction: target.armorFlatReduction ?? 0,
          percentReduction: 1 - (1 - (target.armorPercentReduction ?? 0)) * (1 - (target.armorShred ?? 0)),
          percentPen: attacker?.bonus?.percentArmorPen ?? 0,
          flatPen:
            (attacker?.bonus?.flatArmorPen ?? 0) +
            (attacker?.bonus?.lethality ?? 0) * A.lethalityToFlatPen,
        }
      : {
          flatReduction: target.mrFlatReduction ?? 0,
          percentReduction: 1 - (1 - (target.mrPercentReduction ?? 0)) * (1 - (target.mrShred ?? 0)),
          percentPen: attacker?.bonus?.percentMagicPen ?? 0,
          flatPen: attacker?.bonus?.flatMagicPen ?? 0,
        };
    effectiveResist = resolveResist(baseResist, mods);
    mitigation = mitigationMultiplier(effectiveResist);
  }
  const afterResist = afterAmps * mitigation;

  // 5 & 6. post-mitigation
  let postMult = 1;
  for (const m of postMitigation) postMult *= 1 + m;
  const final = Math.max(0, afterResist * postMult - flatPostReduction);

  return {
    raw, afterCrit, afterAmps, afterResist, final,
    type, crit,
    effectiveResist,
    mitigation,
    ampMult,
    postMult,
  };
}

/**
 * Expected value of a damage instance given crit chance, rather than rolling.
 * Deterministic expected DPS is what build comparison actually wants; the sim
 * can still roll individual crits when variance is the question.
 */
export function expectedDamage(p) {
  const chance = Math.min(1, Math.max(0, p.critChance ?? 0));
  if (chance <= 0) return computeDamage({ ...p, crit: false });
  if (chance >= 1) return computeDamage({ ...p, crit: true });
  const nonCrit = computeDamage({ ...p, crit: false });
  const withCrit = computeDamage({ ...p, crit: true });
  const blend = (a, b) => a * (1 - chance) + b * chance;
  return {
    ...nonCrit,
    crit: false,
    expected: true,
    critChance: chance,
    raw: blend(nonCrit.raw, withCrit.raw),
    afterCrit: blend(nonCrit.afterCrit, withCrit.afterCrit),
    afterAmps: blend(nonCrit.afterAmps, withCrit.afterAmps),
    afterResist: blend(nonCrit.afterResist, withCrit.afterResist),
    final: blend(nonCrit.final, withCrit.final),
    nonCritFinal: nonCrit.final,
    critFinal: withCrit.final,
  };
}
