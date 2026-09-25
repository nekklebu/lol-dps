import { stateActive } from './schema.js';

/**
 * Self-buffs: attack speed or attack damage an ability grants its caster.
 *
 * Tristana's Rapid Fire, Twitch's Ambush, Vayne's Final Hour, Master Yi's
 * Highlander -- a marksman's damage window is mostly the steroid, and almost
 * none were modelled, so every one of them was scored without it. Each entry
 * names the data values Riot ships for the amount and the duration; the
 * registry merges it into the slot's spec, so a steroid never replaces the
 * damage a slot already declares.
 *
 *   attackSpeed   data value or calculation for the bonus attack speed
 *   attackDamage  data value or calculation for flat bonus attack damage,
 *                 which applies to attacks (not to abilities scaling on AD)
 *   duration      data value for how long it lasts after the cast
 *   armorPen      data value for percent armor penetration (permanent only):
 *                 Darius's Apprehend, Ambessa's Public Execution
 *   permanent     a passive line on an active ability ("Passive: Kog'Maw gains
 *                 X% Attack Speed"): applied while the ability has a point
 *
 * Attack speed goes into the stat block as a fraction (0.4 for 40%), as item
 * stats do. Whether Riot's amount is a fraction or already in percent is read
 * from the tooltip: `@Name*100@%` is a fraction, `@Name@%` is percent units.
 */
export const STEROIDS = {
  'tristana.q': { attackSpeed: 'AttackSpeedMod', duration: 'BuffDuration' },
  'ashe.q': { attackSpeed: 'BonusAS', duration: 'BuffDuration' },
  // Skittering Frenzy, hand-entered in `content/data-gaps.js`.
  'elise.w': { attackSpeed: 'SkitteringFrenzyAS', duration: 'SkitteringFrenzyDuration' },
  // Supercharge: "@Effect5Amount*100@% Attack Speed for @Effect2Amount@ seconds".
  'kaisa.e': { attackSpeed: 'Effect5Amount', duration: 'Effect2Amount' },
  'twitch.q': { attackSpeed: 'AttackSpeedMod', duration: 'AttackSpeedDuration' },
  'twitch.r': { attackDamage: 'BonusAD', duration: 'Duration' },
  'vayne.r': { attackDamage: 'BonusAttackDamage', duration: 'BaseDuration' },
  'masteryi.r': { attackSpeed: 'RASBonus', duration: 'RDuration' },
  'draven.w': { attackSpeed: 'Temp_AS', duration: 'Temp_ASDuration' },
  'xayah.w': { attackSpeed: 'WAttackSpeedAmount', duration: 'WAttackSpeedDuration' },
  'zeri.r': { attackSpeed: 'BaseASPercent', duration: 'RDuration' },
  'missfortune.w': { attackSpeed: 'ActiveAS', duration: 'ActiveDuration' },
  'olaf.w': { attackSpeed: 'Attackspeed', duration: 'Duration' },
  'monkeyking.e': { attackSpeed: 'AttackSpeed', duration: 'AttackSpeedDuration' },
  'nidalee.e': { attackSpeed: 'BonusAS', duration: 'ASDuration' },
  'kennen.e': { attackSpeed: 'TotalAS', duration: 'DurationAfterBall' },
  'udyr.q': { attackSpeed: 'AttackSpeedBase', duration: 'AttackSpeedDurationBase' },
  'reksai.q': { attackSpeed: 'AttackSpeed', duration: 'BuffDuration' },
  'kled.w': { attackSpeed: 'AttackSpeed', duration: 'ActiveDuration' },
  'camille.e': { attackSpeed: 'ASBuff', duration: 'ASDuration' },
  'trundle.w': { attackSpeed: 'ASBonus', duration: 'Duration' },
  'briar.w': { attackSpeed: 'BerserkAS', duration: 'BerserkDuration' },
  'viego.e': { attackSpeed: 'AttackSpeed', duration: 'MistDuration' },
  'ksante.r': { attackSpeed: 'AttackSpeed', duration: 'AllOutDuration' },
  'nilah.q': { attackSpeed: 'BonusAttackSpeedCalc', duration: 'BuffDuration' },
  // Blade of the Exile: BonusAD (PercentBonusAD of her AD) for Duration.
  'riven.r': { attackDamage: 'BonusAD', duration: 'Duration' },
  'kogmaw.q': { attackSpeed: 'AttackSpeed', permanent: true },
  // Apprehend: "Passive: Darius gains @PassivePercentArmorPen@% Armor Penetration".
  'darius.e': { armorPen: 'PassivePercentArmorPen', permanent: true },
  // Public Execution: "Passive: Ambessa gains @Armor_Penetration*100@% Armor Penetration".
  'ambessa.r': { armorPen: 'Armor_Penetration', permanent: true },
  // Soul Ignition: attack speed for BaseDuration.
  'locke.w': { attackSpeed: 'AttackSpeed', duration: 'BaseDuration' },
  // Pow-Pow's stacks reach MinigunAttackSpeedMax in three attacks and hold while she keeps attacking.
  'jinx.q': { attackSpeed: 'MinigunAttackSpeedMax', permanent: true },
  'twistedfate.e': { attackSpeed: 'AttackSpeedBonus', permanent: true },
  'jarvaniv.e': { attackSpeed: 'PermanentAttackSpeed', permanent: true },
  // "Passive: Nocturne gains @ActiveAS@% Attack Speed" -- PassiveAS is not the passive's number.
  'nocturne.w': { attackSpeed: 'ActiveAS', permanent: true },
};

/** The state a timed steroid opens, per slot. */
export const steroidState = (slot) => `steroid:${slot}`;

/**
 * An amount in the units the stat block uses: a fraction for attack speed,
 * flat for attack damage. A calculation or data value, scaled by what the
 * tooltip says about it.
 */
function amountOf(unit, slot, name, { percent }) {
  const spell = unit.spell(slot);
  if (!spell || !name) return 0;
  const calc = Object.keys(spell.calcs ?? {}).find((k) => k.toLowerCase() === name.toLowerCase());
  let raw;
  let fraction;
  if (calc) {
    raw = unit.evaluate(slot, calc, { target: null });
    fraction = !!spell.calcs[calc].mDisplayAsPercent;
  } else {
    raw = unit.specNumber(slot, name, 0);
  }
  if (!Number.isFinite(raw) || raw === 0) return 0;
  if (!percent) return raw;
  const text = String(spell.description ?? '');
  const placed = new RegExp(`@${name}(\\*100)?@`, 'i').exec(text);
  if (placed) fraction = fraction || !!placed[1];
  else if (fraction === undefined) fraction = Math.abs(raw) <= 5;
  return fraction ? raw : raw / 100;
}

/** The effect a steroid contributes, or null when the slot has no point in it. */
export function steroidEffect(unit, slot, cfg, state) {
  if (!unit.isLearned(slot)) return null;
  if (!cfg.attackSpeed && !cfg.attackDamage && !cfg.armorPen) return null;
  if (cfg.permanent) {
    return {
      onBuild(u) {
        const as = amountOf(u, slot, cfg.attackSpeed, { percent: true });
        const ad = amountOf(u, slot, cfg.attackDamage, { percent: false });
        const pen = amountOf(u, slot, cfg.armorPen, { percent: true });
        if (as > 0) u.stats.add('attackSpeedPct', as);
        if (ad > 0) u.stats.add('attackDamage', ad);
        if (pen > 0) u.stats.add('percentArmorPen', pen);
      },
    };
  }
  /*
   * Read on first use, once the build is complete: an amount that scales with
   * the champion's stats (Riven's is a share of her attack damage) read at
   * construction missed whatever the rest of the build adds afterwards.
   */
  let amounts = null;
  const read = (u) => (amounts ??= {
    as: amountOf(u, slot, cfg.attackSpeed, { percent: true }),
    ad: amountOf(u, slot, cfg.attackDamage, { percent: false }),
  });
  const live = (u, time) => stateActive(u, state, time, { attack: true });
  return {
    attackSpeedBonusPct: cfg.attackSpeed ? ({ unit: u, time }) => (live(u, time) ? read(u).as : 0) : undefined,
    attackDamageBonusAt: cfg.attackDamage ? ({ unit: u, time }) => (live(u, time) ? read(u).ad : 0) : undefined,
  };
}
