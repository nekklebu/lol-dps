import { CAST_TIMES } from '../content/cast-times.js';

/**
 * The cast time of one cast, or null when the table has no entry and the
 * spell's own `spellCastTime` applies.
 *
 * `inState(name)` answers whether the champion is in a state at this moment.
 */
export function tableCastTime(unit, slot, inState) {
  const entry = CAST_TIMES[unit.champion.alias]?.[slot];
  if (!entry) return null;
  const set = entry.inState && inState(entry.inState.state) ? entry.inState : entry;
  const spell = unit.spell(slot);
  const read = (k) => (typeof k === 'number' ? k : unit.atRank(spell?.dataValues?.[k], slot));
  const base = read(set.base);
  const min = set.min === undefined ? base : (read(set.min) || base);
  const bonus = unit.stats.bonusOf('attackSpeed');
  if (set.cap !== undefined) {
    const cap = read(set.cap) / 100;
    const share = cap > 0 ? Math.min(1, Math.max(0, bonus / cap)) : 0;
    return base - (base - min) * share;
  }
  if (set.perBonusAs !== undefined) return Math.max(min, base - read(set.perBonusAs) * bonus);
  if (set.cutPerBonusAs !== undefined) return base * (1 - Math.min(read(set.cutMax) || 1, read(set.cutPerBonusAs) * bonus));
  return base;
}
