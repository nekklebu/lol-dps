import { defineAbilities } from '../schema.js';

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
      calc: 'PDamage', type: 'magic', typeSource: 'stated',
      percentOf: 'maxHealth', appliesOnHit: true,
    }],
    empowersNextAttack: true,
    notes: 'Also heals Aatrox for a share of the damage dealt.',
  },
});

add('akali', {
  p: {
    hits: [{ calc: 'Damage', type: 'magic', typeSource: 'inferred', appliesOnHit: true }],
    empowersNextAttack: true,
    notes: "Assassin's Mark: damaging a champion with a spell creates a ring; " +
           'leaving it empowers the next attack with bonus range and damage.',
  },
});

add('akshan', {
  p: {
    hits: [{ calc: 'PassiveProcDamage', type: 'physical', typeSource: 'inferred' }],
    everyNthAttack: 3,
    notes: 'Dirty Fighting: every third hit deals bonus damage and shields ' +
           'against champions. SecondAutoDamage covers his follow-up shot.',
  },
});

add('ambessa', {
  p: {
    hits: [{
      calc: 'Calc_OnHit_Damage_Flat', type: 'physical', typeSource: 'inferred',
      appliesOnHit: true,
    }],
    empowersNextAttack: true,
    notes: "Drakehound's Step: dashing after a cast empowers the next attack.",
  },
});

add('braum', {
  p: {
    /** Concussive Blows stuns at four stacks; afterwards attacks deal bonus damage. */
    hits: [{ calc: 'OnHitDamage', type: 'magic', typeSource: 'stated' }],
    onHitWhileActive: true,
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
    hits: [{ calc: 'PassiveDamageTotal', type: 'true', typeSource: 'inferred' }],
    notes: "Duelist's Dance vitals are positional, so they cannot be assumed to " +
           'proc on a fixed cadence; counted once per rotation.',
  },
});

add('graves', {
  p: {
    /**
     * New Destiny fires four bullets per attack, and they cannot pass through
     * units, so against a single close target all four land.
     */
    hits: [{
      calc: 'SingleBulletDamage', type: 'physical', typeSource: 'inferred',
      canCrit: true, instances: 4,
    }],
    notes: 'MultiBulletDamage is the tooltip aggregate of the same four pellets.',
  },
});

add('hwei', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    notes: 'Signature detonates after a second damaging spell on the same target.',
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
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated' }],
    notes: 'Voracity damage requires picking up a Dagger, which is positional ' +
           'rather than on a cadence; counted once per rotation.',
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
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** Pix fires its bolts at the target Lulu attacked. */
    propagatesOnHit: false,
    notes: 'Pix accompanies attacks; CombinedDamage is the tooltip aggregate.',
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
add('leesin', { p: noDamage('Flurry grants attack speed and returns energy on the next two attacks.') });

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
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated', appliesOnHit: true }],
    empowersNextAttack: true,
    notes: 'Illumination: spells charge the target; the next attack ignites it.',
  },
});

add('mel', {
  p: {
    hits: [{ calc: 'PassiveBonusMissileDamage', type: 'magic', typeSource: 'inferred', instances: 3 }],
    empowersNextAttack: true,
    notes: 'Searing Brilliance grants three bonus projectiles per ability cast, ' +
           'up to nine; three is one ability worth.',
  },
});

add('nautilus', {
  p: {
    hits: [{ calc: 'BonusDamage', type: 'physical', typeSource: 'stated' }],
    notes: 'Staggering Blow applies to the first attack against each target, so ' +
           'it lands once per engagement rather than on a cadence.',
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
    notes: 'Iron Ambassador throws a buckler on a cooldown; it is not tied to ' +
           'the attack cadence.',
  },
});

add('qiyana', {
  p: {
    hits: [{ calc: 'FinalDamage', type: 'magic', typeSource: 'inferred' }],
    notes: 'Royal Privilege applies once per enemy, on the first attack or ' +
           'ability against them.',
  },
});

add('quinn', {
  p: {
    hits: [{ calc: 'BonusDamage', type: 'physical', typeSource: 'stated' }],
    notes: 'Harrier marks periodically; the bonus applies to the first attack ' +
           'against a marked target, so it is not a per-attack effect.',
  },
});

add('riven', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'physical', typeSource: 'inferred' }],
    onHitWhileActive: true,
    /** Runic Blade spends a charge on the attacked target. */
    propagatesOnHit: false,
    notes: 'Runic Blade charges are generated by casts and spent on attacks, so ' +
           'uptime depends on how often Riven is casting.',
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
    everyNthAttack: 3,
    notes: 'Stage Presence empowers the next attack after casting near allies.',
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
    hits: [],
    notes: 'Leverage marks enemies and amplifies damage rather than dealing a ' +
           'separate instance; the amplification applies to allies.',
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
    hits: [{ calc: 'PowerChordDamage', type: 'magic', typeSource: 'stated', appliesOnHit: true }],
    empowersNextAttack: true,
    notes: 'Power Chord arms after a number of spell casts, not on an attack cadence.',
  },
});

add('sylas', {
  p: {
    hits: [{ calc: 'PassiveDamage', type: 'magic', typeSource: 'stated' }],
    onHitWhileActive: true,
    /** Petricite Burst is an empowered attack with its own arc. */
    propagatesOnHit: false,
    notes: 'Petricite Burst charges are generated by casting, so uptime depends ' +
           'on cast frequency. PassiveAoEDamage covers the surrounding hit.',
  },
});

add('taric', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'magic', typeSource: 'stated', appliesOnHit: true }],
    instances: 2,
    notes: 'Bravado empowers the next two attacks after a spellcast.',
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
    hits: [{ calc: 'ADDamage', type: 'physical', typeSource: 'stated' }],
    notes: 'Echoing Flames fires from individual legs on their own cooldowns ' +
           '(PerLegCD), so it is periodic rather than per-attack.',
  },
});

add('velkoz', {
  p: {
    hits: [{ calc: 'TotalDamage', type: 'true', typeSource: 'stated' }],
    everyNthAttack: 3,
    notes: 'Organic Deconstruction bursts at three stacks, which abilities also apply.',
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
    notes: 'Contempt for the Weak applies only below a health threshold and has ' +
           'a per-target cooldown, so it is not a per-attack effect.',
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
