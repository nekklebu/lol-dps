/**
 * Conditions that are inactive in the current setup, and the effects they
 * silence.
 *
 * A threshold effect cannot fire against a full-health immortal dummy, and
 * anything scaling on bonus health scales to zero against a target that has
 * none. Both are the defaults, so without this a build carrying Shadowflame or
 * Lord Dominik's Regards simply looks weaker than it is, with no indication
 * that a condition rather than the item is responsible.
 */

/** Effects gated on the target being below a health threshold. */
const THRESHOLD = /Shadowflame|Collector|Sundered Sky|Coup de Grace|Dark Harvest/i;

/** Effects scaling on the target's bonus health. */
const BONUS_HEALTH = /Dominik|Titanic|Eclipse/i;

/** Effects gated on the holder's own health. */
const SELF_HEALTH = /Immortal Path|Last Stand|Overlord/i;

export function inactiveConditions(unit, target, config = {}) {
  const notes = [];
  const held = [
    ...unit.items.map((i) => i.name),
    ...unit.runes.map((r) => r.name),
  ];

  const hpPct = target.maxHealth > 0 ? target.currentHealth / target.maxHealth : 1;
  if (target.immortal && hpPct >= 0.99) {
    const gated = held.filter((n) => THRESHOLD.test(n));
    if (gated.length) {
      notes.push(
        `${gated.join(', ')} require the target below a health threshold, but the `
        + 'dummy holds at full health -- pass --kill for a depleting target');
    }
  }

  if (target.bonusHealth() === 0) {
    const gated = held.filter((n) => BONUS_HEALTH.test(n));
    if (gated.length) {
      notes.push(
        `${gated.join(', ')} scale on the target's bonus health, which is zero `
        + 'here -- pass --bonus-hp to model an itemised enemy');
    }
  }

  if ((config.selfHealthPct ?? 1) >= 0.99) {
    const gated = held.filter((n) => SELF_HEALTH.test(n) && !/Immortal Path/i.test(n));
    if (gated.length) {
      notes.push(`${gated.join(', ')} require you to be below a health threshold`);
    }
  }

  return notes;
}

/**
 * Effects that cannot be simultaneously active, which a ceiling measurement
 * will nonetheless count together.
 *
 * `potential damage` is an upper bound and deliberately assumes every condition
 * is met, but some conditions are mutually exclusive: Coup de Grace needs the
 * target below 40% health while Cut Down needs it above 60%. Counting both
 * overstates a build that carries them, so the pairing is reported.
 */
const EXCLUSIVE_PAIRS = [
  [/Coup de Grace/i, /Cut Down/i,
    'Coup de Grace needs the target below 40% health, Cut Down above 60%'],
  [/Immortal Path/i, /Last Stand/i,
    'Immortal Path needs you above half health, Last Stand below 60%'],
];

export function exclusiveConflicts(unit) {
  const held = [
    ...unit.items.map((i) => i.name),
    ...unit.runes.map((r) => r.name),
  ];
  const out = [];
  for (const [a, b, why] of EXCLUSIVE_PAIRS) {
    if (held.some((n) => a.test(n)) && held.some((n) => b.test(n))) out.push(why);
  }
  return out;
}
