/**
 * Whether an ability immobilizes, read from Riot's own `<status>` markup.
 *
 * Imperial Mandate reacts to immobilizing an enemy and hastes immobilizing
 * abilities, so the engine needs to know which those are. Riot tags every
 * crowd control effect in a tooltip; the immobilizing ones are stuns, roots,
 * knock-ups and knock-backs, pulls and drags, charms, fears and flees,
 * suppressions, taunts, sleep and polymorph. Slows, silences, blinds, disarms
 * and grounding do not immobilize.
 */
const IMMOBILIZE = /\b(stun|root|knock|pull|drag|charm|fear|flee|suppress|taunt|asleep|sleep|airborne|polymorph|immobiliz)/i;

export function immobilizes(spell) {
  const text = String(spell?.description ?? '');
  for (const m of text.matchAll(/<status>([^<]+)<\/status>/g)) {
    if (IMMOBILIZE.test(m[1])) return true;
  }
  return false;
}
