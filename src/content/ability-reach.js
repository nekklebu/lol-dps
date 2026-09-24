/**
 * Whether an ability deals its damage from a distance.
 *
 * Horizon Focus's Hypershot needs to know whether a champion's ability damage
 * lands at 600 units or more. It used to read the longest cast range in the
 * kit, which is not the same thing: Alistar's Headbutt has a 650 cast range
 * and lands its damage in melee, having rammed its way there, so an ability
 * power Alistar was credited with ten percent more damage on every ability and
 * every item proc, and Horizon Focus topped his builds.
 *
 * The rule, from Riot's data:
 *   - a cast range of at least the threshold (Riot's 25,000 is a placeholder
 *     shared by self-casts and global spells, so it counts only for an
 *     ability that fires a projectile);
 *   - and no dash in the description. A dash, leap, blink or charge delivers
 *     the damage where the champion arrives.
 *
 * Text is an imperfect signal in both directions, so the exceptions are
 * listed by hand below. Each one was read against the ability's description.
 */
const DASH = /\b(dash(es|ing)?|leaps?|lunges?|blinks?|teleports?|rams|vaults?|hops|jumps (to|at|toward)|flies (to|toward)|charges (forward|toward|at|through|into|in a direction)|launches (himself|herself|itself)|rushes)\b/i;

/** Riot's cast range for self-cast and unbounded spells alike. */
const PLACEHOLDER_RANGE = 25000;

const OVERRIDES = {
  /*
   * Ranged damage the rule misses: a dash word that describes something else
   * (a recast, a projectile's flight, a pet), or a real ranged spell whose
   * range is the placeholder with no missile speed recorded.
   */
  ranged: [
    'anivia.q', 'leesin.q', 'akali.e', 'ivern.q', 'kalista.q', 'lissandra.e', 'yasuo.q',
    'vex.r', 'xayah.r', 'ezreal.e', 'ornn.r', 'taliyah.e', 'jayce.q', 'naafiri.q', 'leona.e',
    'aurora.e', 'lulu.e', 'yorick.e',
    'gangplank.r', 'lucian.w', 'zeri.q', 'bard.q', 'mel.r', 'seraphine.r', 'janna.q',
    'illaoi.q', 'samira.q', 'zac.q', 'sejuani.r', 'sion.e', 'irelia.e',
  ],
  /* Melee damage behind a long cast range: a charge, a spin or a self-centred blast. */
  melee: [
    'xinzhao.e', 'sion.q', 'sion.r', 'monkeyking.q', 'monkeyking.r', 'tryndamere.e',
    'nocturne.r', 'garen.e', 'riven.w', 'rengar.q', 'vi.w', 'udyr.q', 'shyvana.r', 'gnar.r',
    'rell.q', 'rell.e', 'yone.r', 'ambessa.q', 'leona.w', 'evelynn.r',
  ],
};
const RANGED = new Set(OVERRIDES.ranged);
const MELEE = new Set(OVERRIDES.melee);

/** Whether `alias`'s ability in `slot` can land its damage `minRange` units away. */
export function damagesAtRange(alias, spell, minRange) {
  if (!spell) return false;
  const key = `${alias}.${spell.slot}`;
  if (RANGED.has(key)) return true;
  if (MELEE.has(key)) return false;
  const ranges = (spell.castRange ?? []).slice(1, 6).filter((r) => r > 0);
  const reach = ranges.length ? Math.max(...ranges) : 0;
  if (reach < minRange) return false;
  if (reach >= PLACEHOLDER_RANGE && !(spell.missileSpeed > 0)) return false;
  return !DASH.test(String(spell.description ?? '').replace(/<[^>]+>/g, ''));
}
