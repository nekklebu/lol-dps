import { statName, formulaName } from './stat-enum.js';
import { f32 } from './util.js';

/**
 * Evaluator for Riot's `mSpellCalculations` formula ASTs -- the same trees the
 * game engine walks to produce ability damage.
 *
 * Every node type present anywhere in the current patch is handled (enumerated by
 * tools/probe-nodes.js). Anything unrecognised raises `UnsupportedNode` rather
 * than returning a plausible-looking number: a silently wrong damage figure is
 * the one failure mode this project cannot tolerate.
 */

export class UnsupportedNode extends Error {
  constructor(type, detail) {
    super(`Unsupported calculation node "${type}"${detail ? ` (${detail})` : ''}`);
    this.name = 'UnsupportedNode';
    this.nodeType = type;
  }
}

/**
 * @typedef {object} CalcContext
 * @property {number} rank     1-based spell rank (rank 1 => 1)
 * @property {number} level    champion level, 1..18
 * @property {(stat:string, formula:string)=>number} stat  stat lookup
 * @property {Record<string, number[]>} dataValues
 * @property {number[][]} effectAmounts    mEffectAmount[i][rank]
 * @property {Record<string, object>} calcs  sibling named calculations
 * @property {(buffName:string)=>number} [buffStacks]
 * @property {(buffName:string)=>number} [buffElapsed]  0..1 fraction elapsed
 * @property {number} [abilityResource]   max mana/energy, for resource scalers
 * @property {(msg:string)=>void} [onGap] called when a value had to be assumed
 */

/**
 * Read a per-rank value out of one of Riot's rank arrays.
 *
 * `rank` is 1-based (rank 1 = first point in the ability).
 *
 * Riot does NOT use one convention. Validated against 719 ground-truth
 * cooldown/cost pairs across all 173 champions (tools/calibrate-indexing.js):
 *
 *   7+ entry arrays -> 1-indexed, slot 0 is padding   (484/495 agree)
 *   6  entry arrays -> 0-indexed                      (218/224 agree)
 *
 * Getting this backwards silently shifts every ability one rank, which is the
 * single easiest way to produce a calculator that looks right and isn't.
 */
export const rankIndex = (len, rank) => (len >= 7 ? rank : rank - 1);

const atRank = (values, rank) => {
  if (!Array.isArray(values)) return f32(values ?? 0);
  const i = rankIndex(values.length, rank);
  return f32(values[Math.max(0, Math.min(i, values.length - 1))] ?? 0);
};

/**
 * A data value by the name a formula gives it.
 *
 * Riot's formulas do not always spell a name the way the spell's record does:
 * Nasus's Fury of the Sands reads `AoeDamagePercent` from a record that holds
 * `AOEDamagePercent`, Camille's Precision Protocol `tADRatio` from `TADRatio`.
 * The game resolves them regardless, and an exact lookup read each as zero --
 * Nasus's ultimate and Camille's empowered Q dealt nothing from them, and Ahri,
 * Morgana and Maokai lost an ability power ratio. A name matched only by case
 * is taken; a name the record does not hold at all is reported as a gap
 * rather than passed off as zero.
 */
const foldedNames = new WeakMap();
function dataValue(ctx, name) {
  const values = ctx.dataValues ?? {};
  if (name == null) return undefined;
  if (name in values) return values[name];
  let folded = foldedNames.get(values);
  if (!folded) {
    folded = new Map(Object.keys(values).map((k) => [k.toLowerCase(), k]));
    foldedNames.set(values, folded);
  }
  const key = folded.get(String(name).toLowerCase());
  if (key !== undefined) return values[key];
  ctx.onGap?.(`data value "${name}" is not in the spell's record; read as 0`);
  return undefined;
}

function subpartValue(node, ctx) {
  return evalPart(node, ctx);
}

function evalPart(node, ctx) {
  if (node == null) return 0;
  if (typeof node === 'number') return f32(node);
  const type = node.__type;

  switch (type) {
    case 'NumberCalculationPart':
      return f32(node.mNumber ?? 0);

    case 'NamedDataValueCalculationPart':
      return atRank(dataValue(ctx, node.mDataValue), ctx.rank);

    case 'EffectValueCalculationPart': {
      /*
       * `mEffectIndex` is 1-based: index 1 is Effect1Amount, the first row.
       * Read as 0-based it took the next row -- Cho'Gath's Feral Scream dealt
       * its silence duration (1.6-2) instead of its 80-280 damage, and
       * Kha'Zix, Kai'Sa, Vel'Koz, Jarvan and Fizz read the wrong numbers too.
       */
      const row = ctx.effectAmounts?.[Math.max(0, (node.mEffectIndex ?? 1) - 1)];
      return atRank(row, ctx.rank);
    }

    /*
     * A data value belonging to a different spell object, referenced by path.
     * Elise's ultimate reads `PBonusIncrease` from her spider E this way, and
     * with no handler the whole calculation failed rather than losing one term.
     */
    case '{9e9e2e5c}': {
      const source = String(node.SourceObject ?? '').split('/').pop();
      const key = node['{137cf12a}'];
      const value = ctx.foreignDataValue?.(source, key);
      if (value === undefined || value === null) {
        throw new UnsupportedNode('{9e9e2e5c}', `no data value "${key}" on ${source}`);
      }
      return atRank(value, ctx.rank);
    }

    case 'StatByCoefficientCalculationPart':
      return statValue(node, ctx) * f32(node.mCoefficient ?? 0);

    case 'StatByNamedDataValueCalculationPart':
      return statValue(node, ctx) * atRank(dataValue(ctx, node.mDataValue), ctx.rank);

    case 'StatBySubPartCalculationPart':
      return statValue(node, ctx) * subpartValue(node.mSubpart, ctx);

    case 'SumOfSubPartsCalculationPart':
      return (node.mSubparts ?? []).reduce((a, p) => a + evalPart(p, ctx), 0);

    case 'ProductOfSubPartsCalculationPart':
      return evalPart(node.mPart1, ctx) * evalPart(node.mPart2, ctx);

    case 'ExponentSubPartsCalculationPart':
      return Math.pow(evalPart(node.mPart1, ctx), evalPart(node.mPart2, ctx));

    case 'ClampSubPartsCalculationPart': {
      const raw = (node.mSubparts ?? []).reduce((a, p) => a + evalPart(p, ctx), 0);
      const floor = node.mFloor ?? -Infinity;
      const ceil = node.mCeiling ?? Infinity;
      return Math.min(Math.max(raw, f32(floor)), f32(ceil));
    }

    case 'ByCharLevelInterpolationCalculationPart': {
      const s = f32(node.mStartValue ?? 0), e = f32(node.mEndValue ?? 0);
      return s + (e - s) * ((ctx.level - 1) / 17);
    }

    case 'ByCharLevelFormulaCalculationPart':
      // Precomputed per-level table; index 0 is unused (levels are 1-based).
      return f32(node.values?.[ctx.level] ?? node.values?.[node.values.length - 1] ?? 0);

    case 'ByCharLevelBreakpointsCalculationPart': {
      /*
       * Two distinct breakpoint forms share this node type:
       *
       *   mBonusPerLevelAtAndAfter  - from this level on, the per-level
       *                               increment becomes this value (Annie R)
       *   mAdditionalBonusAtThisLevel - a one-off bump applied at exactly this
       *                               level (Annie's passive stun: 1.25s, then
       *                               +0.25 at level 6 and again at 11)
       *
       * Handling only the first silently produced NaN for the second.
       */
      let total = f32(node.mLevel1Value ?? 0);
      const bps = [...(node.mBreakpoints ?? [])].sort((a, b) => a.mLevel - b.mLevel);
      /*
       * The per-level increment before the first breakpoint is
       * `mInitialBonusPerLevel` -- every one of the 81 nodes in the game that
       * carries one names it so, and none uses `mBonusPerLevel`. Reading only the
       * latter dropped all growth below the first breakpoint: Jhin's Whisper
       * read 36% at level 18 against the 44% his tooltip states, and Cassiopeia's
       * E, Sona's and Akali's passives and Rengar's empowered abilities were all
       * short by the same shape.
       */
      let perLevel = f32(node.mInitialBonusPerLevel ?? node.mBonusPerLevel ?? 0);
      for (let lvl = 2; lvl <= ctx.level; lvl++) {
        for (const bp of bps) {
          if (bp.mBonusPerLevelAtAndAfter !== undefined && lvl >= bp.mLevel) {
            perLevel = f32(bp.mBonusPerLevelAtAndAfter);
          }
          if (bp.mAdditionalBonusAtThisLevel !== undefined && lvl === bp.mLevel) {
            total += f32(bp.mAdditionalBonusAtThisLevel);
          }
        }
        total += perLevel;
      }
      return total;
    }

    case 'BuffCounterByCoefficientCalculationPart':
      return stacksOf(node, ctx) * f32(node.mCoefficient ?? 0);

    case 'BuffCounterByNamedDataValueCalculationPart':
      return stacksOf(node, ctx) * atRank(dataValue(ctx, node.mDataValue), ctx.rank);

    case 'PercentageOfBuffNameElapsed': {
      const frac = ctx.buffElapsed?.(node.buffName) ?? 0;
      return frac * f32(node.Coefficient ?? 1);
    }

    case 'AbilityResourceByCoefficientCalculationPart': {
      const res = ctx.abilityResource ?? 0;
      return res * f32(node.mCoefficient ?? 0);
    }

    case 'CooldownMultiplierCalculationPart':
      // Scales by the ability's own cooldown; callers supply it via ctx.cooldown.
      return ctx.cooldown ?? 1;

    case 'GameCalculation':
    case 'GameCalculationModified':
    case 'GameCalculationConditional':
      return evalCalculation(node, ctx);

    /*
     * The next four node types are hash-named in Community Dragon because their
     * type strings are absent from the public hash table. Each was identified
     * from its field structure and the data values it references (see
     * tools/probe-nodes.js). Together they cover ~34 calculations that would
     * otherwise be unevaluable, including Caitlyn's Headshot, Irelia's passive
     * on-hit and Bel'Veth's stacking attack speed.
     */

    /*
     * A GameCalculation that additionally scales by a ranged multiplier.
     * Used by items whose proc is weaker on ranged champions -- Kraken Slayer
     * carries `mRangedMultiplier` pointing at its own RangedDamageMultiplier.
     */
    case '{e9a3c91d}': {
      let total = (node.mFormulaParts ?? []).reduce((a, part) => a + evalPart(part, ctx), 0);
      if (node.mRangedMultiplier !== undefined && ctx.isRanged) {
        total *= evalPart(node.mRangedMultiplier, ctx);
      }
      return total;
    }

    /** Scales with how many epic (legendary-tier) items the build carries. */
    case 'ByItemEpicnessCountCalculationPart': {
      const count = ctx.epicItemCount ?? 0;
      return count * f32(node.mCoefficient ?? 1);
    }

    // Reference to another named calculation on the same spell.
    case '{f3cbe7b2}':
      return evalCalculation(ctx.calcs?.[node.mSpellCalculationKey], ctx);

    // base + perLevel * (level - 1), both named data values.
    case '{b22609db}': {
      const base = atRank(dataValue(ctx, node['{91d404a5}']), ctx.rank);
      const per = atRank(dataValue(ctx, node['{b2cd0eb0}']), ctx.rank);
      return base + per * (ctx.level - 1);
    }

    // Interpolation between an explicit level-1 and level-18 named value.
    case '{ee18a47b}': {
      const at1 = atRank(dataValue(ctx, node['{0589a59c}']), ctx.rank);
      const at18 = atRank(dataValue(ctx, node['{0b65bc23}']), ctx.rank);
      return at1 + (at18 - at1) * ((ctx.level - 1) / 17);
    }

    // Per-level growth whose rate changes at breakpoint levels, named values.
    // Same dual-form breakpoints as ByCharLevelBreakpointsCalculationPart.
    case '{4ce08984}': {
      let total = atRank(dataValue(ctx, node['{91d404a5}']), ctx.rank);
      let perLevel = atRank(dataValue(ctx, node['{bbd778a2}']), ctx.rank);
      const bps = [...(node['{9823b29a}'] ?? [])].sort((a, b) => a.level - b.level);
      for (let lvl = 2; lvl <= ctx.level; lvl++) {
        for (const bp of bps) {
          if (bp['{b0d8b2ac}'] !== undefined && lvl >= bp.level) {
            perLevel = atRank(dataValue(ctx, bp['{b0d8b2ac}']), ctx.rank);
          }
          if (bp['{ae9b464d}'] !== undefined && lvl === bp.level) {
            total += atRank(dataValue(ctx, bp['{ae9b464d}']), ctx.rank);
          }
        }
        total += perLevel;
      }
      return total;
    }

    default:
      throw new UnsupportedNode(type ?? '(no __type)', JSON.stringify(node).slice(0, 120));
  }
}

function stacksOf(node, ctx) {
  const n = ctx.buffStacks?.(node.mBuffName);
  if (n === undefined) {
    ctx.onGap?.(`buff stack count for ${node.mBuffName} not supplied; assumed 0`);
    return 0;
  }
  return n;
}

/**
 * Whose stat a node reads.
 *
 * Riot flags this explicitly. Without it the engine guessed, treating every
 * health stat as the target's whenever a target was present -- which is right
 * for Blade of The Ruined King and wrong for the 155 abilities that scale on
 * the caster's own health, Vladimir's and Galio's among them. The flag says
 * `self` for those and `target` for five item calculations.
 */
export const readsTarget = (node) => node?.['{a8cb9c14}'] === true;

function statValue(node, ctx) {
  const name = statName(node.mStat);
  if (!name) throw new UnsupportedNode(`mStat:${node.mStat}`, 'unmapped stat id');
  return ctx.stat(name, formulaName(node.mStatFormula), readsTarget(node));
}

/** Evaluate a top-level named calculation (or a nested one referenced by name). */
export function evalCalculation(calc, ctx) {
  if (!calc) return 0;
  switch (calc.__type) {
    case 'GameCalculation': {
      let total = (calc.mFormulaParts ?? []).reduce((a, p) => a + evalPart(p, ctx), 0);
      if (calc.mMultiplier !== undefined) total *= evalPart(calc.mMultiplier, ctx);
      if (calc.mPercentMultiplier !== undefined) total *= f32(calc.mPercentMultiplier);
      return total;
    }
    case 'GameCalculationModified': {
      const base = ctx.calcs?.[calc.mModifiedGameCalculation];
      if (!base) {
        ctx.onGap?.(`missing referenced calculation "${calc.mModifiedGameCalculation}"`);
        return 0;
      }
      return evalCalculation(base, ctx) * evalPart(calc.mMultiplier, ctx);
    }
    case 'GameCalculationConditional': {
      // Requirement is a runtime buff check; the sim decides which branch is live.
      const req = calc.mConditionalCalculationRequirements;
      // Items branch on whether the holder is ranged; that is knowable here.
      const met = req?.__type === 'IsRangedCastRequirement'
        ? !!ctx.isRanged
        : ctx.conditionMet?.(req);
      const chosenName = met
        ? calc.mConditionalGameCalculation
        : calc.mDefaultGameCalculation ?? calc.mConditionalGameCalculation;
      if (met === undefined) {
        ctx.onGap?.(`conditional calculation "${chosenName}" evaluated without a condition resolver`);
      }
      const target = ctx.calcs?.[chosenName];
      return target ? evalCalculation(target, ctx) : 0;
    }
    default:
      return evalPart(calc, ctx);
  }
}

/** Convenience: evaluate a named calculation from a spell's calculation table. */
export function evalNamed(calcs, name, ctx) {
  const calc = calcs?.[name];
  if (!calc) return null;
  return evalCalculation(calc, { ...ctx, calcs });
}
