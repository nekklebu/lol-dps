/**
 * Which champions actually spend a fight auto-attacking.
 *
 * This is the one thing in the model that is not derivable, and pretending
 * otherwise produced the worst distortion in the simulator. Attack uptime was
 * inferred from "does any ability in this kit add damage to attacks", which is
 * true of Kog'Maw and equally true of Vel'Koz, so forty-four champions were
 * handed a marksman's 95% -- Nunu, whose kit is 88% magic, Lulu, Braum, Ivern,
 * Seraphine, Vel'Koz. At 95% uptime ten seconds of critical strikes beat any
 * ability rotation, so every one of them was recommended an attack damage build.
 *
 * Every derivable signal was tried and none separates the two groups:
 *
 *   - damage share, on a bare champion: Caitlyn reads 26% because her abilities
 *     carry large base numbers and her attacks are just attack damage
 *   - damage share, on a neutral yardstick build: Caitlyn 39%, Vel'Koz 46%
 *   - the on-hit ability's size relative to an attack: Orianna's passive is a
 *     larger share of her attack (36%) than Kai'Sa's is of hers (23%)
 *   - attack range: Nunu and Master Yi are both melee; Vel'Koz and Caitlyn are
 *     both long ranged
 *
 * The reason a mage does not stand and auto-attack is positioning and safety,
 * and that is in no data feed. So it is written down here, per champion, where
 * it can be argued with -- rather than inferred from a signal that does not
 * carry the information.
 *
 * Anything absent from this list is not penalised: it falls through to the
 * damage-share heuristic and its floors, exactly as before. The list only says
 * "this champion's fight is their attacks".
 */

/**
 * Champions whose sustained damage is their auto-attacks.
 *
 * Marksmen, on-hit carries and the fighters who weave attacks between every
 * cast. A champion belongs here if standing and attacking for the length of a
 * fight is what they are built to do, not merely something their kit rewards.
 */
export const SUSTAINED_ATTACKERS = new Set([
  /* marksmen: the attack is the entire plan */
  'caitlyn', 'vayne', 'sivir', 'draven', 'lucian', 'senna', 'jinx', 'samira',
  'kindred', 'ashe', 'varus', 'akshan', 'twitch', 'tristana', 'kaisa', 'zeri',
  'aphelios', 'jhin', 'missfortune', 'kalista', 'xayah', 'smolder', 'corki',
  'nilah', 'yunara', 'ezreal', 'graves', 'quinn',

  /* on-hit carries: the ability exists to make the attack hurt */
  'kogmaw', 'teemo', 'masteryi', 'kayle', 'belveth', 'warwick', 'nocturne',
  'shyvana', 'gwen', 'varus',

  /* fighters who attack between every cast */
  'jax', 'udyr', 'irelia', 'viego', 'kled', 'riven', 'tryndamere', 'yone',
  'yasuo', 'camille', 'fiora', 'trundle', 'nasus', 'garen', 'darius',
  'xinzhao', 'olaf', 'wukong', 'monkeyking', 'skarner', 'volibear',
  'briar', 'sett', 'gnar', 'rengar', 'leesin', 'vi', 'urgot', 'yorick',
  'illaoi', 'reksai', 'hecarim', 'renekton', 'ambessa', 'jarvaniv', 'aatrox', 'pantheon',
]);

/**
 * True when this champion's fight is their attacks.
 *
 * Deliberately a lookup and not a derivation. See the note above for the four
 * signals that were tried and what each one got wrong.
 */
export const isSustainedAttacker = (alias) => SUSTAINED_ATTACKERS.has(alias);
