import { immobilizes } from '../crowd-control.js';
import { defineItem, damage, isRanged } from '../schema.js';
import { ENGINE_ASSUMPTIONS } from '../../engine/constants.js';

/**
 * Remaining Summoner's Rift items: utility, support, tank, and the handful of
 * damage effects not covered elsewhere.
 *
 * Support items mostly heal or shield allies, which contributes nothing to this
 * champion's own damage. They still get specs, because "no damage, these stats
 * only" is information the optimizer needs -- otherwise it cannot tell an item
 * whose passive is irrelevant from one whose passive simply is not modelled.
 */

const ITEMS = [];
const add = (spec) => { ITEMS.push(defineItem(spec)); };

/* ═══════════════════════════════════════════════════════════════ damage */

add({
  id: 3094,
  name: 'Rapid Firecannon',
  requires: ['BonusDamage', 'RangePercentIncrease'],
  assertText: ['Energized'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Sharpshooter also grants bonus attack range on the energized attack.
        u.energizedRangeBonus = dv.RangePercentIncrease;
      },
      /**
       * Energized charge rate is not published, so `energizedInterval` is
       * configurable and defaults to 6 attacks.
       */
      onHit: ({ unit: u, attackIndex }) => {
        const every = u.config?.energizedInterval ?? ENGINE_ASSUMPTIONS.energizedAttacks;
        if (attackIndex % every !== 0) return [];
        return [damage({
          amount: dv.BonusDamage, type: 'magic', source: 'Sharpshooter',
        })];
      },
    };
  },
});

add({
  id: 3152,
  name: 'Hextech Rocketbelt',
  requires: ['BaseDamage', 'APRatio', 'Cooldown'],
  assertText: ['magic damage'],
  build(unit, dv) {
    return {
      /** Supersonic is an active dash on a long cooldown. */
      tick({ unit: u, time }) {
        const last = u.state.counters.get('rocketbelt') ?? -Infinity;
        if (time - last < dv.Cooldown) return [];
        if (time < 0.1) { u.state.counters.set('rocketbelt', time); }
        else return [];
        return [damage({
          amount: dv.BaseDamage + u.stats.totalOf('abilityPower') * dv.APRatio,
          type: 'magic',
          source: 'Supersonic',
        })];
      },
    };
  },
});

add({
  id: 6675,
  name: 'Navori Flickerblade',
  requires: ['CDRAmount'],
  assertText: ['reduce Basic Ability cooldowns'],
  build(unit, dv) {
    return {
      /**
       * Transcendence refunds a share of each basic ability's *remaining*
       * cooldown on every attack. Modelled against the live cooldown timers
       * rather than folded into ability haste, because the two are not
       * equivalent: a percentage of remaining time is worth far more to a long
       * cooldown than haste is.
       */
      cooldownReductionOnHit: () => dv.CDRAmount,
    };
  },
});

add({
  id: 8020,
  name: 'Abyssal Mask',
  requires: ['DamageAmp', 'Radius'],
  assertText: ['more magic damage'],
  build(unit, dv) {
    return {
      /**
       * Unmake raises the *magic* damage nearby enemies take, from any source.
       * Scoped by damage type: an earlier version applied it to physical damage
       * too, and declared the restriction in a field nothing read.
       */
      amps: ({ type }) => (type === 'magic' ? [dv.DamageAmp] : []),
    };
  },
});

add({
  id: 6695,
  name: "Serpent's Fang",
  requires: ['ShieldShred', 'DebuffDuration'],
  assertText: ['Shields'],
  build(unit, dv) {
    return {
      /** Shield Reaver cuts shields on the target; no damage of its own. */
      shieldReduction: dv.ShieldShred / 100,
    };
  },
});

add({
  id: 6621,
  name: 'Dawncore',
  requires: ['APPerManaRegen', 'HSPowerPerManaRegen'],
  assertText: ['Ability Power per'],
  build(unit, dv) {
    return {
      buildOrder: 20,
      onBuild(u) {
        /*
         * First Light converts base mana regeneration into ability power and
         * heal/shield power. The regen pool is expressed as a multiple of base
         * regen, which is what `mpRegenPct` accumulates.
         */
        const regenMultiples = u.stats.bonus.mpRegenPct ?? 0;
        u.stats.add('abilityPower', dv.APPerManaRegen * regenMultiples);
        u.stats.add('healShieldPower', dv.HSPowerPerManaRegen * regenMultiples);
      },
    };
  },
});

add({
  id: 6657,
  name: 'Rod of Ages',
  requires: ['HealthPerStack', 'ManaPerStack', 'APPerStack', 'MaxStacks'],
  assertText: ['every 60 seconds'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Timeless is assumed fully stacked; it takes ten minutes to get there.
        const stacks = u.config?.rodOfAgesStacks ?? dv.MaxStacks;
        u.stats.add('health', dv.HealthPerStack * stacks);
        u.stats.add('mana', dv.ManaPerStack * stacks);
        u.stats.add('abilityPower', dv.APPerStack * stacks);
      },
    };
  },
});

/* ═════════════════════════════════════════════ partially modelled damage */

add({
  id: 3179,
  name: 'Umbral Glaive',
  requires: ['MeleeDamage', 'RangedDamage'],
  assertText: ['true damage'],
  partial: true,
  omits: ['Nightstalker magnitude: MeleeDamage/RangedDamage are single-digit ' +
    'values whose units are not stated, so they are not treated as damage'],
  build() {
    return {
      notes: 'Nightstalker requires being unseen, so it is a once-per-engage effect.',
    };
  },
});

/* ═══════════════════════════════════════════════ tank and anti-carry */

add({
  id: 3075,
  name: 'Thornmail',
  assertText: ['Wounds'],
  build(unit, dv) {
    return {
      healingReduction: dv.GrievousAmount ?? 0,
      notes: 'Thorns reflects damage to attackers; it is a defensive effect.',
    };
  },
});

add({
  id: 3110,
  name: 'Frozen Heart',
  requires: ['ASPDSlow', 'AuraRadius'],
  assertText: ['Attack Speed'],
  build(unit, dv) {
    return {
      /** Winter's Caress slows nearby enemies' attack speed. */
      enemyAttackSpeedReduction: Math.abs(dv.ASPDSlow),
    };
  },
});

/* ═══════════════════════════════════════════════ utility, no damage */

const utility = (id, name, assertText, notes) => add({
  id, name, assertText: assertText ? [assertText] : [],
  build: () => ({ notes }),
});

utility(3095, 'Stormrazor', 'Energized',
  'Bolt applies bonus magic damage, but the magnitude is absent from dataValues.');
utility(2520, 'Bastionbreaker', 'true damage',
  'Shaped Charge deals true damage on ability hits; the magnitude is not published.');
utility(3146, 'Hextech Gunblade', 'magic damage',
  'Lightning Bolt is an active whose damage is not present in dataValues.');
utility(3004, 'Manamune', 'Attack Damage',
  'Awe grants attack damage from bonus mana, but the ratio is not published; ' +
  'it transforms into Muramana at the mana threshold.');
utility(3091, "Wit's End", 'On-Hit',
  'Fray deals level-scaling on-hit magic damage that is absent from dataValues.');
utility(2525, 'Protoplasm Harness', 'Lifeline',
  'Lifeline grants maximum health and then heals it back over the duration.');
utility(3116, "Rylai's Crystal Scepter", 'Slow',
  'Rimefrost slows on ability damage.');
utility(3119, "Winter's Approach", null,
  'Builds mana and health; transforms into Fimbulwinter.');
utility(2524, 'Bandlepipes', 'Fanfare',
  'Fanfare grants move speed and an allied attack-speed aura on immobilising an enemy.');
utility(2526, 'Whispering Circlet', null,
  'Support item: vision and ally utility.');

/* support items: healing and shielding allies, no self damage */
const support = (id, name, notes) => utility(id, name, null, notes);

/*
 * Imperial Mandate. "Control: Gain @ImmobilizingAbilityAH@ Ability Haste for
 * your abilities with Immobilizing effects. Command: On Immobilizing an enemy
 * champion, mark them as @DamageAmp@ Vulnerable for @DamageAmpDuration@
 * seconds." It was a stub describing an older version, whose mark paid out to
 * allies, and so contributed only its stats. Vulnerable raises all damage the
 * enemy takes, the holder's included. Which abilities immobilize is read from
 * Riot's status markup (`content/crowd-control.js`); the mark starts just after
 * the immobilizing hit, which applies it.
 */
add({
  id: 4005,
  name: 'Imperial Mandate',
  requires: ['DamageAmp', 'DamageAmpDuration', 'ImmobilizingAbilityAH'],
  assertText: ['Immobilizing', 'Vulnerable'],
  build(unit, dv) {
    const cc = new Set(['q', 'w', 'e', 'r'].filter((slot) => immobilizes(unit.spell(slot))));
    const within = (casts, t) => casts.some((at) => t > at + 1e-9 && t <= at + dv.DamageAmpDuration + 1e-9);
    return {
      abilityHasteFor: ({ slot }) => (cc.has(slot) ? dv.ImmobilizingAbilityAH : 0),
      onAbilityCast({ unit: u, time, slot, ceiling }) {
        if (ceiling || !cc.has(slot)) return;
        u.state.counters.set('mandateMarks', [...(u.state.counters.get('mandateMarks') ?? []), time]);
      },
      amps(ctx) {
        if (!cc.size) return [];
        const { unit: u, time = 0 } = ctx;
        const casts = ctx.ceiling
          ? [...cc].flatMap((slot) => u.state.castTimesBySlot?.[slot] ?? [])
          : (u.state.counters.get('mandateMarks') ?? []);
        return within(casts, time) ? [dv.DamageAmp] : [];
      },
    };
  },
});


support(3107, 'Redemption', 'Heals and damages in a target area after a delay, on a long cooldown.');
support(3109, "Knight's Vow", 'Redirects damage from a bonded ally and heals from their damage.');
support(3222, "Mikael's Blessing", 'Cleanses crowd control and heals an ally.');
support(6616, 'Staff of Flowing Water', 'Grants an ally ability power and move speed on heal or shield.');
support(2065, "Shurelya's Battlesong", 'Grants nearby allies move speed.');
support(3050, "Zeke's Convergence", 'Bonds an ally; the bonus damage is dealt by them.');
support(3190, 'Locket of the Iron Solari', 'Shields nearby allies.');
support(3504, 'Ardent Censer', 'Empowers an ally on heal or shield with attack speed and on-hit damage.');
support(6617, 'Moonstone Renewer', 'Repeatedly heals the most wounded nearby ally.');

export const ITEM_SPECS = ITEMS;
export const UNMODELABLE_ITEMS = [];
