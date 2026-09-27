/**
 * Kits that play under their own attack speed cap.
 *
 * The engine-wide cap is `ENGINE_ASSUMPTIONS.attackSpeedCap`. A few kits raise
 * it in their scripts, which no data feed exposes, so they are listed here by
 * hand. Only unconditional overrides belong in this table: Jinx's Get Excited!
 * (90), Hail of Blades (90) and Varus' Living Vengeance (3.33) need a takedown
 * or an active first and belong with those buffs once they are modelled.
 */
export const ATTACK_SPEED_CAPS = {
  /** Death in Lavender is innate and permanent; Bel'Veth is effectively uncapped. */
  belveth: 9999,
  /*
   * Burst Fire's AttackSpeedCap: Zeri's attack speed stops at 1.5, the excess
   * becoming attack damage (her q spec converts it).
   */
  zeri: 1.5,
};

/** The cap this champion plays under, or 0 to use the engine-wide one. */
export const attackSpeedCapFor = (alias) => ATTACK_SPEED_CAPS[alias] ?? 0;
