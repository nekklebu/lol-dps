import { defineAbilities, damage, shredWindow } from '../schema.js';

/**
 * Multi-calculation abilities, continued.
 *
 * Same purpose as multicalc.js: name the calculation a single target actually
 * takes, where the auto-derived fallback would fire only the first one.
 */

const SPECS = [];
const add = (champion, abilities) => { SPECS.push(defineAbilities({ champion, abilities })); };

add('neeko', {
  q: {
    hits: [
      { calc: 'ExplosionDamage', type: 'magic' },
      { calc: 'SecondDamage', type: 'magic', instances: 2 },
    ],
    notes: 'Blooming Burst re-blooms on hitting a champion, up to two extra times.',
  },
});

add('nidalee', {
  /*
   * Nidalee plays both forms every rotation, as Elise does: a javelin, then
   * Aspect of the Cougar and the cougar's Takedown, Pounce and Swipe. The
   * cougar abilities' damage is on the ultimate's record (`TotalTakedownDamage`
   * and the rest, ranking with it) and was left "unclassified", so she was
   * scored as a champion with one damaging ability. Each slot now lands its
   * cougar counterpart as well; the cougar cooldowns are shorter than the
   * human ones they ride, so this undercounts them rather than over.
   *
   * Bushwhack's trap damages only an enemy who walks onto it, which is
   * positional, so it is left out; Takedown's bonus against Hunted and
   * low-health targets is not modelled.
   */
  q: {
    hits: [
      { calc: 'HumanMaximumDamage', type: 'magic', label: 'Q Javelin Toss' },
      { calc: 'TotalTakedownDamage', from: 'r', type: 'magic', typeSource: 'inferred', label: 'Q Takedown' },
    ],
    notes: 'Javelin Toss scales with distance flown; HumanMinimumDamage is point blank.',
  },
  w: {
    hits: [{ calc: 'TotalPounceDamage', from: 'r', type: 'magic', typeSource: 'inferred', label: 'W Pounce' }],
  },
  e: {
    hits: [{ calc: 'TotalSwipeDamage', from: 'r', type: 'magic', typeSource: 'inferred', label: 'E Swipe' }],
  },
});

add('nilah', {
  r: {
    hits: [
      { calc: 'DamagePerTickCalcTooltip', type: 'physical' },
      { calc: 'DamageCalc', type: 'physical' },
    ],
    notes: 'Apotheosis channels damage and then finishes with a burst.',
  },
});

add('pantheon', {
  q: {
    hits: [{ calc: 'HoldDamageCalc', type: 'physical' }],
    notes: 'Hold is the ranged, higher-damage form; TapDamageCalc is the melee thrust.',
  },
  w: {
    hits: [{ calc: 'MaxHealthDamageCalc', type: 'physical', percentOf: 'maxHealth' }],
    notes: 'EmpoweredDamageMultCalcModified is the Mortal Will empowered attack.',
  },
  e: {
    hits: [
      { calc: 'DamageCalc', type: 'physical' },
      { calc: 'ShieldDamageCalc', type: 'physical' },
    ],
    notes: 'Aegis Assault deals damage over the channel and then slams at the end.',
  },
});

/** Renekton spends Fury for an empowered form of each basic ability. */
add('renekton', {
  q: {
    hits: [{ calc: 'BasicDamage', type: 'physical' }],
    notes: 'EmpDamage is the Fury-empowered value.',
  },
  w: {
    hits: [{ calc: 'BasicTotalDamage', type: 'physical', appliesOnHit: true }],
    empowersNextAttack: true,
    notes: 'Strikes twice normally, three times when Fury-empowered (EmpTotalDamage).',
  },
  e: {
    hits: [{ calc: 'BasicDamage', type: 'physical' }],
    notes: 'EmpDamage applies to the Recast dash while Fury-empowered.',
  },
});

add('rumble', {
  q: {
    /*
     * "@FlatDamage@ plus @HealthDamage*100@% max Health": the max-health half is
     * in the base tooltip too, not only Danger Zone's, and was left out.
     */
    hits: [
      { calc: 'FlatDamage', type: 'magic', label: 'Q Flamespitter' },
      { dataValue: 'HealthDamage', type: 'magic', label: 'Q Flamespitter' },
    ],
    notes: 'Danger Zone raises both halves (EmpoweredDamage, EmpoweredHealth).',
  },
  e: {
    /*
     * Electro Harpoon reduces magic resist by PercMagicPen for ShredDuration,
     * which the note named and nothing applied. EmpDamage is the Danger Zone
     * value.
     */
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    entersState: { name: 'rumble.e', durationFrom: 'ShredDuration' },
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      return shredWindow({
        state: 'rumble.e', field: 'mrShred',
        amount: unit.specNumber('e', 'PercMagicPen', 0), duration: unit.specNumber('e', 'ShredDuration', 4),
      });
    },
  },
});

add('sion', {
  q: {
    hits: [{ calc: 'MaxDamageTotal', type: 'physical' }],
    notes: 'Fully charged value; MinDamageTotal is an immediate release.',
  },
  r: {
    hits: [{ calc: 'MaxDamageTotal', type: 'physical' }],
    notes: 'Scales with distance travelled during the charge.',
  },
});

add('smolder', {
  q: {
    hits: [{ calc: 'TotalDamage', type: 'physical' }],
    notes: 'Dragon Practice stacks add execute and burn tiers whose percentage ' +
           'basis is not resolvable from the tooltip.',
  },
  w: {
    hits: [
      { calc: 'InitialDamage', type: 'physical' },
      { calc: 'ExplosionDamage', type: 'physical' },
    ],
    notes: 'Hitting a champion triggers the explosion as well as the initial hit.',
  },
  r: {
    hits: [{ calc: 'TooltipOnly_TotalSweetspotDamage', type: 'physical' }],
    notes: 'Centre value; TotalDamage is the outer area.',
  },
});

add('thresh', {
  e: {
    hits: [{ calc: 'TotalDamage', type: 'magic' }],
    /*
     * Flay's passive: each attack deals up to PAttackDamageMax, charging over
     * FullChargeDuration since the last one; the first attack of a fight is
     * fully charged. It only ever reached the ceiling, as an alternative to
     * the active.
     */
    effect(unit) {
      if (!unit.isLearned('e')) return null;
      const full = unit.specNumber('e', 'FullChargeDuration', 10);
      return {
        onHit({ unit: u, target, time }) {
          const last = u.state.counters.get('flayLast');
          u.state.counters.set('flayLast', time);
          const charge = last === undefined || time < last ? 1 : Math.min(1, (time - last) / full);
          const max = u.abilityDamage('e', 'PAttackDamageMax', { target }) ?? 0;
          return charge * max > 0 ? [damage({ amount: charge * max, type: 'magic', source: 'E Flay (passive)' })] : [];
        },
      };
    },
  },
});

add('twistedfate', {
  w: {
    hits: [{ calc: 'GoldDamage', type: 'magic', appliesOnHit: true }],
    empowersNextAttack: true,
    notes: 'Gold Card is the stun pick; Blue restores mana and Red hits an area.',
  },
});

add('viktor', {
  q: {
    hits: [
      { calc: 'TotalMissileDamage', type: 'magic' },
      { calc: 'AttackTotalDMG', type: 'magic' },
    ],
    notes: 'Siphon Power empowers the following attack as well as the blast.',
  },
  e: {
    hits: [{ calc: 'LaserDamage', type: 'magic' }],
    notes: 'AftershockDamage applies only once the ability is upgraded.',
  },
  r: {
    hits: [
      { calc: 'InitialBurstDamage', type: 'magic' },
      { calc: 'SubsequentBurstDamage', type: 'magic', instances: 3 },
    ],
    notes: 'Arcane Storm bursts immediately and then ticks for its duration.',
  },
});

add('vladimir', {
  r: {
    /*
     * Hemoplague: the target takes DamageAmp% more from every source for
     * Duration, then Vladimir deals Damage. The amplification was missing
     * and the damage landed at the cast.
     */
    hits: [{ calc: 'Damage', type: 'magic', delay: { dataValue: 'Duration' }, label: 'R Hemoplague' }],
    entersState: { name: 'vladimir.r', durationFrom: 'Duration' },
    effect(unit) {
      if (!unit.isLearned('r')) return null;
      const amp = unit.specNumber('r', 'DamageAmp', 0) / 100;
      return {
        amps: ({ unit: u, time = 0 }) => ((u.state?.stateWindows?.['vladimir.r'] ?? [])
          .some(([start, end]) => time > start + 1e-9 && time <= end + 1e-6) ? [amp] : []),
      };
    },
  },
  q: {
    hits: [{ calc: 'BaseDamageTooltip', type: 'magic' }],
    notes: 'Every third cast is empowered (EmpoweredDamageTooltip).',
  },
  e: {
    hits: [{ calc: 'MaxDamageTooltip', type: 'magic' }],
    notes: 'Fully charged value; charging costs health.',
  },
});

add('volibear', {
  w: {
    hits: [{ calc: 'EmpoweredDamage', type: 'physical' }],
    notes: 'Frenzied Maul deals its empowered value on a marked target, which is ' +
           'the standard second cast.',
  },
  r: {
    hits: [{ calc: 'SweetSpotDamageTooltip', type: 'physical' }],
    notes: 'TowerDamageTooltip applies to turrets only.',
  },
});

add('xerath', {
  w: {
    hits: [{ calc: 'SweetSpotTotalDamage', type: 'magic' }],
    notes: 'Centre value; TotalDamage is the outer ring.',
  },
  r: {
    hits: [{ calc: 'TooltipTotalDamage', type: 'magic', instances: 3 }],
    notes: 'Recast several times during the channel; RampDamageCalc adds damage ' +
           'for each champion hit.',
  },
});

add('xinzhao', {
  w: {
    hits: [
      { calc: 'SlashDamage', type: 'physical' },
      { calc: 'ThrustDamage', type: 'physical' },
    ],
    notes: 'Both halves land on a target in front of him.',
  },
});

add('yuumi', {
  q: {
    hits: [{ calc: 'TotalMissileDamage', type: 'magic' }],
    notes: 'TotalMissileDamageEmpowered applies to the accelerated missile when ' +
           'cast while attached.',
  },
});

add('yuumi', {
  r: {
    /*
     * Final Chapter launches `NumberOfWaves` waves, each dealing
     * TotalMissileDamage and the later ones reduced against a target already
     * hit. `TotalSingleTargetDamage` is Riot's own total for one target; the
     * derived path landed a single wave.
     */
    hits: [{ calc: 'TotalSingleTargetDamage', type: 'magic', label: 'R Final Chapter' }],
  },
});

add('zac', {
  /** Unstable Matter: "@BaseDamage@ + @DisplayPercentDamage@ max Health". */
  w: {
    hits: [
      { dataValue: 'BaseDamage', type: 'magic', typeSource: 'stated', label: 'W Unstable Matter' },
      { calc: 'DisplayPercentDamage', type: 'magic', label: 'W Unstable Matter' },
    ],
  },
  r: {
    hits: [
      { calc: 'DamagePerBounce', type: 'magic' },
      { calc: 'DamagePerSubsequentBounce', type: 'magic', instances: 3 },
    ],
    notes: 'The first bounce on each enemy knocks back; later bounces deal less.',
  },
});

add('ziggs', {
  r: {
    hits: [{ calc: 'EmpoweredDamage', type: 'magic' }],
    notes: 'Centre value; BlastDamage is the edge of the blast radius.',
  },
});

add('zoe', {
  q: {
    hits: [{ calc: 'MaxDamageTooltip', type: 'magic' }],
    notes: 'Paddle Star scales with distance travelled before impact.',
  },
  e: {
    hits: [
      { calc: 'TotalDamageTooltip', type: 'magic' },
      { calc: 'BreakDamageTooltip', type: 'true' },
    ],
    notes: 'The bubble deals magic damage and the sleep break adds true damage.',
  },
});

add('reksai', {
  e: {
    hits: [{ calc: 'BaseDamageCalculation', type: 'physical' }],
    notes: 'At maximum Fury the bite deals EmpoweredDamageCalculation as true damage instead.',
  },
});

add('vex', {
  r: {
    hits: [
      { calc: 'RDamageCalc', type: 'magic' },
      { calc: 'RecastDamageCalc', type: 'magic' },
    ],
    notes: 'Shadow Surge marks a target and can be Recast to dash to them.',
  },
});

add('khazix', {
  q: {
    hits: [{ calc: 'IsoDamage', type: 'physical' }],
    notes: 'Taste Their Fear deals its isolated value against a lone target, ' +
           'which is the intended use; BaseDamage is the non-isolated hit.',
  },
});

export const MULTICALC2_SPECS = SPECS;
