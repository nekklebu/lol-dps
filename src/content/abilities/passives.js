import { defineAbilities, damage } from '../schema.js';

/**
 * Champion passive specs.
 *
 * Passives are the one part of a champion's kit Riot ships as plain prose: no
 * `@Calculation@` placeholders, no damage-type markup, and no percentage basis.
 * So unlike Q/W/E/R, each one needs the calculation name, the damage type, the
 * trigger cadence and (where relevant) the percentage basis supplied by hand.
 *
 * Every hit records `typeSource`:
 *   'stated'   - Riot's own passive text names the damage type outright
 *   'inferred' - supplied from game knowledge; `lol-dps audit` lists these so
 *                they can be spot-checked rather than trusted silently
 *
 * A passive with no damage component gets an explicit empty `hits: []` plus a
 * note. That is a real spec, not an omission: it tells the engine the passive
 * contributes no damage, which is strictly better than leaving the derived
 * fallback to pick whatever calculation happens to come first.
 */

const SPECS = [];
const add = (champion, abilities) => { SPECS.push(defineAbilities({ champion, abilities })); };

/** Shorthand for a passive that contributes no damage. */
const noDamage = (note) => ({ hits: [], notes: note });

/* ══════════════════════════════════════════════════════ damage passives */

add('aatrox', {
  p: {
    /**
     * Deathbringer Stance periodically empowers the next attack. PDamage
     * evaluates to 0.10 with `mDisplayAsPercent`, i.e. 10% of the target's
     * maximum health -- the basis cannot be derived because passives carry no
     * tooltip markup, so it is declared here.
     */
    hits: [{
      calc: 'PDamage', type: 'magic', typeSource: 'stated', percentOf: 'maxHealth',
    }],
    /*
     * Periodically, on Riot's own `PCooldown` (22 seconds falling to 10 by
     * level), each attack or ability hit taking `PChargeRate` seconds off it.
     * Declared as `empowersNextAttack`, which the simulation never reads on a
     * passive, so it never landed there.
     */
    everyNthAttack: 1,
    procGate: { cooldown: 'PCooldown', refundPerHit: 'PChargeRate' },
    propagatesOnHit: false,
    notes: 'Also heals Aatrox for a share of the damage dealt.',
  },
});

add('akali', {
  p: {
    hits: [{ calc: 'Damage', type: 'magic', typeSource: 'inferred' }],
    /*
     * Assassin's Mark: a damaging spell draws a ring; leaving it empowers the
     * next attack. Stepping out takes a moment the model does not charge.
     */
    armedByCasts: {},
    propagatesOnHit: false,
  },
});

add('akshan', {
  p: {
    /*
     * Dirty Fighting: "When Akshan Attacks, he fires an additional Attack for
     * reduced damage" -- SecondAutoDamage, which the note said was covered and
     * nothing read. The shot crits and applies on-hit. Every three hits deal
     * PassiveProcDamage, magic (it carries an AP ratio); both shots count
     * toward the three, so it lands about every other attack.
     */
    hits: [
      { calc: 'SecondAutoDamage', type: 'physical', typeSource: 'stated', canCrit: true, appliesOnHit: true, label: 'P Dirty Fighting (second shot)' },
    ],
    onHitWhileActive: true,
    propagatesOnHit: false,
    effect(unit) {
      let hits = 0;
      return {
        onHit({ unit: u, target, ceiling }) {
          // Both shots of an attack apply a stack.
          hits += 2;
          if (hits < 3) return [];
          hits -= 3;
          const v = u.abilityDamage('p', 'PassiveProcDamage', { target });
          return v > 0 ? [damage({ amount: v, type: 'magic', source: 'P Dirty Fighting', repeatsOnHit: false })] : [];
        },
        onKill: () => { hits = 0; },
      };
    },
  },
});

add('akshan', {
  q: {
    // Avengerang hits on the way out and again on the way back.
    hits: [{ calc: 'FinalDamage', type: 'physical', instances: 2 }],
  },
  r: {
    /*
     * Comeuppance: "unleashes the stored bullets" -- NumberOfBullets of them,
     * each at least DamagePerBulletWithCrit, up to MaxDamagePerBullet against
     * a low target. One bullet was counted.
     */
    hits: [{
      calc: 'DamagePerBulletWithCrit', type: 'physical', instances: 'NumberOfBullets',
      alternatives: ['MaxDamagePerBullet'],
    }],
  },
});

add('ambessa', {
  p: {
    hits: [{ calc: 'Calc_OnHit_Damage_Flat', type: 'physical', typeSource: 'inferred' }],
    /*
     * Drakehound's Step: each cast's dash empowers an attack, stacking up to
     * Attack_Buff_Max_Stacks and lasting Attack_Buff_Duration.
     */
    armedByCasts: { expiresFrom: 'Attack_Buff_Duration', maxCharges: 'Attack_Buff_Max_Stacks' },
    propagatesOnHit: false,
  },
});

add('braum', {
  p: {
    /*
     * Concussive Blows stuns at StackCap stacks for TotalDamage, then cannot
     * restack the target for StunCD. OnHitDamage belongs only to attacks on a
     * target already stunned, and it rode every attack while the stun proc
     * never fired. The stun proc is taken every fourth attack, on its gate.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    everyNthAttack: 4,
    procGate: { cooldown: 'StunCD' },
    /** Concussive Blows stacks on-hit, so a bolt carries a stack. */
    propagatesOnHit: true,
    notes: 'TotalDamage is the stun proc at full stacks; OnHitDamage is the ' +
           'follow-up against an already-stunned target.',
  },
});

add('diana', {
  p: {
    hits: [{ calc: 'CleaveDamage', type: 'magic', typeSource: 'stated' }],
    everyNthAttack: 3,
    notes: 'Moonsilver Blade cadence is published as the AttackCount data value.',
  },
});

add('ekko', {
  p: {
    hits: [{ calc: 'ThreeHitDamage', type: 'magic', typeSource: 'stated' }],
    everyNthAttack: 3,
    notes: 'Z-Drive Resonance triggers on the third attack or spell against the same target.',
  },
});

add('fiora', {
  p: {
    /*
     * Duelist's Dance: striking a vital deals PassiveDamageTotal of the
     * target's maximum health as true damage (without the basis, 6% landed as
     * six damage). A new vital is targetable VitalDelay after one is struck,
     * so at most one per VitalDelay (hand-entered from the wiki). It had no
     * trigger, so the simulation never landed one.
     */
    hits: [{ calc: 'PassiveDamageTotal', type: 'true', typeSource: 'stated', percentOf: 'maxHealth' }],
    everyNthAttack: 1,
    procGate: { cooldown: 'VitalDelay' },
    propagatesOnHit: false,
  },
  r: {
    // Grand Challenge reveals all four vitals; each deals the passive's damage.
    hits: [{ calc: 'PassiveDamageTotal', from: 'p', type: 'true', typeSource: 'stated', percentOf: 'maxHealth', instances: 4 }],
  },
});

add('graves', {
  p: {
    /*
     * New Destiny: every attack fires four bullets. Against one target the
     * first deals SingleBulletDamage and each of the other three
     * MultiBulletDamage, a third of it -- twice his attack damage at eighteen.
     * This is his attack, so it replaces the attack's damage rather than adding
     * to it; crits use his own CritDamageMult. It was declared as four full
     * bullets on nothing that fires, so the simulation used a plain attack.
     */
    hits: [],
    attackFrom: {
      hits: [{ calc: 'SingleBulletDamage' }, { calc: 'MultiBulletDamage', instances: 3 }],
      critCalc: 'CritDamageMult',
      // A crit fires {549cda4d} -- his critical multiplier, two -- more pellets.
      critExtraHits: [{ calc: 'MultiBulletDamage', instances: '{549cda4d}' }],
    },
    notes: 'The reload between shells is not modelled: its timing is not in the data.',
  },
});

/*
 * Passives that had no spec at all, so nothing fired: each is Riot's own
 * calculation on the passive, triggered as the passive text says.
 */
add('missfortune', {
  p: {
    // Love Tap: "bonus physical damage whenever she basic attacks a new target" -- once per enemy.
    hits: [{ calc: 'TotalDamage', type: 'physical', typeSource: 'stated' }],
    everyNthAttack: 1,
    procGate: { perTargetCooldown: Infinity },
    propagatesOnHit: false,
  },
});
add('xinzhao', {
  p: {
    // Determination: "Every third attack deals bonus damage".
    hits: [{ calc: 'TotalDamage', type: 'physical', typeSource: 'inferred' }],
    everyNthAttack: 3,
    propagatesOnHit: false,
  },
});
add('zoe', {
  p: {
    // More Sparkles!: "next basic attack after casting a spell deals bonus magic damage".
    hits: [{ calc: 'PassiveDamage', type: 'magic', typeSource: 'stated' }],
    armedByCasts: {},
    propagatesOnHit: false,
  },
});
add('galio', {
  p: {
    // Colossal Smash: "Every few seconds, Galio's next basic attack deals bonus magic damage".
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    everyNthAttack: 1,
    procGate: { cooldown: 'PassiveCooldown' },
    propagatesOnHit: false,
  },
});
add('gangplank', {
  p: {
    // Trial by Fire: "Every few seconds, Gangplank's melee strike will set his opponent on fire" -- true damage.
    hits: [{ calc: 'TotalDamage', type: 'true', typeSource: 'inferred' }],
    everyNthAttack: 1,
    procGate: { cooldown: 'Cooldown' },
    propagatesOnHit: false,
  },
  q: {
    /*
     * Parrrley. Its tooltip is a template reference with no damage markup, so
     * the derived path found nothing and his main ability dealt no damage.
     * `ShotDamage` is the shot; it crits and applies on-hit like an attack.
     */
    hits: [{ calc: 'ShotDamage', type: 'physical', typeSource: 'inferred', canCrit: true, appliesOnHit: true }],
  },
});
add('khazix', {
  p: {
    // Unseen Threat: his first attack from out of sight -- once per enemy.
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'inferred' }],
    everyNthAttack: 1,
    procGate: { perTargetCooldown: Infinity },
    propagatesOnHit: false,
  },
});

add('hwei', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    /*
     * "Hitting an enemy with a second damaging spell completes his signature":
     * a burst every two damaging casts within Duration. It had no trigger, so
     * the simulation never landed it.
     */
    stackedByAbilities: { count: 2, expiresFrom: 'Duration' },
  },
});

add('irelia', {
  p: {
    hits: [{ calc: 'OnHitBonus', type: 'magic', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** Ionian Fervor grants attack speed and deals no on-hit damage. */
    propagatesOnHit: false,
    notes: 'Ionian Fervor grants bonus on-hit damage only at maximum stacks.',
  },
});

add('katarina', {
  p: {
    // Voracity lands where a dagger is picked up: declared on Q and W, which drop them.
    hits: [],
  },
});

add('kayle', {
  p: {
    hits: [{ calc: 'PassiveWaveDamage', type: 'magic', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** UNCONFIRMED: the on-hit damage in her kit is E, not the passive. */
    propagatesOnHit: false,
    notes: 'Divine Ascent waves of fire unlock at later levels.',
  },
});

add('locke', {
  p: {
    /** Attacks deal bonus magic damage on-hit, rising with missing health. */
    hits: [{
      calc: 'MinOnHitDamage', maxCalc: 'MaxOnHitDamage', lerpBy: 'missingHealth',
      type: 'magic', typeSource: 'stated',
    }],
    onHitWhileActive: true,
    /** UNCONFIRMED: no verified on-hit classification. */
    propagatesOnHit: false,
  },
});

add('lulu', {
  p: {
    // Pix fires NumberOfBolts bolts per attack; TotalDamage is one bolt, so one of three landed.
    hits: [{ calc: 'CombinedDamage', type: 'magic', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** Pix fires its bolts at the target Lulu attacked. */
    propagatesOnHit: false,
  },
});

/* ══════════════════════════ damage exists but never on this champion's bar */

add('leona', {
  p: {
    hits: [],
    notes: 'Sunlight is consumed by *allied* champions damaging the target, so ' +
           "it contributes nothing to Leona's own damage in a solo simulation.",
  },
});

add('lissandra', {
  p: {
    hits: [],
    notes: 'Frozen Thralls only spawn when an enemy champion dies nearby, so the ' +
           'passive cannot contribute to a sustained damage figure.',
  },
});

/* ═══════════════════════════════════════════════ passives with no damage */

add('ahri', { p: noDamage('Essence Theft heals on minion kills and takedowns.') });
add('alistar', { p: noDamage('Triumphant Roar heals Alistar and nearby allies.') });
add('aurelionsol', { p: noDamage('Cosmic Creator accumulates Stardust, which scales his abilities.') });
add('aurora', { p: noDamage('Spirit Abjuration heals via exorcised spirits.') });
add('azir', { p: noDamage("Shurima's Legacy summons a turret; no direct champion damage.") });
add('belveth', { p: noDamage('Death in Lavender grants stacking and temporary attack speed only.') });
add('camille', { p: noDamage('Adaptive Defenses grants a damage-typed shield on attacking a champion.') });
add('cassiopeia', { p: noDamage('Serpentine Grace improves move speed bonuses only.') });
add('evelynn', { p: noDamage('Demon Shade heals out of combat and grants camouflage.') });
add('fizz', { p: noDamage('Nimble Fighter grants flat damage reduction and unit collision immunity.') });
add('garen', { p: noDamage('Perseverance regenerates health out of combat.') });
add('gnar', { p: noDamage('Rage Gene transforms Gnar, granting stats and a different spell set.') });
add('hecarim', { p: noDamage('Warpath converts bonus move speed into attack damage -- a stat, not a hit.') });
add('illaoi', { p: noDamage('Tentacle damage belongs to her abilities; the passive governs spawn timing.') });
add('karma', { p: noDamage('Gathering Fire reduces Mantra cooldown.') });
add('kled', { p: noDamage('Skaarl is a second health pool; the passive changes his kit rather than dealing damage.') });

add('kayn', {
  p: noDamage('Form-dependent: Darkin heals from spell damage, Shadow Assassin ' +
    'gains bonus damage for a window after entering combat. ' +
    'KaynAssBonusDamage applies only in the Shadow Assassin form.'),
});

add('elise', {
  p: {
    /*
     * Spider Queen: "Basic attacks deal bonus magic damage". The passive's own
     * calculations are hash-named, which is why this was left out, but Riot
     * ships the same damage by name on Spider Form as `PassiveTotalDamage`,
     * ranking with the ultimate. Her attacks are taken as the spider's, since
     * that is the form she attacks in.
     *
     * The spiderlings Spider Form summons are not modelled: how long they live
     * and how fast they attack are not in the data.
     */
    hits: [{ calc: 'PassiveTotalDamage', from: 'r', type: 'magic', typeSource: 'stated' }],
    everyNthAttack: 1,
    propagatesOnHit: true,
  },
});

/* ═════════════════════════════════════════════════════════ batch 2 */

add('lux', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    /*
     * Illumination: a damaging spell charges the target for DebuffDuration and
     * her next attack ignites it. Declared as `empowersNextAttack`, which the
     * simulation only reads on abilities it casts, so it never landed there.
     */
    armedByCasts: { expiresFrom: 'DebuffDuration' },
    propagatesOnHit: false,
  },
});

add('mel', {
  p: {
    hits: [{ calc: 'PassiveBonusMissileDamage', type: 'magic', typeSource: 'inferred', instances: 3 }],
    /*
     * Searing Brilliance: each cast adds three missiles to her next attack, up
     * to nine (MaxPassiveBonusMissiles, three casts), fired together.
     */
    armedByCasts: { expiresFrom: 'BonusAttackDuration', maxCharges: 3, consumeAll: true },
    propagatesOnHit: false,
    /*
     * Overwhelm: every damaging attack and ability adds a stack, lasting
     * OverwhelmDuration from the last, and stores PassiveFlatDamage for the
     * first plus PassiveStackDamage for each after (Golden Eclipse's rank sets
     * both; 50 and 2 before it has one). Once the stored damage exceeds the
     * target's health the next stack consumes them to execute. Golden
     * Eclipse's active reads the stacks. None of it was modelled, so the
     * ultimate dealt its per-stack figure once: three damage.
     */
    effect(unit) {
      const lasts = unit.specNumber('p', 'OverwhelmDuration', 5);
      const r = (calc, fallback) => (unit.isLearned('r') ? unit.evaluate('r', calc, { target: null }) : null) ?? fallback;
      const stack = ({ unit: u, target, time, source }) => {
        if (source?.startsWith('P Overwhelm')) return [];
        let s = u.state.counters.get('overwhelm');
        if (!s || time < s.last || time - s.last > lasts) s = { n: 0, last: time };
        const stored = s.n > 0 ? r('PassiveFlatDamage', 50) + (s.n - 1) * r('PassiveStackDamage', 2) : 0;
        const hp = target?.currentHealth ?? Infinity;
        if (s.n > 0 && !target?.immortal && stored >= hp && hp > 0) {
          u.state.counters.set('overwhelm', { n: 0, last: time });
          return [damage({ amount: hp, type: 'true', source: 'P Overwhelm (execute)', repeatsOnHit: false })];
        }
        s.n += 1;
        s.last = time;
        u.state.counters.set('overwhelm', s);
        return [];
      };
      return { onHit: stack, onAbilityHit: stack, onKill: ({ unit: u }) => u.state.counters.delete('overwhelm') };
    },
  },
});

add('nautilus', {
  p: {
    hits: [{ calc: 'BonusDamage', type: 'physical', typeSource: 'stated' }],
    // Staggering Blow: the first attack on an enemy, again after PerTargetCD on that enemy.
    everyNthAttack: 1,
    procGate: { perTargetCooldown: 'PerTargetCD' },
    propagatesOnHit: false,
  },
});

add('nunu', {
  p: {
    hits: [{ calc: 'CleaveDamage', type: 'magic', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** UNCONFIRMED: Call of the Freljord buffs the attack rather than adding an on-hit. */
    propagatesOnHit: false,
    notes: "Call of the Freljord makes Willump's attacks cleave around the target.",
  },
});

add('poppy', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'inferred' }],
    // Iron Ambassador: her next attack throws the buckler, on Riot's `ActualCooldown` (16/12/8 by level).
    everyNthAttack: 1,
    procGate: { cooldown: 'ActualCooldown' },
    propagatesOnHit: false,
  },
});

add('qiyana', {
  p: {
    hits: [{ calc: 'FinalDamage', type: 'magic', typeSource: 'inferred' }],
    // Royal Privilege: once per enemy. Taken on the first attack; an ability may open instead.
    everyNthAttack: 1,
    procGate: { perTargetCooldown: Infinity },
    propagatesOnHit: false,
  },
});

add('quinn', {
  p: {
    hits: [{ calc: 'BonusDamage', type: 'physical', typeSource: 'stated' }],
    /*
     * Harrier marks a target periodically and her next attack on it consumes
     * the mark. The cooldown, 7 seconds down to 2.56 with critical strike
     * chance, is not in Riot's data; it is hand-entered (`content/data-gaps.js`).
     */
    everyNthAttack: 1,
    procGate: { cooldown: { from: 'HarrierCooldownMax', to: 'HarrierCooldownMin', by: 'critChance' } },
    propagatesOnHit: false,
  },
});

add('riven', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'physical', typeSource: 'inferred' }],
    /*
     * Runic Blade: each ability cast charges her blade, up to `Charges`, and an
     * attack spends one. It was on every attack. Broken Wings is modelled as
     * one cast of three slashes, so it grants three.
     */
    armedByCasts: { maxCharges: 'Charges', chargesBySlot: { q: 3 } },
    /** Runic Blade spends a charge on the attacked target. */
    propagatesOnHit: false,
    notes: "Valor (E) also grants a charge; it deals no damage and is not cast here.",
  },
});

add('samira', {
  p: {
    hits: [{ calc: 'BonusMeleeDamage', type: 'magic', typeSource: 'stated' }],
    onHitWhileActive: true,
    /** UNCONFIRMED: Daredevil Impact triggers off her own style sequence. */
    propagatesOnHit: false,
    notes: 'Daredevil Impulse bonus damage applies only at melee range.',
  },
});

add('seraphine', {
  p: {
    hits: [{ calc: 'AutoDamage', type: 'magic', typeSource: 'stated' }],
    /*
     * Stage Presence. "Every third basic spell will cast twice", which was not
     * modelled; and casting near allies gives her notes her next attack
     * spends. One ally nearby is assumed -- her lane partner -- so one note a
     * cast, up to MaxNotes. It was counted on every third attack instead.
     */
    echoEveryNthCast: 3,
    armedByCasts: { maxCharges: 'MaxNotes', consumeAll: true },
    propagatesOnHit: false,
  },
});

add('senna', {
  p: {
    hits: [{ calc: 'BonusOnHitDamage', type: 'physical', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** UNCONFIRMED: Absolution is periodic rather than continuous on-hit. */
    propagatesOnHit: false,
    notes: 'Absolution also carries BonusCurentHealthDamage; Mist stacking is ' +
           'a long-term progression rather than a combat effect.',
  },
});

add('shaco', {
  p: {
    hits: [{ calc: 'BasicAttackDamage', type: 'physical', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** Backstab needs Shaco behind the target, which a bolt never is. */
    propagatesOnHit: false,
    notes: 'Backstab requires attacking from behind, so full uptime is an ' +
           'upper bound rather than a typical case.',
  },
});

add('sejuani', {
  p: {
    hits: [],
    notes: 'Fury of the North shatters only a stunned target (PercentHPDamage, ' +
           'magic). It is conditional on crowd control rather than a cadence, ' +
           'so it is excluded from sustained damage.',
  },
});

add('mordekaiser', {
  p: {
    hits: [],
    notes: 'Darkness Rise is a persistent damage aura (AuraDamagePerStack). The ' +
           'simulator has no aura mechanism, so it is deliberately excluded ' +
           'rather than approximated as an on-hit effect.',
  },
});

add('sett', {
  p: {
    hits: [],
    notes: 'Pit Grit alternates punches; RightPunchBonus modifies the attack ' +
           'itself rather than adding a separate damage instance.',
  },
});

add('milio', {
  p: {
    hits: [],
    notes: "Fired Up! enchants *allies*, so the burst and burn belong to their " +
           'damage, not to Milio in a solo simulation.',
  },
});

add('renata', {
  p: {
    /*
     * Leverage: her own attacks deal PercentAmpCalcSelf of the target's
     * maximum health as magic damage (League of Legends Wiki), which was
     * missing; the mark's amplification is for her allies.
     */
    hits: [{ calc: 'PercentAmpCalcSelf', type: 'magic', typeSource: 'inferred', percentOf: 'maxHealth', appliesOnHit: true }],
    onHitWhileActive: true,
    propagatesOnHit: false,
    notes: "The mark amplifies allies' damage, which is not modelled.",
  },
});

add('maokai', { p: noDamage('Sap Magic heals on a cooldown; no damage calculation is exposed.') });
add('malzahar', { p: noDamage('Void Shift grants damage reduction and crowd control immunity.') });
add('monkeyking', { p: noDamage('Stone Skin grants stacking armour and health regeneration.') });
add('nami', { p: noDamage('Surging Tides grants allies move speed.') });
add('rakan', { p: noDamage('Fey Feathers periodically grants a shield.') });
add('rengar', { p: noDamage('Unseen Predator grants leap and Ferocity; bonus AD comes from trophies.') });
add('ryze', { p: noDamage('Arcane Mastery scales his spells with bonus mana; a stat effect, not a hit.') });
add('pyke', {
  p: noDamage('Gift of the Drowned Ones regenerates stored damage and converts ' +
    'bonus health into attack damage. Its calculations scale with lethality ' +
    '(mStat 29) but none of them is a damage instance.'),
});

/* ═════════════════════════════════════════════════════════ batch 3 */

add('skarner', {
  p: {
    hits: [{
      calc: 'PercentHealthDamage', type: 'magic', typeSource: 'stated',
      percentOf: 'maxHealth',
    }],
    notes: 'Quaking applies from attacks and several abilities; the damage lands ' +
           'over its duration once maximum stacks are reached.',
  },
});

add('sona', {
  p: {
    hits: [{ calc: 'PowerChordDamage', type: 'magic', typeSource: 'stated' }],
    // Power Chord arms her next attack on every PowerChordPassiveCountMax-th cast.
    armedByCasts: { everyNthCast: 'PowerChordPassiveCountMax' },
    propagatesOnHit: false,
  },
});

add('sylas', {
  p: {
    hits: [{ calc: 'PassiveDamage', type: 'magic', typeSource: 'stated' }],
    /*
     * Petricite Burst: each spell stores a charge (up to PassiveCharges, for
     * PassiveDuration), and an attack spends one. It was on every attack.
     */
    armedByCasts: { expiresFrom: 'PassiveDuration', maxCharges: 'PassiveCharges' },
    /** Petricite Burst is an empowered attack with its own arc. */
    propagatesOnHit: false,
    notes: 'Petricite Burst charges are generated by casting, so uptime depends ' +
           'on cast frequency. PassiveAoEDamage covers the surrounding hit.',
  },
});

add('taric', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    /*
     * Bravado: a spellcast empowers the next two attacks for Duration. The
     * `instances: 2` this carried sat on the spec, where nothing reads it.
     */
    armedByCasts: { expiresFrom: 'Duration', charges: 2, maxCharges: 2 },
    propagatesOnHit: false,
  },
});

add('tahmkench', {
  /** Devour: "@BaseDamage@ (+@PercentHPDamage@ of their Max Health) magic damage". */
  r: {
    hits: [
      { dataValue: 'BaseDamage', type: 'magic', typeSource: 'stated', label: 'R Devour' },
      { calc: 'PercentHPDamage', type: 'magic', label: 'R Devour' },
    ],
  },
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** An Acquired Taste stacks on-hit. */
    propagatesOnHit: true,
    notes: 'An Acquired Taste scales with his total health.',
  },
});

add('urgot', {
  p: {
    /*
     * Echoing Flames: an attack fires the leg facing the target, each leg on
     * its own PerLegCD, for ADDamage plus PercentHPRatio of maximum health.
     * Declared with no trigger, it never fired; one leg's cooldown gates it.
     */
    hits: [
      { calc: 'ADDamage', type: 'physical', typeSource: 'stated', label: 'P Echoing Flames' },
      { calc: 'PercentHPRatio', type: 'physical', typeSource: 'stated', percentOf: 'maxHealth', label: 'P Echoing Flames' },
    ],
    everyNthAttack: 1,
    procGate: { cooldown: 'PerLegCD' },
    propagatesOnHit: false,
  },
});

add('velkoz', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'true', typeSource: 'stated' }],
    /*
     * "Vel'Koz's abilities apply Organic Deconstruction ... If 3 stacks are
     * accumulated": the stacks come from abilities. It was counted off every
     * third attack, which an ability power Vel'Koz rarely reaches.
     */
    stackedByAbilities: { count: 'MaxStacks', expiresFrom: 'Duration' },
  },
});

add('zed', {
  p: {
    /**
     * TotalDamage already resolves against the target's maximum health
     * (MaxHPDamage is the 0.10 ratio behind it), so no percentage basis is
     * declared here.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    // Contempt for the Weak: an attack on an enemy below the threshold, once per PerUnitCD each.
    everyNthAttack: 1,
    procGate: { perTargetCooldown: 'PerUnitCD', belowHealth: 'CurrentHealthThreshold' },
    propagatesOnHit: false,
  },
});

add('udyr', {
  p: {
    hits: [{ calc: 'LightningDamage', type: 'magic', typeSource: 'inferred' }],
    notes: 'Bridge Between damage is stance-dependent; this counts the Lightning ' +
           'stance proc only.',
  },
});

/* ────────────────────────── no damage instance this champion can produce */

add('syndra', {
  p: {
    hits: [],
    notes: 'Transcendent upgrades her abilities via Splinters (including bonus ' +
           'true damage on W), but exposes only stack and mana calculations -- ' +
           'no damage instance of its own.',
  },
});

add('yone', {
  p: {
    hits: [],
    notes: 'Way of the Hunter converts part of every second attack to magic ' +
           'damage and raises crit chance. It is a conversion, not an added ' +
           'instance, and exposes only CurrentCritDamage.',
  },
});

add('yunara', {
  p: {
    hits: [],
    notes: 'Vow of the First Lands amplifies critical strikes with bonus magic ' +
           'damage (Calc_Damage_Amp); an amplifier rather than a damage instance.',
  },
});

add('zeri', {
  p: {
    hits: [],
    notes: 'Living Battery exposes only PassiveAttackSpeed; her attacks being ' +
           'magic damage is a property of her Q, not a separate passive hit.',
  },
});

add('yorick', {
  p: {
    hits: [],
    notes: 'Mist Walkers are summoned units with their own damage ' +
           '(YorickPassiveGhoulDamage). The simulator does not model pets, so ' +
           'their contribution is excluded rather than credited to Yorick.',
  },
});

add('shen', { p: noDamage('Ki Barrier grants a shield after casting.') });
add('shyvana', { p: noDamage('Scalemail grants stacking armour and magic resist.') });
add('swain', { p: noDamage('Ravenous Flock heals and permanently raises maximum health.') });
add('taliyah', { p: noDamage('Rock Surfing grants move speed near walls.') });
add('teemo', { p: noDamage('Guerrilla Warfare grants invisibility and burst attack speed.') });
add('tryndamere', { p: noDamage('Battle Fury converts Fury into critical strike chance.') });
add('veigar', { p: noDamage('Phenomenal Evil Power grants permanent ability power stacks.') });
add('vi', { p: noDamage('Blast Shield charges a shield released by hitting an enemy with an ability.') });
add('viego', { p: noDamage("Sovereign's Domination heals on possessing a wraith.") });
add('zaahen', { p: noDamage('Cultivation of War grants stacking attack damage and a revive.') });

add('yasuo', {
  p: {
    hits: [],
    /**
     * Way of the Wanderer raises crit chance and reduces crit damage. Riot
     * publishes the reduction as `CritDamageMod: 0.95` on the passive, while
     * the champion record still reads the standard 2.0 -- so without this,
     * Yasuo would be simulated with everyone else's crit damage.
     */
    critDamageMod: 'CritDamageMod',
    notes: 'Also builds a shield while moving. YasuoCritToAD converts crit ' +
           'chance above 100% into attack damage, which only matters past the cap.',
  },
});

add('yone', {
  p: {
    hits: [],
    critDamageMod: 'CritDamageMod',
    /** Half of every attack is magic damage (MagicDamageSplit: 0.5). */
    autoAttackSplit: { dataValue: 'MagicDamageSplit', type: 'magic' },
    notes: 'Way of the Hunter splits attack damage between physical and magic ' +
           'and carries the same 0.95 crit damage modifier as Yasuo.',
  },
});

export const PASSIVE_SPECS = SPECS;
