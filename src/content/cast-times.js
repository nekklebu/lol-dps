/**
 * Cast times that Riot ships as data values instead of `spellCastTime`.
 *
 * The simulator blocks attacks for an ability's cast time, read from
 * `spellCastTime`. For these spells that field is empty, zero or the generic
 * 0.25, and the real cast time lives in the spell's data values, usually
 * shrinking with bonus attack speed. Left alone they cast for free: Yunara
 * attacked straight through every Arc of Judgment and Zeri through every
 * Ultrashock Laser.
 *
 * Each entry names data values on the spell, or gives a number where the
 * spell ships no base (Jinx's W publishes only its floor). Ranges were checked
 * against the wiki's "X - Y (based on bonus attack speed)" line.
 *
 *   { base, min, cap }        linear from base to min as bonus attack speed
 *                             rises to `cap` percent.
 *   { base, min, perBonusAs } base less `perBonusAs` seconds per +100% bonus
 *                             attack speed, floored at min. This is Riot's
 *                             `ASpeedCastTimeScalarPerHundrethSecond`: 0.08
 *                             hundredths per 1% and 0.01s per 12.5% agree.
 *   { base, cutPerBonusAs, cutMax }
 *                             base cut by a share per +100% bonus attack
 *                             speed, up to `cutMax` of it (Yone's Q).
 *   { base }                  fixed; also a channel's duration. Used where the wiki gives a range but no
 *                             rule for it (Yone's W, K'Sante's Q), so the cast
 *                             is charged in full rather than not at all.
 *   inState                   a set that replaces the entry while the
 *                             champion is in `inState.state`.
 *
 * Read by `engine/cast-time.js`.
 */
export const CAST_TIMES = {
  yunara: {
    // 0.45 - 0.225, and 0.6 - 0.45 as Arc of Ruin.
    w: {
      base: 'Cast_Time_Base', min: 'Cast_Time_Min', cap: 'Cast_Time_Attack_Speed_Cap',
      inState: {
        state: 'transcendent',
        base: 'Cast_Time_Base_Empowered', min: 'Cast_Time_Min_Empowered',
        cap: 'Cast_Time_Attack_Speed_Cap_Empowered',
      },
    },
  },
  // 0.25 - 0.175.
  olaf: { e: { base: 'Cast_Time_Base', min: 'Cast_Time_Min', cap: 'Cast_Time_Attack_Speed_Cap' } },
  // 0.55 - 0.3. `BeamCastTime` (0.85) is the beam's own duration, not the cast.
  zeri: { w: { base: 'BaseCastTime', min: 'MinCastTime', perBonusAs: 'ASpeedCastTimeScalarPerHundrethSecond' } },
  // 0.6 - 0.4; spellCastTime reads 0.25.
  jinx: { w: { base: 0.6, min: 'JinxLowEndWCastTime', perBonusAs: 'JinxWASpeedCastTimeScalarPerHundrethSecond' } },
  // 0.25 - 0.1.
  xayah: { q: { base: 'StartingCastTime', min: 'MinCastTime', perBonusAs: 'ASpeedCastTimeScalarPerHundrethSecond' } },
  yone: {
    /*
     * 0.35 - 0.175: cut by `QAttackSpeedCastReductionPercent` per +100% bonus
     * attack speed, at most `QAttackSpeedCastReductionMax`. The floor lands
     * exactly on the wiki's 0.175.
     */
    q: { base: 'QBaseCastTime', cutPerBonusAs: 'QAttackSpeedCastReductionPercent', cutMax: 'QAttackSpeedCastReductionMax' },
    // 0.5 - 0.19, rule unpublished.
    w: { base: 'WBaseCastTime' },
  },
  /*
   * Channels: nothing else is done while they run, and the spec credits the
   * whole of each -- every wave, every shot -- so it is charged in full.
   * A number is the wiki's where the spell ships no duration of its own.
   */
  katarina: { r: { base: 'Duration' } },
  belveth: { e: { base: 'TotalDuration' } },
  /*
   * Empower and Blunt Force Trauma are instant: each empowers the next attack
   * without stopping to cast. The spells' 0.52s is the attack they ride.
   */
  jax: { w: { base: 0 } },
  drmundo: { e: { base: 0 } },
  // The Darkin Blade: three casts of 0.6 seconds a cycle (League of Legends Wiki).
  aatrox: { q: { base: 1.8 } },
  // Decimating Smash "charges a heavy blow for up to 2 seconds"; MaxDamageTotal is the full charge.
  sion: { q: { base: 2 } },
  // Purge: the chain gun replaces his attacks for its four seconds.
  urgot: { w: { base: 4 } },
  // Behind Enemy Lines: "pairing up after channeling for 2 seconds".
  quinn: { r: { base: 2 } },
  // Judgment: Garen spins for Duration and cannot attack while he does.
  garen: { e: { base: 'Duration' } },
  missfortune: { r: { base: 'BaseChannelDuration' } },
  nunu: { r: { base: 'ChannelDuration' } },
  // Crowstorm's channel, and Bountiful Harvest's two-second drain.
  fiddlesticks: { r: { base: 'ChannelTime' }, w: { base: 'DrainDuration' } },
  akshan: { r: { base: 'ChannelDuration' } },
  // The Culling: three seconds of firing, and no attacks while it runs.
  lucian: { r: { base: 'Duration' } },
  // Infinite Duress: "channels for @RDuration@ seconds".
  warwick: { r: { base: 'RDuration' } },
  // Aegis Assault braces behind the shield for 1.5 seconds, then slams.
  pantheon: { e: { base: 'ShieldDuration' } },
  // Elastic Slingshot charges over ChannelTime before the dash.
  zac: { e: { base: 'ChannelTime' } },
  // Inferno Trigger: "10 times over 2 seconds"; the spell ships no duration of its own.
  samira: { r: { base: 2 } },
  // Final Chapter: "Yuumi channels for @UltDuration@ seconds".
  yuumi: { r: { base: 'UltDuration' } },
  // 0.375 cast and a 1 second channel.
  caitlyn: { r: { base: 1.375 } },
  // 1s to begin, then four shots a static 1s apart, the last taking 0.25.
  jhin: { r: { base: 4.25 } },
  // 0.25 cast and a 3 second channel.
  karthus: { r: { base: 3.25 } },
  // 0.2 delay and up to 2.6 seconds of beam.
  velkoz: { r: { base: 2.8 } },
  // Full damage after 1.25 seconds of charge, which is what the spec credits.
  varus: { q: { base: 1.25 } },
  // 0.45 - 0.35 with bonus resistances, rule unpublished.
  ksante: { q: { base: 'MaxCastTime' } },
};
