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
    respawn = false,
  } = {}) {
    /**
     * How the target's health behaves, which decides what a window measures.
     *
     *  - `respawn`: a kill chain. Health really drains; at zero the enemy is
     *    killed, damage past zero is wasted, and a fresh health bar of the same
     *    enemy steps in. This is the default for measurement: every effect that
     *    reads the target's health -- Shadowflame, Kraken Slayer, Blade of the
     *    Ruined King, executes, missing-health abilities -- sees the health it
     *    would really see, and a fixed window still measures a whole fight.
     *  - `immortal`: the practice-tool dummy, held at full health. Kept for
     *    comparison and for tests that pin behaviour at a known health; as a
     *    default it froze every health-dependent effect at 100% health.
     *  - neither: a single kill. The run ends when the target dies.
     */
    this.immortal = immortal;
    this.respawn = !immortal && respawn;
    /** Kills landed so far, and when; only a respawning target counts past one. */
    this.kills = 0;
    this.killTimes = [];
    /**
     * Reads of `currentHealth`. The ceiling uses this to learn whether anything
     * in a build depends on the target's health at all, and skips re-evaluating
     * the window along the health trajectory when nothing does.
     */
    this.healthReads = 0;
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

    this.hp = this.maxHealth;

    // Resistance debuffs applied by the attacker's kit/items.
    this.armorFlatReduction = 0;
    this.armorPercentReduction = 0;
    this.mrFlatReduction = 0;
    this.mrPercentReduction = 0;
    /*
     * Percent reduction from an ability's timed window (Nasus's Spirit Fire,
     * Evelynn's Allure), kept apart from the items' own so neither overwrites
     * the other. The two combine multiplicatively.
     */
    this.armorShred = 0;
    this.mrShred = 0;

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

  get currentHealth() {
    this.healthReads += 1;
    return this.hp;
  }

  set currentHealth(v) {
    this.hp = v;
  }

  /** How the target's health behaves: 'respawn', 'immortal' or 'kill'. */
  get mode() {
    return this.immortal ? 'immortal' : this.respawn ? 'respawn' : 'kill';
  }

  missingHealth() {
    return Math.max(0, this.maxHealth - this.currentHealth);
  }

  missingHealthPct() {
    return this.maxHealth > 0 ? this.missingHealth() / this.maxHealth : 0;
  }

  /**
   * Apply damage and return how much health it actually removed.
   *
   * An immortal dummy takes every point and never moves. Anything else can
   * only lose the health it has, so a killing blow is credited up to the
   * health that was left and the rest is overkill. A respawning target is then
   * restored to a fresh health bar with its resistance debuffs cleared, since
   * the enemy stepping in has not been shredded yet.
   */
  takeDamage(amount, time = 0) {
    if (!(amount > 0)) return 0;
    if (this.immortal) {
      this.totalTaken = (this.totalTaken ?? 0) + amount;
      return amount;
    }
    if (this.hp <= 0) return 0;
    const credited = Math.min(amount, this.hp);
    this.totalTaken = (this.totalTaken ?? 0) + credited;
    this.hp -= credited;
    if (this.hp <= 1e-9) {
      this.hp = 0;
      this.kills += 1;
      this.killTimes.push(time);
      if (this.respawn) this.freshHealthBar();
    }
    return credited;
  }

  /** The next enemy steps in: full health, none of the last one's debuffs. */
  freshHealthBar() {
    this.hp = this.maxHealth;
    this.armorFlatReduction = 0;
    this.armorPercentReduction = 0;
    this.mrFlatReduction = 0;
    this.mrPercentReduction = 0;
    this.armorShred = 0;
    this.mrShred = 0;
  }

  isDead() {
    return !this.immortal && !this.respawn && this.hp <= 0;
  }

  reset() {
    this.hp = this.maxHealth;
    this.totalTaken = 0;
    this.kills = 0;
    this.killTimes = [];
    this.armorFlatReduction = 0;
    this.armorPercentReduction = 0;
    this.mrFlatReduction = 0;
    this.mrPercentReduction = 0;
    this.armorShred = 0;
    this.mrShred = 0;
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
      currentHealth: this.hp,
      kills: this.kills,
      armor: this.armor(),
      magicResist: this.magicResist(),
      armorFlatReduction: this.armorFlatReduction,
      armorPercentReduction: this.armorPercentReduction,
    };
  }
}
