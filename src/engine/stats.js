import { ENGINE_ASSUMPTIONS as A } from './constants.js';

/** Stats that scale with champion level via Riot's growth curve. */
const GROWTH = {
  health: ['hp', 'hpPerLevel'],
  mana: ['mp', 'mpPerLevel'],
  attackDamage: ['ad', 'adPerLevel'],
  armor: ['armor', 'armorPerLevel'],
  magicResist: ['mr', 'mrPerLevel'],
};

/** Canonical stat list the engine tracks as flat bonuses. */
export const BONUS_STATS = [
  'health', 'mana', 'attackDamage', 'abilityPower', 'armor', 'magicResist',
  'attackSpeedPct', 'critChance', 'critDamage', 'abilityHaste', 'ultimateHaste',
  'basicAbilityHaste',
  'lethality', 'flatArmorPen', 'percentArmorPen',
  'flatMagicPen', 'percentMagicPen', 'lifeSteal', 'omnivamp', 'physicalVamp',
  'spellVamp', 'moveSpeedFlat', 'moveSpeedPct', 'healShieldPower', 'tenacity',
  'slowResist', 'attackRange', 'cooldownReduction',
  'hpRegenFlat', 'hpRegenPct', 'mpRegenFlat', 'mpRegenPct',
];

/**
 * A champion's stats at a given level, plus accumulated bonuses from items,
 * runes and active buffs.
 *
 * Every stat is queryable as base / bonus / total because Riot's formula ASTs
 * distinguish all three: Caitlyn Q scales on *total* AD, Renekton Q on *base*,
 * Twisted Fate W on *bonus*. Collapsing them is a classic source of error.
 */
export class Stats {
  constructor(champion, level = 1, constants = {}) {
    this.champion = champion;
    this.level = level;
    this.constants = constants;
    this.bonus = Object.fromEntries(BONUS_STATS.map((s) => [s, 0]));
    /** Multiplicative attack-speed sources stack separately from the additive pool. */
    this.asMultipliers = [];
    /** A kit's own attack speed cap, when it raises the engine-wide one; 0 otherwise. */
    this.attackSpeedCapOverride = 0;
    this.currentHealth = null;
    /**
     * Multiplicative modifier on the final crit multiplier. Yasuo and Yone both
     * publish `CritDamageMod: 0.95` on their passive: their critical strikes
     * deal 5% less than everyone else's. The champion record still reads 2.0
     * for them, so without this they would be simulated with full crit damage.
     */
    this.critDamageMod = 1;
    this.base = this.computeBase();
  }

  computeBase() {
    const s = this.champion.stats;
    const g = A.growthCurve(this.level);
    const out = {};
    for (const [name, [baseKey, growthKey]] of Object.entries(GROWTH)) {
      out[name] = (s[baseKey] ?? 0) + (s[growthKey] ?? 0) * g;
    }
    out.attackSpeed = s.attackSpeed ?? 0.625;
    out.attackSpeedRatio = s.attackSpeedRatio ?? out.attackSpeed;
    out.attackRange = s.attackRange ?? 125;
    out.moveSpeed = s.moveSpeed ?? 330;
    /** Mana regenerated per second, on the same growth curve as every other stat. */
    out.manaRegen = (s.mpRegen ?? 0) + (s.mpRegenPerLevel ?? 0) * g;
    // Attack speed growth is authored as a percentage and feeds the bonus pool.
    this.levelBonusAsPct = ((s.attackSpeedPerLevel ?? 0) * g) / 100;
    return out;
  }

  add(stat, value) {
    if (!value) return this;
    if (stat === 'attackSpeedMultiplicative') {
      this.asMultipliers.push(value);
      return this;
    }
    if (!(stat in this.bonus)) this.bonus[stat] = 0;
    this.bonus[stat] += value;
    return this;
  }

  addAll(stats = {}) {
    for (const [k, v] of Object.entries(stats)) this.add(k, v);
    return this;
  }

  /** Base portion of a stat: champion growth only, no items. */
  baseOf(stat) {
    switch (stat) {
      case 'attackDamage': return this.base.attackDamage;
      case 'maxHealth': return this.base.health;
      case 'armor': return this.base.armor;
      case 'magicResist': return this.base.magicResist;
      case 'attackSpeed': return this.base.attackSpeed;
      case 'attackRange': return this.base.attackRange;
      case 'moveSpeed': return this.base.moveSpeed;
      case 'mana': return this.base.mana;
      case 'manaRegen': return this.base.manaRegen;
      default: return 0;
    }
  }

  /** Bonus portion: items, runes and buffs. */
  bonusOf(stat) {
    switch (stat) {
      case 'maxHealth': return this.bonus.health;
      /*
       * Bonus attack speed is the percentage -- 0.4 for 40% -- which is what
       * every formula that reads it means: "per 1% bonus attack speed" on
       * Akshan's E, Bel'Veth's E strikes, Katarina's R, Jhin's Whisper. It
       * returned the attack speed gained instead, which is the percentage times
       * the champion's ratio: 36% low for Akshan, and zero for Jhin, whose ratio
       * is zero.
       */
      case 'attackSpeed': return this.levelBonusAsPct + this.bonus.attackSpeedPct;
      case 'moveSpeed': return this.bonus.moveSpeedFlat;
      default: return this.bonus[stat] ?? 0;
    }
  }

  /** Total = base + bonus, with stat-specific rules where they differ. */
  totalOf(stat) {
    switch (stat) {
      case 'attackDamage': return this.base.attackDamage + this.bonus.attackDamage;
      case 'abilityPower': return this.bonus.abilityPower;
      case 'maxHealth': return this.base.health + this.bonus.health;
      case 'mana': return this.base.mana + this.bonus.mana;
      case 'armor': return this.base.armor + this.bonus.armor;
      case 'magicResist': return this.base.magicResist + this.bonus.magicResist;
      case 'attackSpeed': return this.totalAttackSpeed();
      case 'critChance': return Math.min(1, this.bonus.critChance);
      case 'critDamage': return this.critMultiplier();
      case 'abilityHaste': return this.bonus.abilityHaste;
      case 'attackRange': return this.base.attackRange + this.bonus.attackRange;
      case 'moveSpeed': return this.base.moveSpeed + this.bonus.moveSpeedFlat;
      /*
       * Items grant a share of *base* mana regeneration (Faerie Charm's 0.5 is
       * 50%) or a flat amount per five seconds. This used to read a stat nothing
       * wrote, so regeneration was zero for every champion.
       */
      case 'manaRegen':
        return this.base.manaRegen * (1 + (this.bonus.mpRegenPct ?? 0))
          + (this.bonus.mpRegenFlat ?? 0) / 5;
      case 'currentHealth': return this.currentHealth ?? this.totalOf('maxHealth');
      case 'missingHealth': return this.totalOf('maxHealth') - this.totalOf('currentHealth');
      default: return this.baseOf(stat) + (this.bonus[stat] ?? 0);
    }
  }

  /**
   * Total attack speed.
   *
   *   AS = baseAS + attackSpeedRatio * bonusAS%
   *
   * `attackSpeedRatio` is a distinct per-champion stat, not a copy of base AS
   * (Annie 0.61 vs 0.625, Olaf 0.72 vs 0.694), so bonus AS is worth a different
   * amount to different champions. Clamped to the engine's window, or to a
   * higher cap if some effect on this unit raises it.
   */
  totalAttackSpeed() {
    return this.attackSpeedWith(0);
  }

  /** The cap this unit plays under: the engine's, or a kit's own if higher. */
  attackSpeedCap() {
    // A kit's own cap replaces the engine-wide one, lower (Zeri) or higher (Bel'Veth).
    return this.attackSpeedCapOverride > 0 ? this.attackSpeedCapOverride : A.attackSpeedCap;
  }

  /**
   * Attack speed with a temporary bonus on top of the stat block -- Hail of
   * Blades, Opening Barrage, Hexcharged -- clamped to `cap`.
   *
   * The bonus joins the additive pool and then passes through the
   * multiplicative sources. The simulator used to add it to the already
   * clamped total instead, so a bonus on a build at the cap still counted,
   * and a rune that is allowed past the cap (Hail of Blades) was held under it.
   */
  attackSpeedWith(extraPct = 0, { cap = this.attackSpeedCap() } = {}) {
    const bonusPct = this.levelBonusAsPct + this.bonus.attackSpeedPct + extraPct;
    let as = this.base.attackSpeed + this.base.attackSpeedRatio * bonusPct;
    for (const m of this.asMultipliers) as *= 1 + m;
    return Math.min(cap, Math.max(A.attackSpeedFloor, as));
  }

  /**
   * Crit multiplier, taken from the champion record as it stands.
   *
   * This used to reduce the bonus portion by the map's `BonusCriticalDamage`,
   * turning the recorded 2.0 into the long-familiar 175%. Measured in the
   * practice tool, a Yunara critical strike at level 3 deals 119 against a base
   * attack damage of 59.4 -- exactly 200%, so the reduction was wrong and every
   * critical strike in the model was 12.5% light.
   *
   * Ashe stays correct without it: her record value is 1.0, so her crits deal
   * no bonus damage either way. Item crit damage is additive on top.
   */
  critMultiplier() {
    const recorded = this.champion.critDamageMultiplier ?? 2;
    return (recorded + this.bonus.critDamage) * this.critDamageMod;
  }

  /**
   * Apply ability haste to a base cooldown. Ultimate haste is a separate pool
   * (Malignance, Experimental Hexplate, Fiendhunter Bolts, Ultimate Hunter) that
   * only the ultimate's cooldown reads, and basic ability haste (Spear of
   * Shojin's Dragonforce, Legend: Haste) is its mirror image.
   */
  cooldown(base, { ultimate = false, extraHaste = 0 } = {}) {
    const haste = this.totalOf('abilityHaste') + extraHaste
      + (ultimate ? this.totalOf('ultimateHaste') : this.totalOf('basicAbilityHaste'));
    return base * A.hasteToCdMult(haste);
  }

  /** Stat accessor in the shape the formula evaluator expects. */
  accessor() {
    return (name, formula) => {
      if (formula === 'base') return this.baseOf(name);
      if (formula === 'bonus') return this.bonusOf(name);
      return this.totalOf(name);
    };
  }

  snapshot() {
    return {
      level: this.level,
      attackDamage: this.totalOf('attackDamage'),
      abilityPower: this.totalOf('abilityPower'),
      attackSpeed: this.totalAttackSpeed(),
      critChance: this.totalOf('critChance'),
      critDamage: this.critMultiplier(),
      armor: this.totalOf('armor'),
      magicResist: this.totalOf('magicResist'),
      maxHealth: this.totalOf('maxHealth'),
      abilityHaste: this.totalOf('abilityHaste'),
      lethality: this.bonus.lethality,
      percentArmorPen: this.bonus.percentArmorPen,
      flatMagicPen: this.bonus.flatMagicPen,
      percentMagicPen: this.bonus.percentMagicPen,
    };
  }
}
