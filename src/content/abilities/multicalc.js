import { defineAbilities, damage, shredWindow, stateActive } from '../schema.js';

/**
 * Abilities that expose more than one damage calculation.
 *
 * The auto-derived fallback fires only the first calculation, which is wrong
 * whenever the alternatives represent a conditional form ("X normally, Y
 * against a chilled target"), a charged maximum, or genuinely separate hits.
 * These specs say which calculation a single target actually takes.
 *
 * Damage *types* still come from Riot's tooltip markup; nothing here restates
 * one except where it overrides an auto-derivation.
 */

const SPECS = [];
const add = (champion, abilities) => { SPECS.push(defineAbilities({ champion, abilities })); };

add('anivia', {
  q: {
    /*
     * Flash Frost damages what it passes through and, recast on the target,
     * detonates there: the target takes both. The note that it takes one or
     * the other was wrong.
     */
    hits: [
      { calc: 'TotalPassthroughDamage', type: 'magic' },
      { calc: 'TotalExplosionDamage', type: 'magic' },
    ],
  },
  e: {
    hits: [{ calc: 'EmpoweredDamage', type: 'magic' }],
    notes: 'Frostbite deals its empowered value against Chilled targets, which ' +
           'is the standard sequence after Q or R.',
  },
  r: {
    /*
     * Glacial Storm is a toggle: TotalDamagePerSecond while it forms over
     * GrowthTime (1.5 seconds), then EmpoweredDamagePerSecondTooltipOnly --
     * three times as much -- once formed. Every second was at the forming rate.
     */
    hits: [
      { calc: 'TotalDamagePerSecond', type: 'magic', perSecondFor: 1.5, label: 'R Glacial Storm' },
      { calc: 'EmpoweredDamagePerSecondTooltipOnly', type: 'magic', perSecondFor: Infinity, delay: 1.5, label: 'R Glacial Storm' },
    ],
  },
});

add('blitzcrank', {
  r: {
    /*
     * Static Field. Passive: attacks mark, and a mark shocks for PassiveDamage
     * ZapCountdown (1s) later -- at most one a second. It landed once, at the
     * cast. Active: ActiveDamage. The passive is off while the ultimate is on
     * cooldown, which is not modelled.
     */
    hits: [
      { calc: 'PassiveDamage', type: 'magic', label: 'R Static Field (shock)' },
      { calc: 'ActiveDamage', type: 'magic', onAttack: false, label: 'R Static Field' },
    ],
    onHitWhileActive: true,
    procGate: { cooldown: 'ZapCountdown' },
    propagatesOnHit: false,
  },
});

add('briar', {
  w: {
    /*
     * Each frenzied attack deals "@TotalAttackBonusDamage@ + @TotalAttackPercentMissingHealth@%
     * missing Health". The missing-health half is part of every attack, not a
     * separate execute, and was left out.
     */
    /*
     * Snack Attack: "Briar can Recast this Ability to empower her next
     * Attack" -- once per cast, not on every frenzied attack, which is what
     * counting it inside the Blood Frenzy window did. The frenzy's own
     * TotalAoEDamage lands on enemies around the target, not on it.
     */
    hits: [
      { calc: 'TotalAttackBonusDamage', type: 'physical', label: 'W Snack Attack', onAttack: false, appliesOnHit: true },
      { calc: 'TotalAttackPercentMissingHealth', type: 'physical', label: 'W Snack Attack', onAttack: false },
    ],
    /* A timed buff, not a permanent attack playstyle. */
    attackCentric: false,
    onHitWhileActive: true,
    /** UNCONFIRMED: Crimson Curse bleeds what Briar damages; whether a bolt applies it is unverified. */
    propagatesOnHit: false,
    notes: 'TotalAoEDamage hits enemies around the target.',
  },
  e: { hits: [{ calc: 'Damage', type: 'magic' }] },
});

add('chogath', {
  e: {
    /*
     * Vorpal Spikes: "Cho'Gath's next 3 Attacks launch spikes" -- MaximumAttacks
     * attacks within BuffDuration of the cast. Declared on every attack, it ran
     * all fight whether or not he had cast it.
     */
    hits: [
      { calc: 'FlatDamageCalc', type: 'magic' },
      { calc: 'MaxHealthPercentCalc', type: 'magic', percentOf: 'maxHealth' },
    ],
    armedByCasts: {
      fromSlots: ['e'], charges: 'MaximumAttacks', maxCharges: 'MaximumAttacks', expiresFrom: 'BuffDuration',
    },
    propagatesOnHit: false,
  },
  r: {
    hits: [{ calc: 'RDamage', type: 'true' }],
    notes: 'RMonsterDamage is the minion and monster value.',
  },
});

add('corki', {
  p: {
    // Hextech Munitions: a share of every attack's damage as true damage, critting with it.
    hits: [{ calc: 'BasicAttackTOOLTIP', type: 'true', typeSource: 'stated', canCrit: true }],
    onHitWhileActive: true,
    propagatesOnHit: false,
  },
  r: {
    hits: [{ calc: 'RSmallMissileDamage', type: 'physical' }],
    notes: 'Every third missile deals RBigMissileDamage instead.',
  },
});

add('darius', {
  q: {
    hits: [{ calc: 'BladeDamage', type: 'physical' }],
    notes: 'HandleDamage is the reduced inner hit, which also applies no bleed stack.',
  },
  r: {
    /*
     * Noxian Guillotine deals RDamagePercentPerHemoStack more per Hemorrhage
     * stack on the target, up to MaximumDamage at five. It always dealt the
     * base. The stacks are read from his passive as the cast lands; the
     * ceiling takes them full.
     */
    hits: [{ calc: 'Damage', type: 'true' }],
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      const per = unit.specNumber('r', 'RDamagePercentPerHemoStack', 0.2);
      const max = unit.specNumber('p', 'MaxStacks', 5);
      return {
        amps({ unit: u, time = 0, source, ceiling }) {
          if (!source?.startsWith('R ')) return [];
          const s = u.state.counters.get('hemorrhage');
          const stacks = ceiling ? max : (s && time <= s.until ? s.stacks : 0);
          return stacks > 0 ? [per * Math.min(max, stacks)] : [];
        },
      };
    },
  },
});

add('drmundo', {
  e: {
    hits: [{ calc: 'AdditionalDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
    /** Blunt Force Trauma's passive: attack damage from bonus health, always on. */
    effect() {
      return {
        // Reads bonus health, so after anything that raises it.
        buildOrder: 20,
        onBuild(u) {
          if (!u.isLearned('e')) return;
          const ad = u.evaluate('e', 'PassiveBonusAD', { target: null }) ?? 0;
          if (ad > 0) u.stats.add('attackDamage', ad);
        },
      };
    },
  },
});

add('ezreal', {
  r: {
    hits: [{ calc: 'Damage', type: 'magic' }],
    notes: 'DamageMinionMonster is the reduced value against non-champions.',
  },
});

add('fiddlesticks', {
  q: {
    hits: [{ calc: 'TotalPercentHealthDamage', type: 'magic', percentOf: 'currentHealth' }],
    notes: 'TotalPercentHealthDamageFeared applies to an already-feared target.',
  },
});

add('galio', {
  q: {
    /*
     * Two windblasts, a single target normally caught by one; where they meet
     * they combine into a tornado dealing PercentSuperQDamageTT of maximum
     * health over SuperQDuration. The tornado was left out.
     */
    hits: [
      { calc: 'QMissileDamage', type: 'magic', label: 'Q Winds of War' },
      { calc: 'PercentSuperQDamageTT', type: 'magic', delay: { dataValue: 'SuperQDuration' }, label: 'Q Winds of War (tornado)' },
    ],
  },
  w: {
    hits: [{ calc: 'MaxTotalDamage', type: 'magic' }],
    notes: 'Fully charged value; MinTotalDamage is an instant release.',
  },
  e: {
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    notes: 'PVEDamage applies to non-champions in the path.',
  },
});

add('gangplank', {
  r: {
    hits: [{ calc: 'OneWaveDamage', type: 'magic', instances: 3 }],
    notes: 'Cannon Barrage lands repeated waves over its duration; ' +
           'DeathsDaughterDamage is the upgraded true-damage variant.',
  },
});

add('gragas', {
  q: {
    hits: [{ calc: 'MaxDamage', type: 'magic' }],
    notes: 'Barrel Roll scales with charge time; MinDamage is an instant detonation.',
  },
});

add('gwen', {
  w: {
    hits: [],
    /*
     * Hallowed Mist: `TotalResists` armour and magic resist while inside it,
     * for `ZoneDuration` of every cooldown. Survivability only, applied at the
     * share of the fight the mist covers.
     */
    effect() {
      return {
        buildOrder: 15,
        onBuild(u) {
          if (!u.isLearned('w')) return;
          const resists = u.evaluate('w', 'TotalResists', { target: null }) ?? 0;
          const lasts = u.atRank(u.spell('w')?.dataValues?.ZoneDuration, 'w');
          const cd = u.cooldownOf('w');
          if (!(resists > 0) || !(lasts > 0) || !(cd > 0)) return;
          const share = Math.min(1, lasts / cd);
          u.stats.add('armor', resists * share);
          u.stats.add('magicResist', resists * share);
        },
      };
    },
  },
  q: {
    /*
     * Snip Snip! at four stacks: one snip, one more per stack consumed, then
     * the final snip -- five mini snips and a final, which is exactly Riot's
     * own `MaxDamage`. It was modelled as four mini snips, one short.
     *
     * "The center of each strike converts 50% of the damage into true damage
     * instead and applies A Thousand Cuts." The conversion is read from
     * `TrueDamageConversion`; the six A Thousand Cuts procs are dealt by the
     * passive's own spec.
     */
    hits: [{ calc: 'MaxDamage', type: 'magic', trueConversion: 'TrueDamageConversion' }],
    // Four stacks, one per attack: cast once they are there, not at t=0.
    stackedByAttacks: 4,
    notes: 'Cast at four stacks, the maximum, with every snip landing its centre.',
  },
  r: {
    /*
     * Needlework is cast up to three times with `LockoutTime` between casts.
     * All three landed in the same instant, so a kill-chain window saw a
     * whole ultimate's damage at t=0.
     */
    hits: [
      { calc: 'TotalDamage', type: 'magic' },
      { calc: 'TotalDamage3', type: 'magic', delay: { dataValue: 'LockoutTime', times: 1 } },
      { calc: 'TotalDamage5', type: 'magic', delay: { dataValue: 'LockoutTime', times: 2 } },
    ],
    notes: 'Needlework is cast up to three times; all three are counted.',
  },
});

add('heimerdinger', {
  w: {
    // TotalDamage is the whole barrage against one target, reduction included; one rocket was counted.
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
  },
  r: {
    hits: [{ calc: 'QUltDamage', type: 'magic' }],
    notes: 'UPGRADE!!! empowers whichever ability is used next; this is the ' +
           'Apex Turret shot. The W and E variants carry their own calculations.',
  },
});

add('ivern', {
  w: {
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    onHitWhileActive: true,
    /** Friend of the Forest does not add damage to attacks. */
    propagatesOnHit: false,
    notes: 'TotalAllyDamage is the version granted to nearby allies.',
  },
});

add('janna', {
  q: {
    hits: [{ calc: 'MaxDamage', type: 'magic' }],
    notes: 'Howling Gale grows while channelled; MinimumDamage is an instant release.',
  },
});

add('kalista', {
  e: {
    hits: [
      { calc: 'NormalDamage', type: 'physical' },
      { calc: 'AdditionalDamage', type: 'physical', instances: 5 },
    ],
    /*
     * Six spears are counted, so Rend waits for six attacks' worth of them. It
     * was cast half a second in, after one attack, for six spears' damage.
     */
    stackedByAttacks: 6,
    // Riot ships a zero cooldown, read as cast-once; FakedCooldown is the real one.
    cooldownFrom: 'FakedCooldown',
    notes: 'Rend deals a base plus one increment per spear beyond the first; ' +
           'six spears is a realistic stack for a sustained trade.',
  },
});

/*
 * Auto-attack resets. Each of these folds its damage into the next attack, so
 * it belongs on the attack side of the uptime ledger rather than reading as a
 * cast. The derived path had no way to know, which made every one of these
 * champions look more like a caster than they are.
 */
add('blitzcrank', {
  e: {
    /*
     * Power Fist: "causing their next Attack to ... deal @TotalDamage@" --
     * the whole attack, twice his attack damage (and a share of ability
     * power). Landed beside that attack it counted the attack twice; the half
     * it adds is taken.
     */
    hits: [{ calc: 'TotalDamage', type: 'physical', appliesOnHit: true, scale: 0.5 }],
    empowersNextAttack: true,
  },
});
add('monkeyking', {
  q: {
    /** Crushing Blow: "next Attack ... deals an additional @BonusDamageTT@". */
    hits: [{ calc: 'BonusDamageTT', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('gragas', {
  w: {
    /** Drunken Rage: "empowering his next Attack". */
    hits: [{ calc: 'TotalDamage', type: 'magic', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('yorick', {
  q: {
    /** Last Rites: "next Attack deals an additional @BonusDamage@". */
    hits: [{ calc: 'BonusDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('garen', {
  e: {
    /*
     * Judgment strikes NumberOfStrikes times over Duration (7, one more per 25%
     * bonus attack speed), the nearest enemy taking NearestEnemyBonus more;
     * strikes can critically strike for CriticalDamage. After StacksToShred
     * strikes the champion loses ShredAmount armour for ShredDuration. One
     * strike was counted, and no shred.
     */
    hits: [{
      calc: 'TotalDamage', type: 'physical', instances: 'NumberOfStrikes', scale: 1.25,
      canCrit: true, critCalc: 'CriticalDamage', label: 'E Judgment',
    }],
    entersState: { name: 'garen.e', durationFrom: 'Duration' },
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      const spin = unit.specNumber('e', 'Duration', 3);
      return shredWindow({
        state: 'garen.e', field: 'armorShred',
        amount: unit.specNumber('e', 'ShredAmount', 0),
        delay: spin * unit.specNumber('e', 'StacksToShred', 6) / unit.specNumber('e', 'NumTicks', 7),
        duration: unit.specNumber('e', 'ShredDuration', 6),
      });
    },
  },
  q: {
    /** Decisive Strike: "His next Attack Silences ... and deals". */
    hits: [{ calc: 'TotalDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('leona', {
  q: {
    /** Shield of Daybreak: "next Attack Stuns ... and deals an additional". */
    hits: [{ calc: 'TotalDamageTooltip', type: 'magic', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('volibear', {
  q: {
    /** Thundering Smash: "Volibear's next Attack". */
    hits: [{ calc: 'CalculatedDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('darius', {
  w: {
    /** Crippling Strike: "next Attack deals @EmpoweredAttackDamage@". */
    hits: [{ calc: 'EmpoweredAttackDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('ekko', {
  w: {
    /*
     * Parallel Convergence's passive: attacks against enemies below
     * BelowHealthThreshold deal MissingHealthPercent. It landed once a cast,
     * whatever the target's health; the active deals no damage.
     */
    hits: [{ calc: 'MissingHealthPercent', type: 'magic', appliesOnHit: true }],
    onHitWhileActive: true,
    procGate: { belowHealth: 'BelowHealthThreshold' },
    propagatesOnHit: false,
  },
  e: {
    /** Phase Dive: "empowers his next Attack ... deal an additional". */
    hits: [{ calc: 'TotalDamage', type: 'magic', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('vi', {
  e: {
    /** Relentless Force: "next Attack deals ... to the target and enemies behind". */
    hits: [{ calc: 'TotalDamageTooltip', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('illaoi', {
  w: {
    /** Harsh Lesson: "next Attack ... an additional @HealthPercentTotal@ max Health". */
    hits: [{ calc: 'HealthPercentTotal', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
  },
});
add('camille', {
  q: {
    /*
     * Precision Protocol empowers two attacks a cast: the first for
     * BonusDamage, the recast QRampUpTime later for EmpoweredBonusDamage. One
     * or the other was counted. The recast also converts part of that
     * attack's damage to true damage, which is not modelled.
     */
    hits: [
      { calc: 'BonusDamage', type: 'physical', appliesOnHit: true, label: 'Q Precision Protocol' },
      { calc: 'EmpoweredBonusDamage', type: 'physical', appliesOnHit: true, delay: { dataValue: 'QRampUpTime' }, label: 'Q Precision Protocol (recast)' },
    ],
    empowersNextAttack: true,
  },
});

add('rengar', {
  q: {
    /** Savagery: "Max Ferocity: The first Attack deals @EmpoweredQTotalDamage@". */
    hits: [{
      calc: 'QTotalDamage', type: 'physical', appliesOnHit: true,
      alternatives: ['EmpoweredQTotalDamage'],
    }],
    empowersNextAttack: true,
  },
});

add('hecarim', {
  e: {
    /** Devastating Charge ramps from MinDamage to MaxDamage over its duration. */
    hits: [{
      calc: 'MinDamage', type: 'physical', appliesOnHit: true,
      alternatives: ['MaxDamage'],
    }],
    empowersNextAttack: true,
  },
});

add('shen', {
  q: {
    /** Twilight Assault empowers three attacks; the percent basis is in the text. */
    hits: [
      { calc: 'BaseFlatDamage', type: 'magic', instances: 3, appliesOnHit: true },
      { calc: 'BasePercentHealth', type: 'magic', instances: 3, alternatives: ['EmpPercentHealth'] },
    ],
    empowersNextAttack: true,
  },
});

/*
 * Form champions. Each form is declared so the ceiling evaluates the whole kit
 * in one of them, rather than taking the stronger half of each ability and
 * scoring a champion who is half transformed.
 */

add('gnar', {
  q: {
    hits: [{
      calc: 'MiniTotalDamage', type: 'physical',
      forms: { mega: 'MegaTotalDamage' },
    }],
    notes: 'Mini Gnar throws a boomerang that hits twice; Mega throws a boulder.',
  },
  w: {
    hits: [{
      calc: 'MiniTotalDamage', type: 'magic',
      forms: { mega: 'MegaTotalDamage' },
    }],
  },
  e: {
    hits: [{
      calc: 'MiniTotalDamage', type: 'physical',
      forms: { mega: 'MegaTotalDamage' },
    }],
  },
  r: {
    /** GNAR! exists only in Mega form. */
    hits: [{ calc: 'Damage', type: 'physical', onlyInForm: 'mega' }],
    notes: 'WallDamage is the bonus for slamming enemies into terrain.',
  },
});

add('jayce', {
  /*
   * Jayce plays both stances every rotation, as Elise does: each ability's
   * hammer and cannon versions keep their own cooldowns and the transform is
   * six seconds. He was scored as one stance or the other. Each slot now lands
   * both; the cannon values are hand-entered where the data carries the
   * hammer's in their place (`content/data-gaps.js`).
   */
  q: {
    hits: [
      { calc: 'Damage', type: 'physical', label: 'Q To the Skies!' },
      { calc: 'ShockBlastDamage', type: 'physical', typeSource: 'stated', label: 'Q Shock Blast' },
    ],
  },
  w: {
    hits: [
      // Lightning Field's total over its four seconds.
      { calc: 'Damage', type: 'magic', label: 'W Lightning Field' },
      // Hyper Charge: three empowered attacks at DamagePerc of AD, critting and applying on-hit.
      {
        calc: 'ActualDamage', type: 'physical', typeSource: 'stated', instances: 3,
        canCrit: true, appliesOnHit: true, label: 'W Hyper Charge',
      },
    ],
  },
  e: {
    hits: [
      // Thundering Blow: "@PercHPDamage@ of the target's maximum Health (+100% bonus AD)" -- the percentage was missing.
      { dataValue: 'PercHPDamage', percentOf: 'maxHealth', type: 'magic', typeSource: 'stated', label: 'E Thundering Blow' },
      { calc: 'FlatDamage', type: 'magic', label: 'E Thundering Blow' },
      /*
       * Acceleration Gate deals nothing itself, but one Shock Blast fired
       * through each gate deals GateBonus more. E comes back half as often as
       * Q, so this lands the gated share on the gate's own cadence.
       */
      { calc: 'ShockBlastGateBonus', from: 'q', type: 'physical', typeSource: 'stated', label: 'Q Shock Blast (gated)' },
    ],
  },
});

add('elise', {
  /*
   * Elise is not a champion who picks a form for the fight. Each form's
   * abilities keep their own cooldowns and Spider Form swaps in a few seconds,
   * so every rotation is human Q and W, swap, spider Q, and her attacks are the
   * spider's. She was scored as one form or the other -- in practice human,
   * with Volatile Spiderling skipped by the simulation outright -- so both
   * forms are declared here as the one kit they are.
   *
   * Each Q cast lands both bites: they share a six second cooldown and the
   * swap between them costs well under that.
   */
  q: {
    hits: [
      // "@BaseDamage@ plus @HumanPercentHealth@ current Health": the flat half was missing.
      { dataValue: 'BaseDamage', type: 'magic', typeSource: 'stated', label: 'Q Neurotoxin' },
      { calc: 'HumanPercentHealth', type: 'magic', label: 'Q Neurotoxin' },
      // Venomous Bite applies on-hit effects.
      { dataValue: 'SpiderBaseDamage', type: 'magic', typeSource: 'inferred', label: 'Q Venomous Bite', appliesOnHit: true },
      // Its percentage is hand-entered: see `content/data-gaps.js`.
      { calc: 'MissingHPDamage', type: 'magic', percentOf: 'missingHealth', label: 'Q Venomous Bite' },
    ],
  },
  w: {
    /*
     * Volatile Spiderling. Spider W, Skittering Frenzy, is an attack speed
     * buff whose numbers are not in the data (only the human spell's record
     * is), so it is not modelled.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic', label: 'W Volatile Spiderling' }],
  },
  r: {
    hits: [],
    /*
     * Spiderlings: Spider Form summons the ones she stored, one per human
     * ability that hit, up to BaseSpiderlingsStored by the ultimate's rank.
     * Three are taken (her E, Q and W), capped by rank. They persist while she
     * is a spider and attack her target at SpiderlingAttackSpeed, raised by
     * Skittering Frenzy's passive, for Riot's `SpiderlingTotalDamage` each.
     * The attack rate is hand-entered (`content/data-gaps.js`).
     */
    effect(unit) {
      const cap = unit.specNumber('r', 'BaseSpiderlingsStored', 0);
      const count = Math.min(3, cap);
      const base = unit.specNumber('r', 'SpiderlingAttackSpeed', 0);
      const bonus = unit.isLearned('w') ? unit.specNumber('w', 'SpiderlingBonusAS', 0) : 0;
      const rate = base * (1 + bonus);
      if (!(count > 0) || !(rate > 0) || !unit.isLearned('r')) return null;
      return {
        tick({ unit: u, target, time }) {
          const next = u.state.counters.get('spiderlings') ?? 0;
          if (time + 1e-9 < next) return [];
          u.state.counters.set('spiderlings', next + 1 / rate);
          const v = u.abilityDamage('r', 'SpiderlingTotalDamage', { target });
          return v > 0 ? [damage({ amount: v * count, type: 'magic', source: 'Spiderlings' })] : [];
        },
      };
    },
  },
});

add('kayn', {
  q: {
    hits: [
      // Reaping Slash damages on the dash and again on the spin.
      { calc: 'TotalDamage', type: 'physical', instances: 2 },
      /* Rhaast's Q carries two extra components that Shadow Assassin's does not. */
      { calc: 'DarkinPercentDamage', type: 'physical', onlyInForm: 'darkin' },
      { calc: 'DarkinFlatDamage', type: 'physical', onlyInForm: 'darkin' },
    ],
  },
  r: {
    hits: [{
      calc: 'Damage', type: 'physical',
      forms: { shadow: 'SlayerDamage' },
    }],
    notes: 'Shadow Assassin deals more; Rhaast heals instead.',
  },
});

add('hwei', {
  /*
   * Hwei casts one of three subjects per slot, so they are alternatives: the
   * ceiling takes the strongest rather than adding all three, which is what
   * `alternatives` means and what a champion who picks one of them does. The
   * derived path took whichever calculation came first and dropped the rest.
   */
  q: {
    /*
     * Devastating Fire deals Tooltip_QQDamage "plus @Tooltip_QQBonusDamage@%
     * max health", which was left out: more than half the spell against a
     * sturdy target.
     */
    hits: [
      {
        calc: 'Tooltip_QQDamage', type: 'magic', label: 'Q Subject: Disaster',
        alternatives: ['Tooltip_QWDamage', 'Tooltip_QEDamage'],
      },
      { dataValue: 'Tooltip_QQBonusDamage', type: 'magic', label: 'Q Subject: Disaster' },
    ],
    notes: 'Devastating Fire, Severing Bolt, Molten Fissure. The bonus halves '
         + 'against isolated targets are separate calculations.',
  },
  w: {
    /*
     * Stirring Lights: "three swirling lights that empower his next three
     * Abilities or Attacks" -- three charges a cast. It rode every attack all
     * fight without a cast.
     */
    hits: [{ calc: 'Tooltip_WEOnHitDamage', type: 'magic', appliesOnHit: true }],
    armedByCasts: { fromSlots: ['w'], charges: 3, maxCharges: 3 },
    /** A painted buff with a duration, not an attack playstyle. */
    attackCentric: false,
    /** UNCONFIRMED: whether a bolt carries a Stirring Lights charge. */
    propagatesOnHit: false,
  },
  e: {
    hits: [{
      calc: 'Tooltip_EQDamage', type: 'magic',
      alternatives: ['Tooltip_EWDamage', 'Tooltip_EEDamage'],
    }],
    notes: 'Grim Visage, Gaze of the Abyss, Crushing Maw.',
  },
  r: {
    /** "@DamageOverTime@ magic damage per second" for Duration, then a shatter. */
    hits: [
      { calc: 'DamageOverTime', type: 'magic', perSecondFor: 3 },
      { calc: 'Damage', type: 'magic' },
    ],
  },
});

/*
 * Spells that publish a total and had it ignored. The derived path takes the
 * first damage calculation, which for these is one knife, one bolt or one
 * explosion out of a barrage.
 */

add('zed', {
  r: {
    /*
     * Death Mark: after RDeathMarkDuration the mark "triggers, dealing
     * @RCalculatedDamage@ physical damage and repeating @RDamageAmp*100@% of
     * all damage dealt to the target by Zed while the mark was active". The
     * derived path counted the base hit at the cast and none of the repeat,
     * which is the ultimate's point.
     *
     * The base lands when the mark pops. The repeat is carried as an amplifier
     * on everything he deals the target during the mark: the same total,
     * except that the game mitigates the repeated damage once more as physical,
     * which this does not -- it slightly overstates the repeat.
     */
    hits: [{
      calc: 'RCalculatedDamage', type: 'physical', label: 'R Death Mark',
      delay: { dataValue: 'RDeathMarkDuration' },
    }],
    effect(unit) {
      const amp = unit.specNumber('r', 'RDamageAmp', 0);
      const lasts = unit.specNumber('r', 'RDeathMarkDuration', 0);
      if (!(amp > 0) || !(lasts > 0) || !unit.isLearned('r')) return null;
      const marked = (casts, t) => casts.some((at) => t >= at - 1e-9 && t <= at + lasts + 1e-9);
      return {
        onAbilityCast({ unit: u, time, slot, ceiling }) {
          if (slot !== 'r' || ceiling) return;
          u.state.counters.set('deathMarks', [...(u.state.counters.get('deathMarks') ?? []), time]);
        },
        amps(ctx) {
          const { unit: u, time = 0, source } = ctx;
          // The pop itself is not repeated.
          if (source === 'R Death Mark') return [];
          const casts = ctx.ceiling ? (u.state.castTimesBySlot?.r ?? []) : (u.state.counters.get('deathMarks') ?? []);
          return marked(casts, time) ? [amp] : [];
        },
      };
    },
  },
});

add('katarina', {
  /*
   * Voracity: picking up a dagger deals the passive's TotalDamage and applies
   * on-hit. Bouncing Blade's dagger lands 1.02 seconds after it strikes and
   * Preparation's 1.25 seconds after the cast, and her standard combo picks up
   * both, so each lands its pickup that long after the cast. It sat on the
   * passive with nothing to fire it, so the simulation never counted a dagger.
   * Shunpo's cooldown refund on a pickup is not modelled.
   */
  q: {
    hits: [
      { calc: 'TotalDamage', type: 'magic', label: 'Q Bouncing Blade' },
      { calc: 'TotalDamage', from: 'p', type: 'magic', typeSource: 'stated', delay: 1.02, appliesOnHit: true, label: 'P Voracity' },
    ],
  },
  w: {
    hits: [
      { calc: 'TotalDamage', from: 'p', type: 'magic', typeSource: 'stated', delay: 1.25, appliesOnHit: true, label: 'P Voracity' },
    ],
  },
  r: {
    /*
     * "Each knife deals @DamageCalc@ magic and @ADDamageCalc@ physical ...
     * Total over @Duration@ seconds: @TotalDamageCalc@ and @TotalADDamageCalc@."
     * Death Lotus was being counted as a single knife.
     */
    hits: [
      {
        calc: 'TotalDamageCalc', type: 'magic',
        /*
         * "applies on-hit and on-attack effects, with on-hit and on-attack
         * damage reduced in effectiveness": `OnHitRatio` per dagger, 25/30/35%,
         * and `TicksPerSecond` over `Duration` daggers to each champion.
         */
        onHitApplications: (u, slot) => {
          const dv = u.spell(slot)?.dataValues ?? {};
          return u.atRank(dv.OnHitRatio, slot) * u.atRank(dv.TicksPerSecond, slot) * u.atRank(dv.Duration, slot);
        },
      },
      { calc: 'TotalADDamageCalc', type: 'physical' },
    ],
  },
});

add('swain', {
  q: {
    /*
     * "5 eldritch bolts, dealing @InitialDamage@ plus @ExtraBoltDamage@ per
     * bolt past the first (max @MaxDamage@)". Every bolt lands on a single
     * target, which is the maximum.
     */
    hits: [{ calc: 'MaxDamage', type: 'magic' }],
    notes: 'MaxDamage is all five bolts on one target.',
  },
});

add('mel', {
  q: {
    /** "adding up to @AllDamageHit@ magic damage total" for the whole barrage. */
    hits: [{ calc: 'AllDamageHit', type: 'magic' }],
    notes: 'TotalExplosionDamage is one explosion of the barrage.',
  },
});

add('naafiri', {
  q: {
    /*
     * First cast, the bleed it inflicts, and the Recast -- which hits harder
     * against an already-bleeding target, so the two second-cast magnitudes are
     * alternatives rather than both.
     */
    hits: [
      { calc: 'TotalDamageFirstCast', type: 'physical' },
      { calc: 'TotalBleedDamage', type: 'physical' },
      {
        calc: 'TotalMinDamageSecondCast', type: 'physical',
        alternatives: ['TotalMaxDamageSecondCast'],
      },
    ],
  },
});

add('riven', {
  r: {
    /*
     * "a wind slash that deals between @MinDamage@ and @MaxDamage@, based on
     * the target's missing health". BonusAD is a stat, not a damage figure.
     */
    hits: [{
      calc: 'MinDamage', maxCalc: 'MaxDamage', lerpBy: 'missingHealth',
      type: 'physical',
    }],
    /*
     * Blade of the Exile also grants `BonusAD` for `Duration` seconds, which
     * was noted and never applied. A fight is opened with it, so it covers the
     * window up to its duration; stats are fixed while a window runs, so a
     * longer window gets it at the share it covers.
     */
    effect() {
      return {
        buildOrder: 25,
        onBuild(u) {
          if (!u.isLearned('r')) return;
          const ad = u.evaluate('r', 'BonusAD', { target: null }) ?? 0;
          const lasts = u.atRank(u.spell('r')?.dataValues?.Duration, 'r');
          const window = u.config?.duration ?? 10;
          if (ad > 0 && lasts > 0) u.stats.add('attackDamage', ad * Math.min(1, lasts / window));
        },
      };
    },
  },
});

/*
 * Abilities that critically strike. `canCrit` defaults to false, which is right
 * for most spells and wrong for the handful built around the stat -- and those
 * are exactly the champions a critical strike build is chosen for, so the
 * omission understated the builds they are bought with.
 */

add('yasuo', {
  q: {
    /** Steel Tempest critically strikes; it is an attack in all but name. */
    hits: [{ calc: 'TotalDamage', type: 'physical', canCrit: true, appliesOnHit: true, onHitApplications: 1 }],
  },
});

add('yone', {
  q: {
    /** Mortal Steel, the same. */
    hits: [{ calc: 'QDamage', type: 'physical', canCrit: true, appliesOnHit: true, onHitApplications: 1 }],
  },
});

add('samira', {
  r: {
    /*
     * "shooting all enemies surrounding her 10 times over 2 seconds, each shot
     * dealing @DamageCalc@" -- ten shots, which were counted as one. "Each shot
     * can also critically strike." The channel is charged in `cast-times.js`.
     */
    hits: [{ calc: 'DamageCalc', type: 'physical', canCrit: true, instances: 10 }],
    /*
     * "Samira can only use this Ability if her current Style rating is S", and
     * using it consumes the rating: its five-second cooldown is not the limit.
     * Rebuilding S takes a whole combo, so it is cast once a fight.
     */
    castLimit: 1,
  },
});

add('zeri', {
  w: {
    /** "expands into a laser that ... Critically Strikes". */
    hits: [{
      calc: 'TotalDamage', type: 'physical', canCrit: true,
      alternatives: ['WallDamage'],
    }],
  },
});

add('tristana', {
  e: {
    /*
     * Explosive Charge gains ActivePerStackAmp a stack from her attacks and
     * abilities and detonates at ActiveMaxStacks: at her attack speed four
     * hits land before the fuse runs out, so it is taken at ActiveMaxDamage,
     * about two seconds after the cast. It detonated unstacked.
     */
    hits: [
      { calc: 'ActiveMaxDamage', type: 'physical', canCrit: true, delay: 2 },
    ],
    // The passive's PassiveDamage lands only when her attacks kill, around the kill: not on a bomb.
  },
});

/*
 * Percent-health damage Riot ships as a *data value* rather than a calculation.
 *
 * `abilityDamage` only evaluates calculations, so none of this was reachable
 * and that half of each ability simply did not exist. For four of them it was
 * the *whole* ability: Garen's execute, Camille's ultimatum, Dr Mundo's Q and
 * Kalista's Sentinel had no damage at all.
 *
 * The basis and the scale come from the tooltip, where Riot writes either
 * `@Calc@%` for percent units or `@Calc*100@%` for a fraction.
 */
add('reksai', {
  r: {
    /** Void Rush: base plus 35% maximum health. */
    hits: [
      { calc: 'RBaseDamageCalc', type: 'physical' },
      { dataValue: 'PercentHealthDamage', type: 'physical' },
    ],
  },
});
add('garen', {
  r: {
    /*
     * Demacian Justice: "@BaseDamage@ plus @ExecuteDamage*100@% missing Health
     * true damage". Only the execute half was counted.
     */
    hits: [
      { dataValue: 'BaseDamage', type: 'true', label: 'R Demacian Justice' },
      { dataValue: 'ExecuteDamage', type: 'true', label: 'R Demacian Justice' },
    ],
  },
});
add('warwick', {
  q: {
    /** Jaws of the Beast: base plus 10% maximum health. */
    hits: [
      { calc: 'BaseBiteDamage', type: 'magic' },
      { dataValue: 'TargetPercentHPDamage', type: 'magic' },
    ],
  },
});
add('jax', {
  e: {
    /*
     * Counter Strike's damage rises with how long it is held, and Riot ships
     * both halves as calculations at full charge. `MaxPercentHealthDamage` is
     * the same component as the `PercentHealthDamage` data value, so taking
     * both would count the maximum-health half twice.
     */
    hits: [
      { calc: 'TotalDamage', type: 'magic', alternatives: ['MaxDamage'] },
      { calc: 'MaxPercentHealthDamage', type: 'magic' },
    ],
  },
});
add('singed', {
  e: {
    /** Fling adds 8% maximum health. */
    hits: [
      { calc: 'BaseDamage', type: 'magic' },
      { dataValue: 'MaxHPDamage', type: 'magic' },
    ],
  },
});
add('maokai', {
  q: {
    /** Bramble Smash adds 4% maximum health. */
    hits: [
      { calc: 'TotalDamage', type: 'magic' },
      { dataValue: 'BasePercentHealth', type: 'magic' },
    ],
  },
});
add('skarner', {
  q: {
    /** Shattered Earth adds 11% maximum health. */
    hits: [
      { calc: 'AbilityDamage', type: 'physical' },
      { dataValue: 'MaxHPPercent', type: 'physical' },
    ],
  },
});
add('poppy', {
  q: {
    /** Hammer Shock adds 9% maximum health. */
    hits: [
      { calc: 'BaseDamage', type: 'physical' },
      { dataValue: 'HealthDamagePercent', type: 'physical' },
    ],
  },
});
add('gragas', {
  w: {
    /** Drunken Rage adds 7% maximum health to the empowered attack. */
    hits: [
      { calc: 'TotalDamage', type: 'magic', appliesOnHit: true },
      { dataValue: 'MaxHPPercentDamage', type: 'magic' },
    ],
  },
});
add('yorick', {
  r: {
    /** The Maiden's mark adds 4% maximum health. */
    hits: [
      { calc: 'YorickBigGhoulDamage', type: 'magic' },
      { dataValue: 'RMarkDamagePercent', type: 'magic' },
    ],
  },
});
add('volibear', {
  e: {
    /** Sky Splitter adds 15% maximum health. */
    hits: [
      { calc: 'TotalDamageTooltip', type: 'magic' },
      { dataValue: 'PercentDamage', type: 'magic' },
    ],
  },
});
add('camille', {
  r: {
    /*
     * The Hextech Ultimatum: "Her Attacks against the trapped enemy deal an
     * additional" RPercentCurrentHPDamage, for RDuration. It was counted once.
     */
    hits: [
      { dataValue: 'RPercentCurrentHPDamage', type: 'magic', onlyInState: 'camille.r' },
    ],
    onHitWhileActive: true,
    entersState: { name: 'camille.r', durationFrom: 'RDuration' },
    propagatesOnHit: false,
  },
});
add('kalista', {
  w: {
    /** Sentinel's strike is 18% maximum health, and nothing else ships for it. */
    hits: [
      { dataValue: 'MaxHealthDamage', type: 'magic' },
    ],
  },
});
add('zaahen', {
  e: {
    /*
     * "dealing @BaseDamageCalc@ physical damage to nearby enemies. Enemies at
     * the edge take @BonusDamageCalc@ physical damage +@PercentHPDamage*100@%
     * of their maximum Health as magic damage instead."
     *
     * The edge replaces the centre rather than adding to it, and its health
     * component is magic, not physical.
     */
    hits: [
      { calc: 'BaseDamageCalc', type: 'physical', alternatives: ['BonusDamageCalc'] },
      { dataValue: 'PercentHPDamage', type: 'magic' },
    ],
  },
});
add('drmundo', {
  q: {
    /** Infected Bonesaw is 30% current health, and nothing else ships for it. */
    hits: [
      { dataValue: 'CurrentHealthDamage', type: 'magic' },
    ],
  },
});
add('xinzhao', {
  r: {
    /** Crescent Guard adds 15% current health. */
    hits: [
      { calc: 'TotalDamage', type: 'physical' },
      { dataValue: 'PercentCurrentHealthDamage', type: 'physical' },
    ],
  },
});
add('sion', {
  w: {
    /** Soul Furnace's detonation adds 14% maximum health. */
    hits: [
      { calc: 'TotalDamage', type: 'magic' },
      { dataValue: 'MaxHPDamageRatio', type: 'magic' },
    ],
  },
});
/*
 * Empowered and charged variants, declared as alternatives.
 *
 * Potential damage is defined as the ceiling with its conditions met, and
 * `alternatives` is evaluated only at the ceiling -- the simulation still takes
 * the base figure. The derived path took the first calculation and dropped
 * these, so every one of these abilities was counted at its floor.
 */
add('shaco', {
  e: {
    /** Two-Shiv Poison executes below a health threshold. */
    hits: [{ calc: 'TotalDamage', type: 'magic', alternatives: ['TotalExecuteDamage'] }],
  },
});
add('irelia', {
  w: {
    /** Defiant Dance scales with how long it is charged. */
    hits: [{ calc: 'MinDamageCalc', type: 'physical', alternatives: ['MaxDamageCalc'] }],
  },
});
add('veigar', {
  r: {
    /** Primordial Burst "increases with the target's missing Health". */
    hits: [{ calc: 'MinDamage', type: 'magic', alternatives: ['MaxDamage'] }],
  },
});
add('maokai', {
  e: {
    /** A sapling that catches a warded bush detonates for more. */
    hits: [{ calc: 'TotalDamage', type: 'magic', alternatives: ['TotalEmpoweredDamage'] }],
  },
});
add('mordekaiser', {
  q: {
    /** "increased to @EmpoweredDamageTooltip@ if it hits only a single enemy" -- which is the case a single-target ceiling measures. */
    hits: [{ calc: 'QDamage', type: 'magic', alternatives: ['EmpoweredDamageTooltip'] }],
  },
});
add('rengar', {
  w: {
    /** Max Ferocity. */
    hits: [{ calc: 'TotalDamage', type: 'magic', alternatives: ['TotalDamageEmpowered'] }],
  },
});
add('rengar', {
  e: {
    /** Max Ferocity. */
    hits: [{ calc: 'TotalDamage', type: 'physical', alternatives: ['TotalEmpoweredDamage'] }],
  },
});
add('diana', {
  w: {
    /*
     * Three orbs, "up to a max of @TotalMaxDamage@" -- all three land on one
     * target. As an alternative only the ceiling took them; the simulation
     * landed one.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic', instances: 3 }],
  },
});
add('diana', {
  r: {
    /** Moonfall scales with the number of enemies struck. */
    hits: [{ calc: 'RExplosionDamage', type: 'magic', alternatives: ['MaxDamage'] }],
  },
});
add('syndra', {
  r: {
    /*
     * Unleashed Power launches "the 3 Dark Spheres orbiting her plus up to 4
     * more": MinDamageCalc is three, MaxDamageCalc seven. One sphere
     * (DamageCalc) was the simulation's figure beside seven for the ceiling.
     */
    hits: [{ calc: 'MinDamageCalc', type: 'magic', alternatives: ['MaxDamageCalc'] }],
  },
});
add('seraphine', {
  q: {
    /** "increased against champions by the target's missing Health percentage". */
    hits: [{ calc: 'ExplosionDamage', type: 'magic', alternatives: ['TotalEmpoweredDamage'] }],
  },
});
add('vi', {
  q: {
    /** "between @TotalDamage@ and @MaxDamageTooltip@ based on charge". */
    hits: [{ calc: 'TotalDamage', type: 'physical', alternatives: ['MaxDamageTooltip'] }],
  },
});
add('evelynn', {
  w: {
    /*
     * Allure: a mark that, expunged after 2.5 seconds, charms a champion and
     * removes MRShred of their magic resist for ShredDuration. Its damage is
     * against monsters only, and that was what landed on the champion; the
     * shred was missing. The mark is taken as expunged at 2.5 seconds.
     */
    hits: [],
    entersState: { name: 'evelynn.w', durationFrom: 'BuffDuration' },
    effect(unit) {
      if (!unit.isLearned('w')) return null;
      return shredWindow({
        state: 'evelynn.w', field: 'mrShred', delay: 2.5,
        amount: unit.specNumber('w', 'MRShred', 0),
        duration: unit.specNumber('w', 'ShredDuration', 4),
      });
    },
  },
  e: {
    /*
     * "@BaseDamage@ plus @PercentHealthBaseTOOLTIP@ max Health": the flat half
     * was missing. Demon form empowers the percentage; the flat half is taken
     * at its base value, which the empowered one only raises.
     */
    hits: [
      { dataValue: 'BaseDamage', type: 'magic', typeSource: 'stated', label: 'E Whiplash' },
      { calc: 'PercentHealthBaseTOOLTIP', type: 'magic', alternatives: ['PercentHealthEmpoweredTOOLTIP'], label: 'E Whiplash' },
    ],
  },
});
add('belveth', {
  e: {
    /**
     * Royal Maelstrom strikes repeatedly; the per-strike figure rises as the
     * target's health falls. It was counted as one strike a cast: Riot ships
     * the count as `TotalStrikes`, 6 plus one per 40% bonus attack speed.
     * Each strike applies on-hit at `OnHitRatio`, 12% rising to 24% against a
     * low target; the floor is taken, as the per-strike damage's is not.
     */
    hits: [{
      calc: 'DamagePerStrike', type: 'physical', alternatives: ['MaxDamagePerStrikeTooltip'],
      instances: 'TotalStrikes',
      onHitApplications: (u, slot) => u.atRank(u.spell(slot)?.dataValues?.OnHitRatio, slot) * u.hitInstances(slot, { instances: 'TotalStrikes' }),
    }],
  },
});
add('yone', {
  w: {
    /*
     * Spirit Cleave: "@BaseDamage*0.5@ + @MaxHealthDamage*50@% max Health
     * physical damage and @BaseDamage*0.5@ + @MaxHealthDamage*50@% max Health
     * magic damage" -- one figure split evenly across two types. Its tooltip
     * names data values rather than a calculation, so the derived path found
     * no damage and W was never cast.
     */
    hits: [
      { dataValue: 'BaseDamage', scale: 0.5, type: 'physical', typeSource: 'stated', label: 'W Spirit Cleave' },
      { dataValue: 'MaxHealthDamage', percentOf: 'maxHealth', scale: 0.5, type: 'physical', typeSource: 'stated', label: 'W Spirit Cleave' },
      { dataValue: 'BaseDamage', scale: 0.5, type: 'magic', typeSource: 'stated', label: 'W Spirit Cleave' },
      { dataValue: 'MaxHealthDamage', percentOf: 'maxHealth', scale: 0.5, type: 'magic', typeSource: 'stated', label: 'W Spirit Cleave' },
    ],
  },
  r: {
    /*
     * "strikes all enemies along a path for @TooltipDamage@ physical damage
     * and @TooltipDamage@ magic damage" -- the same figure landing twice, once
     * as each type. Fate Sealed was counted as a single physical hit.
     */
    hits: [
      { calc: 'TooltipDamage', type: 'physical' },
      { calc: 'TooltipDamage', type: 'magic' },
    ],
  },
});

add('evelynn', {
  q: {
    /*
     * "causing Evelynn's next 3 Attacks or Abilities on that unit to deal an
     * additional @TotalBonusDamage@" -- three applications, not zero.
     */
    hits: [
      // The first spike and QStackCount recasts: four missiles a cycle, not one.
      { calc: 'MissileDamage', type: 'magic', instances: 4 },
      { calc: 'TotalBonusDamage', type: 'magic', instances: 3 },
    ],
  },
});

/*
 * Abilities with two damage components that both land on one target. The
 * derived path takes the first and drops the second, so each of these was
 * missing a half.
 */
add('monkeyking', {
  r: {
    /** Cyclone deals @TotalDamageTT@ plus @PercentHPDamageTT@ max Health physical damage over its duration. */
    hits: [
      { calc: 'TotalDamageTT', type: 'physical' },
      { calc: 'PercentHPDamageTT', type: 'physical' },
    ],
  },
});
add('fizz', {
  q: {
    /** Urchin Strike is "@TotalDamage@ physical damage plus @QDamage@ magic damage" -- both halves, and one of them was missing. */
    hits: [
      { calc: 'TotalDamage', type: 'physical' },
      { calc: 'QDamage', type: 'magic' },
    ],
  },
});
add('sejuani', {
  w: {
    /** Winter's Wrath swings, "then lashes out again". */
    hits: [
      { calc: 'FirstHitDamageTooltip', type: 'physical' },
      { calc: 'SecondHitDamageTooltip', type: 'physical' },
    ],
  },
});
add('viego', {
  r: {
    /** Heartbreaker is "@TotalDamage@ + @TotalPercentHealth@". */
    hits: [
      { calc: 'TotalDamage', type: 'physical' },
      { calc: 'TotalPercentHealth', type: 'physical' },
    ],
  },
});
add('kled', {
  q: {
    /** Beartrap on a Rope hits on the throw and again on the yank. */
    hits: [
      { calc: 'TotalDamage', type: 'physical' },
      { calc: 'TotalYankDamage', type: 'physical' },
    ],
  },
});
add('locke', {
  q: {
    /*
     * Ritual Nails holds Ammo nails a set; each thrown nail deals
     * MissileDamage and marks. An attack consumes the marks for NailDamage
     * per stack, raised ThreeMarkBonusPercent at three: 3 x 1.4. One of each
     * was counted.
     */
    hits: [
      { calc: 'MissileDamage', type: 'magic', instances: 'Ammo' },
      { calc: 'NailDamage', type: 'magic', instances: 'Ammo', scale: 1.4, appliesOnHit: false },
    ],
  },
});
add('zaahen', {
  w: {
    /** Stabs, "then Pulls them toward him, dealing @SecondaryDamage@". */
    hits: [
      { calc: 'InitialDamage', type: 'physical' },
      { calc: 'SecondaryDamage', type: 'physical' },
    ],
  },
});
add('graves', {
  q: {
    /** The powder round detonates "along the travel path again", so a target in the path takes both. */
    hits: [
      { calc: 'TotalDamage', type: 'physical' },
      { calc: 'TotalDetonationDamage', type: 'physical' },
    ],
  },
});
add('malzahar', {
  r: {
    /** Nether Grasp suppresses for its own damage and leaves a zone dealing maximum-health damage on top. */
    hits: [
      { calc: 'TotalDamageTooltip', type: 'magic' },
      { calc: 'ZoneDamageTooltip', type: 'magic' },
    ],
  },
});
add('sett', {
  w: {
    /*
     * Haymaker converts Grit -- stored from damage Sett takes -- into true
     * damage beside DamageCalc. Nothing here damages Sett, so there is no
     * Grit; DamageConversion is the conversion rate (0.25), which landed as a
     * quarter of a point of damage.
     */
    hits: [{ calc: 'DamageCalc', type: 'true' }],
  },
});
/*
 * Left dropped, deliberately:
 *
 *   Zed Q `PassThroughDamage` and Nautilus R `SecondaryTargetDamage` are the
 *   reduced figures for *other* enemies, which a single-target ceiling should
 *   not add to the primary.
 *   Sejuani R `MinorDamageTooltip` is the uncharged minimum; the spec already
 *   uses the charged figure.
 *   Syndra W `TOOLTIPONLYPassiveBonusPercent` says in its own name that it is a
 *   display value.
 *   Shaco R `AoEDamage` belongs to the clone's attacks, which are a unit this
 *   model does not simulate.
 *   Yasuo E `BonusDamagePerStack` accrues across casts within a window, and how
 *   many stacks a ceiling should assume is a judgement rather than a reading.
 */

add('twitch', {
  e: {
    /*
     * "plus an additional @PhysicalDamagePerStack@ physical damage and
     * @MagicDamagePerStack@ magical damage per stack of Deadly Venom."
     * At full stacks that is `MaxPhysicalDamage` and `MaxMagicDamage`; only
     * the physical half was counted.
     */
    hits: [
      { calc: 'MaxPhysicalDamage', type: 'physical' },
      { calc: 'MaxMagicDamage', type: 'magic' },
    ],
    // Full stacks are counted, so Contaminate waits for MaxStacks attacks; it fired at 0.27s.
    stackedByAttacks: 'MaxStacks',
  },
});

add('nasus', {
  e: {
    /*
     * "dealing @InitialDamage@ magic damage. Enemies in the area ... take
     * @TotalDotDamage@ magic damage over @Duration@ seconds." Spirit Fire was
     * counted as its initial hit alone, which is the smaller half.
     */
    /*
     * Two genuine halves: InitialHitDamage and DamagePerTick for Duration
     * seconds, which Riot set equal. The note that one was an alias of the
     * other left the burn out. The area also removes ArmorShredPercent of the
     * target's armour for Duration, which was not modelled.
     */
    hits: [
      { calc: 'InitialDamage', type: 'magic', label: 'E Spirit Fire' },
      { calc: 'TotalDotDamage', type: 'magic', label: 'E Spirit Fire (burn)' },
    ],
    entersState: { name: 'nasus.e', durationFrom: 'Duration' },
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      return shredWindow({
        state: 'nasus.e', field: 'armorShred',
        amount: Math.abs(unit.specNumber('e', 'ArmorShredPercent', 0)),
        duration: unit.specNumber('e', 'Duration', 5),
      });
    },
  },
});

/* The tail of the derived-spec audit. */

add('alistar', {
  e: {
    /*
     * Trample deals TotalDamage over its duration, and at MaxStacks its next
     * attack deals AttackBonusDamage once. Both were marked as riding every
     * attack, which dealt the whole trample on each of nine attacks in ten
     * seconds and put Alistar third in the roster. Both are once per cast.
     */
    hits: [
      { calc: 'TotalDamage', type: 'magic' },
      { calc: 'AttackBonusDamage', type: 'magic', appliesOnHit: true },
    ],
    empowersNextAttack: true,
  },
});

add('udyr', {
  r: {
    /** Storm Stance: "@StormDamage@ magic damage per second" for BuffDuration, 4s. */
    hits: [{ calc: 'StormDamage', type: 'magic', perSecondFor: 4 }],
    notes: 'PercentHPBlast and PulseDamage are the awakened forms and are not modelled.',
  },
});

add('shyvana', {
  e: {
    /*
     * "dealing @Damage@ + @Calc_Max_Health_Damage@ Max health magic damage",
     * then the ground burns for GroundLingerDuration, 2s.
     */
    hits: [
      { calc: 'Damage', type: 'magic', forms: { dragon: 'Calc_Dragon_Damage' } },
      {
        calc: 'Calc_Max_Health_Damage', type: 'magic',
        forms: { dragon: 'Calc_Max_Health_Dragon_Damage' },
      },
      { calc: 'DamagePerSecond', type: 'magic', perSecondFor: 2 },
    ],
    notes: 'Both halves have a dragon version; the ceiling takes one form or the other.',
  },
});

add('kled', {
  w: {
    /*
     * "The fourth hit deals an additional @BaseFlatDamage@ plus
     * @PercentDamage@ max Health physical damage." `PercentDamage` is a
     * calculation and was counted; `BaseFlatDamage` is a data value -- 70 at
     * rank 5 -- and was not.
     */
    hits: [
      { calc: 'PercentDamage', type: 'physical', appliesOnHit: true },
      { dataValue: 'BaseFlatDamage', type: 'physical' },
    ],
    everyNthAttack: 4,
    // The fourth hit's bonus comes once per WCooldown, not on every fourth attack.
    procGate: { cooldown: 'WCooldown' },
  },
});

add('zeri', {
  e: {
    /** Spark Surge empowers her shots for BuffDuration. */
    hits: [{ calc: 'BonusDamageTotal', type: 'magic', appliesOnHit: true, onlyInState: 'zeri.e' }],
    /* A timed buff, not a permanent attack playstyle. */
    attackCentric: false,
    onHitWhileActive: true,
    entersState: { name: 'zeri.e', durationFrom: 'BuffDuration' },
    /** UNCONFIRMED: Zeri's shots are their own mechanic. */
    propagatesOnHit: false,
  },
});

add('locke', {
  e: {
    /** Arrival damage, then a dash folded into the next attack. */
    hits: [
      { calc: 'OnHitDamage', type: 'magic' },
      { calc: 'DashDamage', type: 'magic', appliesOnHit: true },
    ],
    empowersNextAttack: true,
  },
});

add('camille', {
  e: {
    // Only the Wall Dive recast deals damage; the hook itself does not.
    hits: [{ calc: 'TotalDamage', type: 'physical' }],
  },
});

add('mel', {
  e: {
    /** Orb damage, then an area that burns for DoTDuration. */
    hits: [
      { calc: 'Damage', type: 'magic' },
      { calc: 'AreaDamagePerSecond', type: 'magic', perSecondFor: 0.5 },
    ],
  },
});

add('swain', {
  r: {
    /*
     * The drain is healing per second, not damage. What was missing is
     * Demonflare, the recast explosion, which ships its own total.
     */
    hits: [
      { calc: 'DamageCalc', type: 'magic' },
      { calc: 'DemonflareDamageTotal', type: 'magic' },
    ],
  },
});

add('sona', {
  q: {
    /** Hymn hits two enemies and then empowers her next attack. */
    hits: [
      { calc: 'TotalDamage', type: 'magic' },
      { calc: 'TotalOnHitDamage', type: 'magic', appliesOnHit: true },
    ],
    notes: 'TotalStaccatoDamage is the Accelerando-empowered version of the on-hit.',
  },
});

/* Abilities that land more than once from a single cast. */

add('nunu', {
  e: {
    /** "throws three snowballs, dealing @TotalSnowballDamage@ per snowball". */
    hits: [
      { calc: 'TotalSnowballDamage', type: 'magic', instances: 3 },
      { calc: 'TotalRootDamage', type: 'magic' },
    ],
    notes: 'The root damage lands only when all three connect, which the ceiling assumes.',
  },
});

add('samira', {
  w: {
    /** "damaging enemies twice for @DamageCalc@ physical damage each". */
    hits: [{ calc: 'DamageCalc', type: 'physical', instances: 2 }],
  },
});

add('riven', {
  q: {
    /*
     * "She can Recast this Ability twice" -- three slashes per cooldown cycle,
     * where the cooldown model would otherwise count one.
     */
    hits: [{ calc: 'FirstSlashDamage', type: 'physical', instances: 3, canCrit: false }],
    notes: 'The third slash knocks up and deals more; no separate calculation ships for it.',
  },
});

add('zaahen', {
  q: {
    /** "Zaahen slashes twice on his next Attack" -- two published magnitudes. */
    hits: [
      { calc: 'InitialDamage', type: 'physical', appliesOnHit: true },
      { calc: 'SecondHitDamage', type: 'physical' },
    ],
    empowersNextAttack: true,
  },
});

add('aatrox', {
  q: {
    /*
     * The edge of the sweep hits harder; it is the same swing, so the higher
     * figure is an alternative rather than a second hit. Aatrox recasts twice.
     */
    /*
     * Each recast deals QRampBonus (25%) more than the one before: 1, 1.25
     * and 1.5, three swings' worth at 1.25 each. All three were at the first.
     */
    hits: [{
      calc: 'QDamage', type: 'physical', instances: 3, scale: 1.25,
      alternatives: ['QEdgeDamage'],
    }],
    notes: 'Three casts per cycle; QEdgeDamage is the edge of the same swing.',
  },
});

add('karthus', {
  q: {
    hits: [{ calc: 'QSingleTargetDamage', type: 'magic' }],
    /*
     * Riot ships Lay Waste's cooldown as zero, which read as cast-once; it is
     * his spam, on a one second cooldown (League of Legends Wiki).
     */
    cooldownFrom: 1,
    notes: 'Lay Waste deals its higher single-target value when it hits one enemy.',
  },
});

add('kassadin', {
  w: {
    /*
     * Nether Blade. Passive: OnHitDamage on every attack. Active: the next
     * attack deals ActiveDamage, once per cast; it was appended to the
     * passive and landed on every attack.
     */
    hits: [
      { calc: 'OnHitDamage', type: 'magic' },
      { calc: 'ActiveDamage', type: 'magic', onAttack: false, appliesOnHit: true, label: 'W Nether Blade (active)' },
    ],
    onHitWhileActive: true,
    /** Void Stone adds flat magic damage on-hit. */
    propagatesOnHit: true,
  },
  r: {
    hits: [{ calc: 'BaseDamage', type: 'magic' }],
    notes: 'BonusDamage accrues per stacked cast within the window.',
  },
});

add('kennen', {
  r: {
    /*
     * Slicing Maelstrom strikes every 0.5 seconds for 3 seconds, six strikes,
     * each 10% more than the last: 1 + 1.1 + ... + 1.5 = 7.5 strikes' worth.
     * One strike was counted.
     */
    hits: [{ calc: 'PerTickDamageCalculated', type: 'magic', instances: 6, scale: 1.25 }],
  },
  w: {
    /*
     * Electrical Surge. Passive: every fifth attack. Active: TotalDamageActive
     * to a target carrying Mark of the Storm, which his other spells apply;
     * the active was never cast.
     */
    hits: [
      { calc: 'TotalDamagePassive', type: 'magic' },
      { calc: 'TotalDamageActive', type: 'magic', onAttack: false, label: 'W Electrical Surge (active)' },
    ],
    everyNthAttack: 5,
  },
});

add('kindred', {
  w: {
    /*
     * Wolf keeps biting the target Lamb last attacked while it is inside the
     * zone, not once a cast. How many bites a trade sees is hand-entered
     * (`content/data-gaps.js`).
     */
    hits: [
      { calc: 'BaseWolfDamage', type: 'magic', instances: 'WolfBitesPerZone' },
      { calc: 'PercentWolfDamage', type: 'magic', percentOf: 'currentHealth', instances: 'WolfBitesPerZone' },
    ],
  },
  e: {
    hits: [
      { calc: 'BaseBiteDamage', type: 'physical' },
      { calc: 'PercentBiteDamage', type: 'physical', percentOf: 'missingHealth' },
    ],
    /*
     * Mounting Dread: once per cast, on an attack against the marked target.
     * Declared on every third attack all fight, it landed without the cast.
     */
    armedByCasts: { fromSlots: ['e'] },
    propagatesOnHit: false,
    notes: 'The bite is on the third attack after the cast; it is taken on the next.',
  },
});

add('leblanc', {
  q: {
    hits: [
      { calc: 'Damage', type: 'magic' },
      { calc: 'MarkDamage', type: 'magic' },
    ],
    notes: 'The sigil detonates when the marked target is hit by another ability.',
  },
  e: {
    hits: [
      { calc: 'InitialDamage', type: 'magic' },
      { calc: 'DelayedDamage', type: 'magic' },
    ],
    notes: 'DelayedDamage requires the tether to hold for its full duration.',
  },
  r: {
    hits: [
      { calc: 'RQ1Damage', type: 'magic' },
      { calc: 'RQ2Damage', type: 'magic' },
    ],
    notes: 'Mimic repeats the most recent ability; the Q variant is modelled as ' +
           'the common case. RW and RE carry their own calculations.',
  },
});

add('lillia', {
  q: {
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    notes: 'BonusTrueDamage applies only at the outer edge of the swing.',
  },
  w: {
    hits: [{ calc: 'FlatDamageSweetSpot', type: 'magic' }],
    notes: 'FlatDamage is the value outside the centre.',
  },
});

add('malphite', {
  w: {
    hits: [{ calc: 'TotalBonusDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
    notes: 'ThunderclapSplash hits enemies behind the target.',
  },
});

/*
 * Abilities the derived path reads as a single cast when Riot's own text says
 * otherwise. The derived fallback takes the first damage calculation and fires
 * it once, which is right for a nuke and wrong for every on-hit passive, every
 * toggle that burns per second, and every ability that empowers several
 * attacks. It undercounts ability-power kits hardest, because that is where
 * these live.
 */

/*
 * True on-hit passives: damage that rides every attack while the ability is up.
 * The derived path fired each of these once per cast, so an ability worth
 * nineteen attacks in a ten second window was counted as one.
 */

/*
 * Damage written as "per second". Each declares how long it runs and the window
 * clamps it, so an ability that outlasts the measurement contributes only the
 * ticks that fit.
 */

add('karthus', {
  e: {
    /** Toggle: "@TotalDPS@ magic damage per second to nearby enemies". */
    hits: [{ calc: 'TotalDPS', type: 'magic', perSecondFor: Infinity }],
    notes: 'Defile is a toggle; its 0.5s cooldown is the lockout, not a tick rate.',
  },
});

add('singed', {
  q: {
    /** Toggle: "@DamagePerSecond@ magic damage per second" from the trail. */
    hits: [{ calc: 'DamagePerSecond', type: 'magic', perSecondFor: Infinity }],
    notes: 'Poison Trail ships a zero cooldown, which read as a single tick.',
  },
});

add('amumu', {
  w: {
    /** Toggle: "@BaseDamage@ plus @TotalHealthDamage@% max Health ... every second". */
    hits: [
      // The flat half has no calculation of its own but is a data value, read as one.
      { dataValue: 'BaseDamage', type: 'magic', typeSource: 'stated', perSecondFor: Infinity, label: 'W Despair' },
      { calc: 'TotalHealthDamage', type: 'magic', perSecondFor: Infinity, label: 'W Despair' },
    ],
  },
});

add('renekton', {
  r: {
    /** "@TotalDamagePerSecond@" for BuffDuration, 15s -- longer than most windows. */
    hits: [{ calc: 'TotalDamagePerSecond', type: 'magic', perSecondFor: 15 }],
  },
});

add('rumble', {
  r: {
    /** Burning trail lasts TrailDuration, 4.5s. */
    hits: [{ calc: 'DamagePerSecond', type: 'magic', perSecondFor: 4.5 }],
  },
});

add('aurelionsol', {
  r: {
    /*
     * The Skies Descend replaces Falling Star once he has the Stardust for it;
     * a cast is one or the other. Both, plus the shockwave, landed on every
     * cast. The ceiling takes the larger.
     */
    hits: [{ calc: 'MaxDamageTooltip', type: 'magic', alternatives: ['R2Damage'] }],
  },
  q: {
    /*
     * Breath channels for MaxChannelDuration, 3.25s, and "each full second of
     * breath on the same enemy deals a burst": three bursts a channel, where
     * one was counted. The burst's maximum-health bonus grows with Stardust
     * and is not modelled.
     */
    hits: [
      { calc: 'DamagePerSecond', type: 'magic', perSecondFor: 3.25 },
      { calc: 'BurstDamage', type: 'magic', instances: 3, label: 'Q Breath of Light (burst)' },
    ],
  },
  e: {
    /** Black hole runs for Duration, 5s. */
    hits: [{ calc: 'DamagePerSecond', type: 'magic', perSecondFor: 5 }],
  },
});

add('fiddlesticks', {
  w: {
    /*
     * "magic damage per second for 2 seconds, plus @PercentForTooltip@%
     * missing Health magic damage at the end" -- the end was left out. A
     * completed channel also refunds 60% of the remaining cooldown, which is
     * not modelled.
     */
    hits: [
      { calc: 'DrainDamageCalc', type: 'magic', perSecondFor: 2 },
      { dataValue: 'PercentMultiplier', type: 'magic', percentOf: 'missingHealth', delay: 2, label: 'W Bountiful Harvest (reap)' },
    ],
  },
});

add('udyr', {
  q: {
    /** "his Attacks deal @OnHitDamage@ physical damage On-Hit" in Claw Stance. */
    hits: [{ calc: 'OnHitDamage', type: 'physical', appliesOnHit: true }],
    onHitWhileActive: true,
    propagatesOnHit: true,
    notes: 'Claw Stance. The awakened bonuses are separate calculations and are not modelled.',
  },
});

add('shyvana', {
  q: {
    /*
     * "Passive: Shyvana's Attacks deal @Calc_Max_Health_Damage@ max Health
     * magic damage On-Hit". The percentage basis comes from the tooltip text.
     *
     * Dragon form replaces the cleave outright, and Riot types the dragon
     * version as true damage. It is declared as a form rather than an
     * alternative so it cannot be taken beside a human-form E.
     */
    hits: [
      /* Passive: rides every attack. */
      { calc: 'Calc_Max_Health_Damage', type: 'magic', appliesOnHit: true },
      /*
       * Active: the strike, plus one Recast within RecastDuration -- two
       * strikes per cast, not one, and not one per attack.
       */
      {
        calc: 'Calc_Damage', type: 'physical', instances: 2,
        onAttack: false, appliesOnHit: true,
      },
      /*
       * "Dragon Form: Shyvana gains an additional Recast, causing her to bite
       * the target of her next Attack dealing @Calc_Dragon_Form_Damage@ true
       * damage." One bite on top of the two strikes -- only this third part is
       * true damage, and it exists only in dragon form.
       */
      {
        calc: 'Calc_Dragon_Form_Damage', type: 'true',
        onlyInForm: 'dragon', onAttack: false, appliesOnHit: true,
      },
    ],
    onHitWhileActive: true,
    propagatesOnHit: true,
    notes: 'In dragon form her attacks also become area damage, which is not modelled.',
  },
});

add('belveth', {
  r: {
    /*
     * "Passive: Attacks deal an additional @FinalOnHitDamage@ true damage,
     * stacking infinitely": each attack on the target adds a stack, and the
     * damage is FinalOnHitDamage a stack; they fall off RPassiveStackDuration
     * after the last. It was one stack's worth on every attack.
     */
    hits: [],
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      const lasts = unit.specNumber('r', 'RPassiveStackDuration', 5);
      return {
        isOnHit: true,
        onHit({ unit: u, target, time }) {
          let s = u.state.counters.get('endlessBanquet');
          // A new pass of the window (the ceiling walks it more than once) or a lapse starts over.
          if (!s || time < s.last || time - s.last > lasts) s = { n: 0, last: time };
          s.n += 1;
          s.last = time;
          u.state.counters.set('endlessBanquet', s);
          const per = u.abilityDamage('r', 'FinalOnHitDamage', { target }) ?? 0;
          return per > 0 ? [damage({ amount: per * s.n, type: 'true', source: 'R Endless Banquet' })] : [];
        },
        onKill: ({ unit: u }) => u.state.counters.delete('endlessBanquet'),
      };
    },
  },
});

add('viego', {
  q: {
    /*
     * "Passive: Viego's Attacks deal an additional @TotalPercentHealthOnHit@
     * current Health physical damage."
     */
    hits: [
      { calc: 'TotalPercentHealthOnHit', type: 'physical', appliesOnHit: true },
      // The stab itself, "@TotalDamage@ physical damage", was not counted at all.
      { calc: 'TotalDamage', type: 'physical', onAttack: false, label: 'Q Blade of the Ruined King (stab)' },
    ],
    onHitWhileActive: true,
    propagatesOnHit: true,
    /*
     * "His first Attack against an enemy he has recently damaged with an
     * Ability hits a second time" for SecondAttackDamage: once per ability,
     * on the next attack. As an extra hit it rode every attack. The ceiling,
     * which does not walk casts against attacks, lets every attack have it.
     */
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return {
        onAbilityCast({ unit: u, ceiling }) { if (!ceiling) u.state.counters.set('viegoSecond', true); },
        onHit({ unit: u, target, ceiling }) {
          if (!ceiling && !u.state.counters.get('viegoSecond')) return [];
          u.state.counters.set('viegoSecond', false);
          const v = u.abilityDamage('q', 'SecondAttackDamage', { target }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'physical', source: 'Q Blade of the Ruined King (second hit)', repeatsOnHit: false })] : [];
        },
      };
    },
  },
});

add('qiyana', {
  w: {
    /** "her Attacks deal an additional @OnHitDamage@ magic damage" while enchanted. */
    hits: [{ calc: 'OnHitDamage', type: 'magic', appliesOnHit: true }],
    /* A timed buff, not a permanent attack playstyle. */
    attackCentric: false,
    onHitWhileActive: true,
    propagatesOnHit: true,
    notes: 'Element-dependent effects beyond the on-hit damage are not modelled.',
  },
});

add('gwen', {
  e: {
    /** "Empowered Attacks gain @OnHitDamage@ magic damage On-Hit" for BuffDuration. */
    hits: [{ calc: 'OnHitDamage', type: 'magic', appliesOnHit: true, onlyInState: 'gwen.e' }],
    /* A timed buff, not a permanent attack playstyle. */
    attackCentric: false,
    onHitWhileActive: true,
    /*
     * The buff runs BuffDuration seconds and its first hit refunds CDRefund of
     * the cooldown, which at high rank brings it back before the buff ends.
     */
    entersState: { name: 'gwen.e', durationFrom: 'BuffDuration', cutCooldowns: { e: 'CDRefund' } },
    propagatesOnHit: true,
    /*
     * The empowered attacks also gain `BonusAttackSpeed` -- 80% at rank 5 --
     * which was not modelled, so the kit's main steroid was missing. The first
     * hit refunds `CDRefund` of the cooldown, so the ability comes back well
     * inside its own buff at high rank and the steroid is up continuously; at
     * rank 1 it is up for four seconds of every eleven. It is applied at the
     * share of the fight it covers.
     */
    effect() {
      return {
        buildOrder: 20,
        onBuild(u) {
          if (!u.isLearned('e')) return;
          const as = u.evaluate('e', 'BonusAttackSpeed', { target: null }) ?? 0;
          const dv = u.spell('e')?.dataValues ?? {};
          const buff = u.atRank(dv.BuffDuration, 'e');
          const refund = u.atRank(dv.CDRefund, 'e');
          if (!(as > 0) || !(buff > 0)) return;
          const cycle = Math.max(buff, u.cooldownOf('e') * (1 - refund));
          u.stats.add('attackSpeedPct', as * Math.min(1, buff / cycle));
        },
      };
    },
  },
});

add('nautilus', {
  e: {
    /*
     * Riptide: three waves, the ones after the first dealing ExtraWavePenalty
     * of the damage to a target already hit. One wave was counted.
     */
    hits: [
      { calc: 'DamageCalc', type: 'magic', label: 'E Riptide' },
      { calc: 'DamageCalc', type: 'magic', instances: 2, scale: 'ExtraWavePenalty', label: 'E Riptide' },
    ],
  },
  w: {
    /** "Nautilus' Attacks deal an additional @DotDamageCalc@ magic damage" while shielded. */
    hits: [{ calc: 'DotDamageCalc', type: 'magic', appliesOnHit: true, onlyInState: 'nautilus.w' }],
    /* A timed buff, not a permanent attack playstyle. */
    attackCentric: false,
    onHitWhileActive: true,
    entersState: { name: 'nautilus.w', durationFrom: 'ShieldDuration' },
    /** UNCONFIRMED: whether a bolt carries Titan's Wrath is unverified. */
    propagatesOnHit: false,
  },
});

add('fizz', {
  w: {
    /*
     * Active: the next attack deals ActiveDamage, and for OnHitBuffDuration
     * after it his attacks deal OnHitBuffDamage. ActiveDamage was appended as
     * an extra hit on a slot that rides every attack, so every attack dealt
     * it; the empowered window was not modelled at all.
     */
    hits: [
      { calc: 'ActiveDamage', type: 'magic', onAttack: false, label: 'W Seastone Trident (active)' },
      { calc: 'OnHitBuffDamage', type: 'magic', onlyInState: 'fizz.w', label: 'W Seastone Trident' },
    ],
    onHitWhileActive: true,
    entersState: { name: 'fizz.w', durationFrom: 'OnHitBuffDuration' },
    /** UNCONFIRMED: a bleed applied by a bolt is unverified. */
    propagatesOnHit: false,
    /*
     * Passive: "Fizz's Attacks cause his enemies to bleed, dealing @DoTDamage@
     * magic damage over @BleedDuration@ seconds." It refreshes rather than
     * stacking, so attacking keeps one bleed ticking: DoTTicksPerSecond ticks
     * a second, each a share of DoTDamage, while an attack is within
     * BleedDuration. It was the full DoTDamage on every attack.
     */
    effect(unit) {
      if (!unit.isLearned('w')) return null;
      const lasts = unit.specNumber('w', 'BleedDuration', 3);
      const perSecond = unit.specNumber('w', 'DoTTicksPerSecond', 2);
      const every = 1 / perSecond;
      return {
        onHit({ unit: u, time, ceiling }) {
          if (!ceiling) u.state.counters.set('fizzBleedUntil', time + lasts);
        },
        tick({ unit: u, target, time, ceiling }) {
          // The ceiling walks ticks apart from attacks, so it keeps the bleed up throughout.
          if (!ceiling && time > (u.state.counters.get('fizzBleedUntil') ?? -Infinity)) return [];
          const next = u.state.counters.get('fizzBleedTick') ?? every;
          if (time + 1e-9 < next) return [];
          u.state.counters.set('fizzBleedTick', next + every);
          const total = u.abilityDamage('w', 'DoTDamage', { target });
          return total > 0 ? [damage({ amount: total / (lasts * perSecond), type: 'magic', source: 'W Seastone Trident (bleed)' })] : [];
        },
      };
    },
  },
});

add('neeko', {
  w: {
    /** "Every 3rd Attack deals an additional @PassiveBonusDamageCalc@ magic damage." */
    hits: [{ calc: 'PassiveBonusDamageCalc', type: 'magic', appliesOnHit: true }],
    everyNthAttack: 3,
  },
});

add('sett', {
  q: {
    /** "Sett's next two Attacks deal an additional @BaseDamage@ plus @MaxHealthDamageCalc@..." */
    hits: [
      { dataValue: 'BaseDamage', type: 'physical', typeSource: 'stated', instances: 2, label: 'Q Knuckle Down' },
      { calc: 'MaxHealthDamageCalc', type: 'physical', instances: 2, appliesOnHit: true, label: 'Q Knuckle Down' },
    ],
    empowersNextAttack: true,
  },
});

add('kayle', {
  e: {
    /*
     * "Passive: Attacks deal an additional @EPassiveTotalDamage@ magic damage."
     * Starfire Spellblade is the whole reason a Kayle buys ability power, and
     * it was landing once per cast instead of once per attack.
     */
    hits: [{ calc: 'EPassiveTotalDamage', type: 'magic', appliesOnHit: true }],
    onHitWhileActive: true,
    propagatesOnHit: true,
    notes: 'The active adds a ranged missing-health hit that is not modelled.',
  },
});

add('teemo', {
  e: {
    /*
     * "Attacks apply poison On-Hit, dealing @ImpactCalculatedDamage@ plus
     * @TotalDotDamage@ over @PoisonDuration@ seconds." Both halves ride every
     * attack; the poison refreshes rather than stacking, so the damage over
     * time is counted once per attack at its published total.
     */
    hits: [
      { calc: 'ImpactCalculatedDamage', type: 'magic', appliesOnHit: true },
      { calc: 'TotalDotDamage', type: 'magic' },
    ],
    onHitWhileActive: true,
    propagatesOnHit: true,
    notes: 'PoisonDuration is 4s at every rank; TotalDotDamage is the full tick total.',
  },
});

add('twistedfate', {
  e: {
    /** "every 4th Attack deals an additional @BonusDamage@ magic damage". */
    hits: [{ calc: 'BonusDamage', type: 'magic', appliesOnHit: true }],
    everyNthAttack: 4,
    notes: 'Stacked Deck also grants attack speed, which the stat block carries.',
  },
});

add('xinzhao', {
  q: {
    /*
     * "Xin Zhao's next 3 Attacks deal an additional @BonusDamage@ physical
     * damage." Three attacks per cast, not one.
     */
    hits: [{ calc: 'BonusDamage', type: 'physical', instances: 3, appliesOnHit: true }],
    empowersNextAttack: true,
    notes: 'Three Talon Strike empowers three attacks and refunds cooldowns.',
  },
});

add('shaco', {
  q: {
    /*
     * "Shaco's next Attack while Invisible deals an additional @TotalDamage@
     * physical damage. If striking from behind, this Attack critically strikes."
     */
    hits: [{ calc: 'TotalDamage', type: 'physical', appliesOnHit: true, canCrit: true }],
    empowersNextAttack: true,
    notes: 'Deceive empowers a single attack out of stealth.',
  },
});

add('cassiopeia', {
  e: {
    // Twin Fang deals its base and, against a poisoned target, the bonus on top; not one or the other.
    hits: [
      { calc: 'BasicDamage', type: 'magic', label: 'E Twin Fang' },
      { calc: 'BonusPoisonedDamage', type: 'magic', label: 'E Twin Fang' },
    ],
  },
  w: {
    /*
     * "@DamagePerSecond@ magic damage per second" for `CloudDuration`, five
     * seconds at every rank. Counted once, Miasma was a fifth of itself.
     */
    hits: [{ calc: 'DamagePerSecond', type: 'magic', instances: 5 }],
    notes: 'CloudDuration is 5s at every rank.',
  },
});

add('ahri', {
  r: {
    /*
     * Spirit Rush "can be Recast up to 2 more times": RMaxCasts dashes, each
     * firing its bolts, RDashCooldown apart. One dash was counted.
     */
    hits: [{ calc: 'RCalculatedDamage', type: 'magic', instances: 'RMaxCasts' }],
  },
  q: {
    /*
     * "dealing @TotalDamage@ magic damage on the way out and @TotalDamage@
     * true damage on the way back" -- two hits from one cast, and the return
     * half is true damage. The derived path takes the first calculation once,
     * so half of Orb of Deception went uncounted and the half that was counted
     * was mistyped as resistible.
     */
    hits: [
      { calc: 'TotalDamage', type: 'magic' },
      { calc: 'TotalDamage', type: 'true' },
    ],
    notes: 'Orb hits on the way out and again on the way back, the return as true damage.',
  },
  w: {
    /*
     * Three fox-fires, the first at `SingleFireDamage` and the rest at
     * `MultiFireDamage`. Against one target all three land on them, which is
     * exactly what a single-target ceiling should count.
     */
    hits: [
      { calc: 'SingleFireDamage', type: 'magic' },
      { calc: 'MultiFireDamage', type: 'magic', instances: 2 },
    ],
    notes: 'Riot publishes both magnitudes; beyond the first fire they are reduced.',
  },
});

add('morgana', {
  w: {
    /*
     * `TotalMinDamage` is damage *per second*, and the field burns for
     * `WDuration` seconds -- 5 at every rank. Three ticks of the minimum
     * counted 210 of a cast worth 350 at its floor, which is most of why a
     * champion whose kit is 76% magic was still being recommended an attack
     * damage build.
     *
     * It also scales the whole way to `TotalMaxDamage` on the target's missing
     * health, which the data publishes as `MissingHealthAmpPercent: 1`, so the
     * interpolation is declared rather than left at the floor.
     */
    hits: [{
      calc: 'TotalMinDamage', maxCalc: 'TotalMaxDamage', lerpBy: 'missingHealth',
      type: 'magic', instances: 5,
    }],
    notes: 'Tormented Shadow deals TotalMinDamage per second for WDuration ' +
           'seconds, scaling to TotalMaxDamage on missing health.',
  },
});

add('naafiri', {
  e: {
    hits: [
      { calc: 'TotalDamageFirstSlash', type: 'physical' },
      { calc: 'TotalDamageSecondSlash', type: 'physical' },
    ],
    notes: 'Eviscerate lands both the dash and the explosion on the same target.',
  },
});

add('aurora', {
  q: {
    /*
     * Twofold Hex: the bolt deals Damage and curses; the recast draws it back
     * for the same base, up to Q2DamageMax against a low target. Only the
     * recast was counted.
     */
    hits: [
      { calc: 'Damage', type: 'magic', label: 'Q Twofold Hex' },
      { calc: '{f7c018c7}', type: 'magic', alternatives: ['Q2DamageMax'], delay: 1, label: 'Q Twofold Hex (recast)' },
    ],
  },
});

add('ambessa', {
  q: {
    /*
     * Cunning Sweep, then the Sundering Slam it readies: each a flat part and
     * a maximum-health part. One of the four was counted, as alternatives.
     */
    hits: [
      { calc: 'Calc_Damage_1_Max', type: 'physical', label: 'Q Cunning Sweep' },
      { calc: 'Calc_Damage_1_Percent_Max', type: 'physical', label: 'Q Cunning Sweep' },
      { calc: 'Calc_Damage_2_Max', type: 'physical', label: 'Q Sundering Slam' },
      { calc: 'Calc_Damage_2_Percent_Max', type: 'physical', label: 'Q Sundering Slam' },
    ],
  },
});

/* Resistance shreds the tooltips state, on the windows their casts open. */
add('kayle', {
  q: {
    /* Radiant Blast removes ShredPercent% armour and magic resist for ShredDuration. */
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    entersState: { name: 'kayle.q', durationFrom: 'ShredDuration' },
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return shredWindow({
        state: 'kayle.q', field: ['armorShred', 'mrShred'],
        amount: unit.specNumber('q', 'ShredPercent', 0) / 100,
        duration: unit.specNumber('q', 'ShredDuration', 4),
      });
    },
  },
});
add('kogmaw', {
  q: {
    /* Caustic Spittle shreds ShredAmount% armour and magic resist for ShredDuration. */
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    entersState: { name: 'kogmaw.q', durationFrom: 'ShredDuration' },
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return shredWindow({
        state: 'kogmaw.q', field: ['armorShred', 'mrShred'],
        amount: unit.specNumber('q', 'ShredAmount', 0) / 100,
        duration: unit.specNumber('q', 'ShredDuration', 4),
      });
    },
  },
});
add('jarvaniv', {
  q: {
    /* Dragon Strike removes BaseARShred of the target's armour for Effect3Amount seconds. */
    hits: [{ calc: 'TotalDamage', type: 'physical' }],
    entersState: { name: 'jarvaniv.q', durationFrom: 'Effect3Amount' },
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return shredWindow({
        state: 'jarvaniv.q', field: 'armorShred',
        amount: unit.specNumber('q', 'BaseARShred', 0),
        duration: unit.specNumber('q', 'Effect3Amount', 3),
      });
    },
  },
});
add('briar', {
  q: {
    /* Head Rush reduces ShredPercent armour and magic resist for ShredDuration. */
    hits: [{ calc: 'TotalDamage', type: 'physical' }],
    entersState: { name: 'briar.q', durationFrom: 'ShredDuration' },
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return shredWindow({
        state: 'briar.q', field: ['armorShred', 'mrShred'],
        amount: unit.specNumber('q', 'ShredPercent', 0),
        duration: unit.specNumber('q', 'ShredDuration', 5),
      });
    },
  },
});
add('karthus', {
  w: {
    /*
     * Wall of Pain: enemies passing through lose MagicResistShred% magic
     * resist for DebuffDuration. It had no spec, so it was never cast.
     */
    hits: [],
    entersState: { name: 'karthus.w', durationFrom: 'DebuffDuration' },
    effect(unit) {
      if (!unit.isLearned('w')) return null;
      return shredWindow({
        state: 'karthus.w', field: 'mrShred',
        amount: unit.specNumber('w', 'MagicResistShred', 0) / 100,
        duration: unit.specNumber('w', 'DebuffDuration', 5),
      });
    },
  },
});

/* Hits the tooltips count more than once. */
add('karma', {
  w: {
    /* Focused Resolve: InitialDamage on the tether, and "again" when it holds for TetherDuration. */
    hits: [
      { calc: 'InitialDamage', type: 'magic', label: 'W Focused Resolve' },
      { calc: 'InitialDamage', type: 'magic', delay: { dataValue: 'TetherDuration' }, label: 'W Focused Resolve' },
    ],
  },
});
add('kled', {
  e: {
    /* Jousting: the recast dashes "back through the same target". */
    hits: [{ calc: 'TotalDamage', type: 'physical', instances: 2 }],
  },
});
add('nami', {
  e: {
    /*
     * Tidecaller's Blessing on herself empowers her next HitCount attacks and
     * abilities; one was counted.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic', instances: 'HitCount' }],
  },
});
add('annie', {
  r: {
    /*
     * Tibbers lands InitialBurstDamage, then burns nearby enemies for
     * TibbersAuraDamage each second of his TibbersLifetime; the burn was
     * missing. His own attacks are not modelled.
     */
    hits: [
      { calc: 'InitialBurstDamage', type: 'magic' },
      { calc: 'TibbersAuraDamage', type: 'magic', perSecondFor: 45, label: 'R Summon: Tibbers (burn)' },
    ],
  },
});

add('kogmaw', {
  r: {
    /*
     * Living Artillery rises with missing health, doubling (MaxDamageCalc)
     * below 40%. Only the minimum was counted.
     */
    hits: [{ calc: 'BaseDamageCalc', maxCalc: 'MaxDamageCalc', lerpBy: 'missingHealth', type: 'magic' }],
  },
});
add('leesin', {
  p: {
    /*
     * Flurry: after each ability, his next two attacks gain PassiveAS% attack
     * speed. It was not modelled. The ceiling, which casts on cooldown
     * throughout, has it on every attack.
     */
    hits: [],
    effect(unit) {
      const as = unit.specNumber('p', 'PassiveAS', 40) / 100;
      return {
        onAbilityCast({ unit: u, ceiling }) { if (!ceiling) u.state.counters.set('flurry', 2); },
        onHit({ unit: u, ceiling }) {
          if (!ceiling) u.state.counters.set('flurry', Math.max(0, (u.state.counters.get('flurry') ?? 0) - 1));
          return [];
        },
        attackSpeedBonusPct: ({ unit: u, ceiling }) => (ceiling || (u.state.counters.get('flurry') ?? 0) > 0 ? as : 0),
      };
    },
  },
});

/* Cooldowns a landed cast refunds, which were never applied. */
add('fiora', { q: { derivesDamage: true, refundOnHit: { share: 'CDRefundPercent' } } });
add('gragas', { e: { derivesDamage: true, refundOnHit: { share: 'CooldownRefund' } } });
// Mystic Shot also takes CDRefund off the other abilities; only its own is counted.
add('ezreal', { q: { derivesDamage: true, refundOnHit: { seconds: 'CDRefund' } } });

add('karma', {
  r: {
    /* Mantra-empowered Inner Flame deals its impact bonus and then the field; they are not alternatives. */
    hits: [
      { calc: 'RQImpactDamage', type: 'magic', label: 'R Mantra' },
      { calc: 'RQFieldDamage', type: 'magic', label: 'R Mantra' },
    ],
  },
});
add('corki', {
  r: {
    /*
     * Every third missile is the Big One, RBigOneMultiplier (2) times the
     * damage: (1 + 1 + 2) / 3 small missiles a missile on average. As an
     * alternative the ceiling took a Big One every time and the simulation
     * never did.
     */
    hits: [{ calc: 'RSmallMissileDamage', type: 'physical', scale: 4 / 3 }],
  },
});

add('nasus', {
  q: {
    /*
     * Siphoning Strike is his next attack, dealing BonusDamage on top of it
     * (TotalDamage is the whole attack, attack damage included). Landing
     * TotalDamage beside the attack counted his attack damage twice. The
     * stacks it gains from kills are not modelled.
     */
    hits: [{ dataValue: 'BonusDamage', type: 'physical', typeSource: 'stated', appliesOnHit: true, label: 'Q Siphoning Strike' }],
    empowersNextAttack: true,
    resetsAttack: true,
  },
});
add('kassadin', {
  r: {
    /*
     * Each Riftwalk within RStackDuration of the last adds BonusDamage per
     * stack, up to MaxStacks. One stack was added to every cast, however many
     * had built; the ceiling takes them full.
     */
    hits: [{ calc: 'BaseDamage', type: 'magic' }],
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      const lasts = unit.specNumber('r', 'RStackDuration', 15);
      const max = unit.specNumber('r', 'MaxStacks', 4);
      return {
        onAbilityHit({ unit: u, target, time, source, ceiling }) {
          if (source !== 'R Riftwalk') return [];
          let s = u.state.counters.get('riftwalk');
          if (!s || time < s.last || time - s.last > lasts) s = { n: 0, last: time };
          const stacks = ceiling ? max : Math.min(max, s.n);
          s.n += 1;
          s.last = time;
          u.state.counters.set('riftwalk', s);
          const per = u.abilityDamage('r', 'BonusDamage', { target }) ?? 0;
          return stacks > 0 && per > 0 ? [damage({ amount: per * stacks, type: 'magic', source: 'R Riftwalk (stacks)', repeatsOnHit: false })] : [];
        },
      };
    },
  },
});

add('leblanc', {
  r: {
    /*
     * Mimic repeats one ability: a Sigil's apply and consume, or Ethereal
     * Chains' shackle and root, in pairs. Any first half was allowed beside
     * the Sigil's consume, so the ceiling paired Distortion with it.
     */
    hits: [
      { calc: 'RQ1Damage', type: 'magic', alternatives: ['RE1Damage'], label: 'R Mimic' },
      { calc: 'RQ2Damage', type: 'magic', alternatives: ['RE2Damage'], label: 'R Mimic' },
    ],
  },
});
add('jax', {
  e: {
    /*
     * Counter Strike releases after DodgeDuration: TotalDamage plus
     * PercentHealthDamage% max health, both rising to MaxDamage and
     * MaxPercentHealthDamage with dodged attacks. The minimum flat half was
     * paired with the maximum health half, and landed at the cast.
     */
    hits: [
      { calc: 'TotalDamage', type: 'magic', alternatives: ['MaxDamage'], delay: { dataValue: 'DodgeDuration' }, label: 'E Counter Strike' },
      { dataValue: 'PercentHealthDamage', type: 'magic', delay: { dataValue: 'DodgeDuration' }, label: 'E Counter Strike' },
    ],
  },
});
add('irelia', {
  // Bladesurge applies on-hit effects; its reset on Unsteady targets is not modelled.
  q: { hits: [{ calc: 'ChampionDamage', type: 'physical', appliesOnHit: true }] },
});

add('mel', {
  // Rebuttal reflects enemy projectiles; against a target dummy it deals nothing.
  w: { hits: [], notes: 'Reflected projectiles deal a share of their own damage.' },
  r: {
    /*
     * Golden Eclipse: UltFlatDamage plus UltStackDamage per Overwhelm stack on
     * the target, read from her passive as it lands.
     */
    hits: [{ calc: 'UltFlatDamage', type: 'magic', label: 'R Golden Eclipse' }],
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      return {
        onAbilityHit({ unit: u, target, time, source }) {
          if (source !== 'R Golden Eclipse') return [];
          const s = u.state.counters.get('overwhelm');
          const n = s && time >= s.last && time - s.last <= u.specNumber('p', 'OverwhelmDuration', 5) ? s.n : 0;
          const per = u.abilityDamage('r', 'UltStackDamage', { target }) ?? 0;
          return n > 0 && per > 0 ? [damage({ amount: per * n, type: 'magic', source: 'R Golden Eclipse (stacks)', repeatsOnHit: false })] : [];
        },
      };
    },
  },
});

add('olaf', {
  q: {
    /* Undertow: champions hit lose ShredAmount armour for DebuffDuration. */
    hits: [{ calc: 'TotalDamage', type: 'physical' }],
    entersState: { name: 'olaf.q', durationFrom: 'DebuffDuration' },
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return shredWindow({
        state: 'olaf.q', field: 'armorShred',
        amount: unit.specNumber('q', 'ShredAmount', 0), duration: unit.specNumber('q', 'DebuffDuration', 4),
      });
    },
  },
  e: {
    /* "Attacks lower the Cooldown of this Ability by 1 second" (ChampionRefresh). */
    hits: [{ calc: 'TotalDamage', type: 'true' }],
    refundOnHit: { perAttack: 'ChampionRefresh' },
  },
});
add('monkeyking', {
  q: {
    /* Crushing Blow's attack also removes ArmorShredPercent armour for ShredDuration. */
    hits: [{ calc: 'BonusDamageTT', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
    entersState: { name: 'monkeyking.q', durationFrom: 'ShredDuration' },
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      return shredWindow({
        state: 'monkeyking.q', field: 'armorShred',
        amount: unit.specNumber('q', 'ArmorShredPercent', 0), duration: unit.specNumber('q', 'ShredDuration', 3),
      });
    },
  },
  r: {
    /* Cyclone "can be cast a second time within @RecastWindow@ seconds": two spins a cooldown. */
    hits: [
      { calc: 'TotalDamageTT', type: 'physical', instances: 2, label: 'R Cyclone' },
      { calc: 'PercentHPDamageTT', type: 'physical', instances: 2, label: 'R Cyclone' },
    ],
  },
});
add('morgana', {
  r: {
    /* Soul Shackles: TotalDamage, and "an additional @TotalDamage@" after ChainDuration. */
    hits: [
      { calc: 'TotalDamage', type: 'magic', label: 'R Soul Shackles' },
      { calc: 'TotalDamage', type: 'magic', delay: { dataValue: 'ChainDuration' }, label: 'R Soul Shackles' },
    ],
  },
});

add('qiyana', {
  r: {
    /* Supreme Display of Talent: "@Damage@ plus @MissingHealthDamageRock@ max Health" -- both, not either. */
    hits: [
      { calc: 'Damage', type: 'physical', label: 'R Supreme Display of Talent' },
      { calc: 'MissingHealthDamageRock', type: 'physical', label: 'R Supreme Display of Talent' },
    ],
  },
});
add('pyke', {
  r: {
    /*
     * Death From Below executes a champion below RDamage health; above it,
     * ReducedDamageFinal. The execute was not modelled.
     */
    hits: [{ calc: 'ReducedDamageFinal', type: 'physical', label: 'R Death From Below' }],
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      return {
        onAbilityHit({ unit: u, target, source }) {
          if (source !== 'R Death From Below' || target?.immortal) return [];
          const threshold = u.evaluate('r', 'RDamage', { target: null }) ?? 0;
          const hp = target?.currentHealth ?? Infinity;
          return hp > 0 && hp <= threshold
            ? [damage({ amount: hp, type: 'true', source: 'R Death From Below (execute)', repeatsOnHit: false })] : [];
        },
      };
    },
  },
});

add('sejuani', {
  e: {
    /*
     * Permafrost stuns a target carrying MaxStacks stacks, which attacks
     * apply, and a champion only once every PerChampionCD. Its 1.5 second
     * cooldown was read as the rate: seven stuns in ten seconds.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    stackedByAttacks: 'MaxStacks',
    cooldownFloor: 'PerChampionCD',
  },
});
add('ryze', {
  e: {
    // Spell Flux marks the target for DebuffDuration; Overload consumes it.
    hits: [{ calc: 'EDamageCalc', type: 'magic' }],
    entersState: { name: 'ryze.flux', durationFrom: 'DebuffDuration' },
  },
  q: {
    /*
     * Overload on a Flux target deals DamageAmp% more, raised to Realm Warp's
     * OverloadDamageBonus% once it has a point. E then Q is his rotation, and
     * the bonus was never applied.
     */
    hits: [{ calc: 'QDamageCalc', type: 'magic', label: 'Q Overload' }],
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      const amp = (unit.isLearned('r') ? unit.specNumber('r', 'OverloadDamageBonus', 0) : unit.specNumber('q', 'DamageAmp', 0)) / 100;
      return {
        amps: ({ unit: u, time = 0, source }) => (source === 'Q Overload' && stateActive(u, 'ryze.flux', time) ? [amp] : []),
      };
    },
  },
});

add('quinn', {
  r: {
    /*
     * Behind Enemy Lines is a two second channel to roam; its Skystrike deals
     * Damage as it ends. On a three second cooldown it was recast all fight,
     * channelling eight seconds of ten. Once a fight.
     */
    hits: [{ calc: 'Damage', type: 'physical' }],
    castLimit: 1,
  },
});

add('senna', {
  q: {
    /* "Attacks reduce this Ability's Cooldown by @CDReductionOnHit@ second." */
    hits: [{ calc: 'TotalDamage', type: 'physical' }],
    refundOnHit: { perAttack: 'CDReductionOnHit' },
  },
});
add('sion', {
  e: {
    /* Roar of the Slayer removes ArmorShred% armour for ArmorShredDuration. */
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    entersState: { name: 'sion.e', durationFrom: 'ArmorShredDuration' },
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      return shredWindow({
        state: 'sion.e', field: 'armorShred',
        amount: unit.specNumber('e', 'ArmorShred', 0) / 100, duration: unit.specNumber('e', 'ArmorShredDuration', 4),
      });
    },
  },
});
add('sivir', {
  w: {
    /*
     * Ricochet: attack speed for BuffDuration (`content/steroids.js`), and
     * attacks bounce to up to MaxBounces *other* enemies for BounceDamage.
     * The bounces were landing on the attacked enemy, which never takes them.
     */
    hits: [],
    effect(unit) {
      if (!unit.isLearned('w')) return null;
      const bounces = unit.specNumber('w', 'MaxBounces', 0);
      return {
        onHit({ unit: u, target, time }) {
          if (!stateActive(u, 'steroid:w', time, { attack: true })) return [];
          const per = u.abilityDamage('w', 'BounceDamage', { target }) ?? 0;
          return per > 0 && bounces > 0
            ? [damage({ amount: per, type: 'physical', source: 'W Ricochet', extraTargetsOnly: true })] : [];
        },
      };
    },
  },
});

add('taliyah', {
  q: {
    /*
     * Threaded Volley's five rocks all strike one target, the four after the
     * first ExtraMissileReducedDamagePercent% weaker: MaxDamageTooltip. One
     * rock was counted.
     */
    hits: [{ calc: 'MaxDamageTooltip', type: 'magic' }],
  },
});
add('soraka', {
  e: {
    /* Equinox deals TotalDamage, and TotalDamage again when the zone ends RootDelay later. */
    hits: [
      { calc: 'TotalDamage', type: 'magic', label: 'E Equinox' },
      { calc: 'TotalDamage', type: 'magic', delay: { dataValue: 'RootDelay' }, label: 'E Equinox' },
    ],
  },
});
add('talon', {
  r: {
    /* Shadow Assault's blades deal Damage going out "and again" returning. */
    hits: [{ calc: 'Damage', type: 'physical', instances: 2 }],
  },
});

add('urgot', {
  w: {
    /*
     * Purge fires WAttacksPerSecond shots a second for four seconds (a toggle
     * at the last ranks), each DamagePerShot. One shot was counted.
     */
    hits: [{ calc: 'DamagePerShot', type: 'physical', perSecondFor: 4, scale: 'WAttacksPerSecond' }],
  },
});
add('trundle', {
  r: {
    /*
     * Subjugate steals ArmorMRShred of the target's armour and magic resist,
     * half at once and the rest over the drain, held for ShredDuration. It was
     * not modelled; taken in full from halfway through the drain.
     */
    hits: [{ calc: 'TotalPercentHPDamage', type: 'magic' }],
    entersState: { name: 'trundle.r', durationFrom: 'ShredDuration' },
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      const drain = unit.specNumber('r', 'DurationOfDrainForTooltip', 4);
      return shredWindow({
        state: 'trundle.r', field: ['armorShred', 'mrShred'], delay: drain / 2,
        amount: unit.specNumber('r', 'ArmorMRShred', 0),
        duration: unit.specNumber('r', 'ShredDuration', 8) - drain / 2,
      });
    },
  },
});

add('vi', {
  w: {
    /*
     * Denting Blows: every third attack on the target deals
     * TotalDamageTooltip, removes ShredAmount% armour and grants AttackSpeed%
     * attack speed for SharedBuffsDuration. It landed once a cast, and
     * neither the shred nor the attack speed existed.
     */
    hits: [{ calc: 'TotalDamageTooltip', type: 'physical', appliesOnHit: true }],
    everyNthAttack: 3,
    propagatesOnHit: false,
    effect(unit) {
      if (!unit.isLearned('w')) return null;
      const lasts = unit.specNumber('w', 'SharedBuffsDuration', 4);
      const shred = unit.specNumber('w', 'ShredAmount', 0) / 100;
      const as = unit.specNumber('w', 'AttackSpeed', 0) / 100;
      const live = (u, time, ceiling) => ceiling
        || (time >= (u.state.counters.get('dentingFrom') ?? Infinity) && time <= (u.state.counters.get('dentingFrom') ?? -Infinity) + lasts);
      return {
        onHit({ unit: u, time, ceiling }) {
          if (ceiling) return [];
          const n = (u.state.counters.get('dentingHits') ?? 0) + 1;
          u.state.counters.set('dentingHits', n);
          if (n % 3 === 0) u.state.counters.set('dentingFrom', time);
          return [];
        },
        amps({ unit: u, target, time = 0, ceiling }) {
          if (target) target.armorShred = live(u, time, ceiling) ? shred : 0;
          return [];
        },
        attackSpeedBonusPct: ({ unit: u, time, ceiling }) => (live(u, time, ceiling) ? as : 0),
        onKill: ({ unit: u }) => { u.state.counters.delete('dentingHits'); u.state.counters.delete('dentingFrom'); },
      };
    },
  },
});

add('xayah', {
  q: {
    /* Double Daggers: "two daggers, dealing @TotalDamage@ physical damage each". One was counted. */
    hits: [{ calc: 'TotalDamage', type: 'physical', instances: 2 }],
  },
  w: {
    /*
     * Deadly Plumage: attack speed (`content/steroids.js`), and while it runs
     * each attack fires a second blade for BonusDamagePercent% of its damage.
     * The blade was missing.
     */
    hits: [],
    effect(unit) {
      if (!unit.isLearned('w')) return null;
      const pct = unit.specNumber('w', 'BonusDamagePercent', 0) / 100;
      return {
        onHit({ unit: u, time }) {
          if (!stateActive(u, 'steroid:w', time, { attack: true })) return [];
          const v = u.autoAttackDamage({ time }) * pct;
          return v > 0 ? [damage({ amount: v, type: 'physical', canCrit: true, source: 'W Deadly Plumage (blade)', repeatsOnHit: false })] : [];
        },
      };
    },
  },
});
add('yone', {
  e: {
    /*
     * Soul Unbound: when the spirit form ends after ReturnTimer, Yone repeats
     * DeathmarkBase plus DeathmarkPercent of the damage he dealt the champion
     * meanwhile. It was not modelled. The repeat is carried as an amplifier on
     * his damage during the form, as Zed's Death Mark is.
     */
    hits: [{ calc: '{df232269}', type: 'physical', delay: { dataValue: 'ReturnTimer' }, label: 'E Soul Unbound' }],
    entersState: { name: 'yone.e', durationFrom: 'ReturnTimer' },
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      const pct = unit.specNumber('e', 'DeathmarkPercent', 0);
      return {
        amps: ({ unit: u, time = 0, source }) => (source !== 'E Soul Unbound' && stateActive(u, 'yone.e', time) ? [pct] : []),
      };
    },
  },
});
add('yorick', {
  e: {
    /* Mourning Mist marks for MarkDuration, and marked enemies "suffer @ArmorShred*100@% reduced Armor". */
    hits: [{ calc: 'Calc_HealthDamage', type: 'magic' }],
    entersState: { name: 'yorick.e', durationFrom: 'MarkDuration' },
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      return shredWindow({
        state: 'yorick.e', field: 'armorShred',
        amount: unit.specNumber('e', 'ArmorShred', 0), duration: unit.specNumber('e', 'MarkDuration', 4),
      });
    },
  },
});

add('zeri', {
  q: {
    /*
     * Burst Fire "is treated as an Attack": its cooldown is her attack timer,
     * and it is what she fires -- ActiveDamageThatCanCrit across seven rounds.
     * Read as a spell with no cooldown it was cast once a fight and the rest
     * of her attacks were plain attack damage. Attack speed past
     * AttackSpeedCap turns into ExcessAttackSpeedToADMult attack damage per
     * percent.
     */
    hits: [],
    attackFrom: { hits: [{ calc: 'ActiveDamageThatCanCrit' }] },
    effect(unit) {
      const mult = unit.specNumber('q', 'ExcessAttackSpeedToADMult', 0);
      const cap = unit.specNumber('q', 'AttackSpeedCap', 1.5);
      return {
        // After every attack speed source.
        buildOrder: 30,
        onBuild(u) {
          const uncapped = u.stats.attackSpeedWith(0, { cap: Infinity });
          const ratio = u.stats.base.attackSpeedRatio || u.stats.base.attackSpeed;
          const excessPct = Math.max(0, uncapped - cap) / ratio * 100;
          if (excessPct > 0 && mult > 0) u.stats.add('attackDamage', excessPct * mult);
        },
      };
    },
  },
});

add('jhin', {
  r: {
    /*
     * Curtain Call: four shots, each from DamageCalc up to MaxIncreaseCalc with
     * the target's missing health; "the fourth shot critically strikes for
     * @FourthShotMultiplier*100@%". All four were rolled on crit chance at
     * the base figure.
     */
    hits: [
      { calc: 'DamageCalc', maxCalc: 'MaxIncreaseCalc', lerpBy: 'missingHealth', type: 'physical', instances: 3, label: 'R Curtain Call' },
      { calc: 'DamageCalc', maxCalc: 'MaxIncreaseCalc', lerpBy: 'missingHealth', type: 'physical', scale: 'FourthShotMultiplier', label: 'R Curtain Call' },
    ],
  },
});
add('ambessa', {
  e: {
    /*
     * Lacerate: "Initiating Drakehound's Step from this Ability will trigger
     * an additional strike" -- her combos dash out of it, so two strikes.
     */
    hits: [{ calc: 'Calc_Damage_Flat', type: 'physical', instances: 2 }],
  },
});

export const MULTICALC_SPECS = SPECS;
