import { Stats } from './stats.js';

/**
 * The thing being hit.
 *
 * Supports two modes:
 *  - a synthetic dummy with explicit health/armour/MR (build comparison)
 *  - a real champion at a level with its own items (matchup analysis)
 *
 * Resistance *debuffs* (Black Cleaver shred, Wit's End style reduction) live
 * here rather than on the attacker, because they modify the target's actual
 * resistance and are visible to every attacker.
 */
export class Target {
  constructor({
    name = 'Dummy',
    health = 2000,
    armor = 100,
    magicResist = 50,
    champion = null,
    level = 18,
    constants = {},
    bonusHealth = 0,
    /*
     * Items the target is carrying. A champion target built without them is a
     * level 18 opponent with roughly base resistances, which any build
     * penetrates completely -- so a lane matchup was being evaluated against
     * someone who had bought nothing all game.
     */
    items = [],
    immortal = false,
  } = {}) {
    /**
     * A practice-tool dummy that never dies. Sustained DPS must be measured
     * over the full window; letting the target die mid-run silently reports
     * burst DPS over a shorter interval instead.
     */
    this.immortal = immortal;
    /** Explicit bonus health, or null to infer it from the champion base. */
    this.bonusHealthValue = bonusHealth > 0 ? bonusHealth : null;
    this.name = name;
    this.champion = champion;
    this.constants = constants;

    if (champion) {
      this.stats = new Stats(champion, level, constants);
      for (const item of items) if (item?.stats) this.stats.addAll(item.stats);
      this.name = champion.name + (items.length ? ` (${items.length} items)` : '');
      this.maxHealth = this.stats.totalOf('maxHealth') + bonusHealth;
      this.baseArmor = this.stats.totalOf('armor');
      this.baseMagicResist = this.stats.totalOf('magicResist');
    } else {
      this.stats = null;
      this.maxHealth = health;
      this.baseArmor = armor;
      this.baseMagicResist = magicResist;
    }

    this.currentHealth = this.maxHealth;

    // Resistance debuffs applied by the attacker's kit/items.
    this.armorFlatReduction = 0;
    this.armorPercentReduction = 0;
    this.mrFlatReduction = 0;
    this.mrPercentReduction = 0;

    // Bonus resistances from the target's own items/buffs.
    this.bonusArmor = 0;
    this.bonusMagicResist = 0;

    /** Multiplicative damage taken modifiers, e.g. a vulnerability debuff. */
    this.damageTakenAmps = [];
  }

  armor() {
    return this.baseArmor + this.bonusArmor;
  }

  magicResist() {
    return this.baseMagicResist + this.bonusMagicResist;
  }

  /**
   * Bonus health: maximum health above the champion's own base curve.
   *
   * Several effects scale on this (Giant Slayer, Titanic Hydra, Eclipse). It
   * previously read the target's *stat block*, which is base-only for an enemy
   * modelled without items -- so it returned zero for every target, synthetic
   * or champion, and those effects silently never fired.
   *
   * A real level-18 champion carries well over a thousand bonus health from
   * items, so this is supplied explicitly and defaults to the difference
   * between the target's health and a champion's base health where known.
   */
  bonusHealth() {
    if (this.bonusHealthValue !== null) return this.bonusHealthValue;
    if (this.stats) {
      const base = this.stats.baseOf('maxHealth');
      return Math.max(0, this.maxHealth - base);
    }
    return 0;
  }

  missingHealth() {
    return Math.max(0, this.maxHealth - this.currentHealth);
  }

  missingHealthPct() {
    return this.maxHealth > 0 ? this.missingHealth() / this.maxHealth : 0;
  }

  takeDamage(amount) {
    this.totalTaken = (this.totalTaken ?? 0) + amount;
    /*
     * An immortal dummy holds at full health rather than draining to zero.
     * If it drained, % current-health effects (Blade of the Ruined King) would
     * decay toward zero over the run and % missing-health effects (Kraken
     * Slayer) would inflate -- both silently distorting a sustained-DPS number.
     * Use --kill for the realistic depleting-health case.
     */
    if (this.immortal) return this.currentHealth;
    this.currentHealth = Math.max(0, this.currentHealth - amount);
    return this.currentHealth;
  }

  isDead() {
    return !this.immortal && this.currentHealth <= 0;
  }

  reset() {
    this.currentHealth = this.maxHealth;
    this.totalTaken = 0;
    this.armorFlatReduction = 0;
    this.armorPercentReduction = 0;
    this.mrFlatReduction = 0;
    this.mrPercentReduction = 0;
    return this;
  }

  /** Stat accessor so target-scaling formulas (%max HP, %missing HP) work. */
  accessor() {
    return (name, formula) => {
      switch (name) {
        case 'maxHealth': return formula === 'bonus' ? this.bonusHealth() : this.maxHealth;
        case 'currentHealth': return this.currentHealth;
        case 'missingHealth': return this.missingHealth();
        case 'armor': return this.armor();
        case 'magicResist': return this.magicResist();
        default: return this.stats ? this.stats.accessor()(name, formula) : 0;
      }
    };
  }

  snapshot() {
    return {
      name: this.name,
      maxHealth: this.maxHealth,
      currentHealth: this.currentHealth,
      armor: this.armor(),
      magicResist: this.magicResist(),
      armorFlatReduction: this.armorFlatReduction,
      armorPercentReduction: this.armorPercentReduction,
    };
  }
}
