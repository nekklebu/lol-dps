import { defineAbilities, damage } from '../schema.js';

/**
 * Ability semantics.
 *
 * Damage *values* and *types* for Q/W/E/R are auto-derived from Riot's formula
 * ASTs and tooltip markup, so nothing here restates a number or a damage type
 * unless it is overriding an auto-derivation.
 *
 * What these specs add is what the data cannot express:
 *   - how many times a calculation actually lands
 *   - whether it can critically strike
 *   - whether it applies on-hit effects
 *   - proc conditions (every Nth attack, empowered attacks, active states)
 *
 * Champion *passives* additionally need the calculation name and damage type
 * supplied by hand, because Riot ships passives as plain prose with no
 * `@Calculation@` placeholders and no damage-type markup.
 *
 * Flags:
 *   everyNthAttack    fires on every Nth basic attack
 *   onHitWhileActive  fires on every basic attack while the ability is up
 *   empowersNextAttack  bonus damage folded into the next basic attack
 *   armedByCasts      fires on an attack after an ability cast: `{ expiresFrom,
 *                     charges, maxCharges, everyNthCast, consumeAll, weave,
 *                     extraShot }`. Each arming (every Nth cast) adds charges
 *                     up to the cap, spent one an attack or all at once;
 *                     `weave` holds the next cast until they are spent, and
 *                     `extraShot` makes the proc an attack of its own
 *   procGate          `{ perTargetCooldown, belowHealth }` on an attack-driven
 *                     proc: once per cooldown on each enemy, and only below
 *                     that share of its health
 *   stackedByAbilities  `{ count, expiresFrom }`: bursts after that many
 *                     damaging casts on one enemy
 *   (every numeric parameter above may name a data value on the slot's spell)
 *   resetsAttack      cast even though it deals nothing, and the next basic
 *                     attack may follow the cast at once
 *   cooldownFloor     data value or number the cooldown never drops below: a
 *                     per-target lockout longer than the published cooldown
 *   refundOnHit       `{ share, seconds, perAttack }`: the cooldown a landed
 *                     cast refunds, as a share of it or seconds off it, or
 *                     seconds each attack takes off (data value or number)
 *   refundedBy        `{ slot, dataValue }`: each time that attack-driven slot
 *                     lands, this slot's cooldown drops by the data value
 *   propagatesOnHit   the damage is a true *on-hit effect*, so Runaan's bolts
 *                     carry it to their own targets the way they carry
 *                     Nashor's. Required on every attack-driven ability and
 *                     never inferred: an attack *modifier* (Ranger's Focus,
 *                     Ricochet, Spinning Axe) rewrites the attack itself and
 *                     never rides a bolt, and guessing wrong would hand a
 *                     champion who should never buy Runaan's a reason to.
 *                     `test/spec-guards.test.js` fails if one is missing.
 */

const SPECS = [];
const add = (spec) => { SPECS.push(defineAbilities(spec)); };

/* ══════════════════════════════════════════════════ charge-gated abilities */

add({
  champion: 'belveth',
  abilities: {
    /*
     * Void Surge dashes once per side, six sides, each on its own cooldown.
     * Riot publishes that as `PerSideCooldown` and leaves the cooldown field
     * holding only the 1s lockout between dashes, so reading the cooldown
     * alone gave her eleven casts in ten seconds. Six charges recharging on
     * the published per-side timer is the real rate.
     *
     * `derivesDamage` because this spec declares only the gate: the damage
     * itself is auto-derived like any unspecced slot. Without the marker a
     * hand spec makes the derived path unreachable and the Q deals nothing.
     *
     * `PerSideCDAttackSpeedMultiplier` shortens that recharge with bonus
     * attack speed and is deliberately not applied: it would only add casts,
     * and the conservative rate is the one to hold until it can be measured.
     */
    q: { derivesDamage: true, charges: { max: 6, rechargeFrom: 'PerSideCooldown' } },
  },
});

/* ═══════════════════════════════════════════════════════ crit marksmen */

add({
  champion: 'caitlyn',
  abilities: {
    p: {
      hits: [{ calc: 'HeadShotBonusDamage', type: 'physical', canCrit: false, appliesOnHit: true }],
      everyNthAttack: 6,
      notes: 'Headshot damage scales with crit chance via the formula AST. The ' +
             'attack counter shortens with attack speed and crit chance in game.',
    },
    q: { hits: [{ calc: 'InitialDamage', type: 'physical' }] },
    e: { hits: [{ calc: 'NetDamage', type: 'magic' }] },
    r: { hits: [{ calc: 'RTotalDamage', type: 'physical' }] },
  },
});

add({
  champion: 'jhin',
  abilities: {
    q: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    w: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    e: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    r: {
      // Curtain Call fires four shots; the fourth is the empowered one.
      hits: [{ calc: 'DamageCalc', type: 'physical', instances: 4, canCrit: true }],
      notes: 'MaxIncreaseCalc covers the missing-health amplification on later shots.',
    },
  },
});

add({
  champion: 'kaisa',
  abilities: {
    q: {
      /*
       * Icathian Rain splits into missiles, and missiles past the first are
       * reduced against a single target -- the note said so while the spec
       * multiplied one missile by six anyway, counting 600 where the total is
       * 225. `MaxDamageTotal` is that total, already net of the reduction, and
       * the hashed calculation beside it is the evolved value.
       */
      hits: [{ calc: 'MaxDamageTotal', type: 'physical' }],
      notes: 'Evolved Icathian Rain fires more missiles; the evolved total is '
           + 'declared as an alternative, so it counts toward the ceiling.',
    },
    w: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
  },
});

add({
  champion: 'ashe',
  abilities: {
    q: {
      /*
       * Ranger's Focus: after MaxStacks attacks she may activate it, and for
       * BuffDuration her attacks "deal @EmpoweredDamage@ damage instead", with
       * BonusAS attack speed (`content/steroids.js`). It was declared as a hit
       * on every attack all fight, added on top of the attack it replaces --
       * the full flurry again on every attack, where the game pays a third of
       * an attack more and only inside the window.
       *
       * No cooldown is published; she cannot build stacks while it runs, so it
       * returns no sooner than BuffDuration.
       */
      hits: [],
      attackFrom: { hits: [{ calc: 'EmpoweredDamage' }], onlyInState: 'steroid:q' },
      stackedByAttacks: 'MaxStacks',
      cooldownFrom: 'BuffDuration',
    },
    w: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    r: { hits: [{ calc: 'RMainDamage', type: 'magic' }] },
  },
});

add({
  champion: 'missfortune',
  abilities: {
    q: { hits: [{ calc: 'TotalDamageTooltip', type: 'physical', canCrit: true }] },
    e: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    r: {
      // Bullet Time is a channel of repeated waves, each able to crit.
      hits: [{ calc: 'PhysicalDamagePerWave', type: 'physical', instances: 12, canCrit: true }],
      notes: 'Wave count scales with attack speed; 12 is the base channel.',
    },
  },
});

add({
  champion: 'sivir',
  abilities: {
    q: { hits: [{ calc: 'TotalDamage', type: 'physical', canCrit: false }] },
    w: {
      /**
       * Ricochet bounces apply on-hit effects at reduced damage, for
       * `BuffDuration` seconds after the cast.
       * A timed buff: the on-hit lands only inside the window the cast opens.
       * Declared on every attack, it ran for the whole fight -- the buff's
       * cooldown and duration never mattered.
       */
      hits: [{
        calc: 'BounceDamage', type: 'physical', canCrit: true, appliesOnHit: true,
        onlyInState: 'sivir.w',
      }],
      onHitWhileActive: true,
      entersState: { name: 'sivir.w', durationFrom: 'BuffDuration' },
      /** Ricochet replaces the attack with its own bounce chain. */
      propagatesOnHit: false,
      notes: 'Bounces hit additional targets; single-target value is the primary hit.',
    },
  },
});

add({
  champion: 'draven',
  abilities: {
    q: {
      /** Spinning Axe empowers the next attack and crits with it. */
      hits: [{ calc: 'TotalDamage', type: 'physical', canCrit: true, appliesOnHit: true }],
      empowersNextAttack: true,
      onHitWhileActive: true,
      /** Spinning Axe is folded into the one attack that catches it. */
      propagatesOnHit: false,
    },
    e: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    r: { hits: [{ calc: 'RCalculatedDamage', type: 'physical', instances: 2 }] },
  },
});

add({
  champion: 'lucian',
  abilities: {
    p: {
      /*
       * Lightslinger: "Whenever Lucian uses an ability, his next attack becomes
       * a double-shot." This was modelled as every other attack, which is a
       * different champion -- it overpaid him at high attack speed with few
       * casts and underpaid the ability weaving his kit is built on. The shot
       * crits for its own `CritDamage` (175% plus bonus critical damage).
       *
       * Vigilance, the bonus magic damage after an ally's heal or shield or a
       * nearby immobilise, is not modelled: it depends on allies.
       */
      hits: [{
        calc: 'TotalDamage', type: 'physical', canCrit: true, critCalc: 'CritDamage', appliesOnHit: true,
      }],
      // `extraShot`: the second shot is an attack of its own to on-hit and attack counters.
      armedByCasts: { expiresFrom: 'PassiveDuration', weave: true, extraShot: true },
      // An attack modifier: Runaan's bolts do not carry the second shot.
      propagatesOnHit: false,
    },
    q: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    w: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    /*
     * Relentless Pursuit deals nothing, and so was never cast -- losing the
     * attack reset, the double-shot it arms and the loop that powers both:
     * every Lightslinger shot that hits a champion takes `CDRefundChampion`
     * seconds off its cooldown.
     */
    e: { hits: [], resetsAttack: true, refundedBy: { slot: 'p', dataValue: 'CDRefundChampion' } },
    /*
     * The Culling fires 22 shots that cannot crit; crit chance adds shots
     * instead, 22 x (1 + crit chance x (crit damage - 1)) in `TotalNumShots`.
     * Letting each shot crit is the same expectation. Its three second channel
     * is charged in `content/cast-times.js`.
     */
    r: { hits: [{ calc: 'DamagePerBullet', type: 'physical', instances: 22, canCrit: true }] },
  },
});

add({
  champion: 'tristana',
  abilities: {
    w: { hits: [{ calc: 'LandingDamage', type: 'magic' }] },
    e: {
      hits: [{ calc: 'ActiveDamage', type: 'physical' }],
      notes: 'PassiveDamage applies per stacking attack before detonation.',
    },
    r: { hits: [{ calc: 'DamageCalc', type: 'magic' }] },
  },
});

add({
  champion: 'xayah',
  abilities: {
    q: { hits: [{ calc: 'TotalDamage', type: 'physical', canCrit: true }] },
    e: { hits: [{ calc: 'FeatherDamage', type: 'physical', instances: 5, canCrit: true }] },
    r: { hits: [{ calc: 'Damage', type: 'physical', canCrit: true }] },
  },
});

add({
  champion: 'vayne',
  abilities: {
    q: {
      hits: [{ calc: 'ADRatioBonus', type: 'physical', canCrit: true, appliesOnHit: true }],
      empowersNextAttack: true,
    },
    w: {
      /** Silver Bolts: every third hit deals % max health as true damage. */
      hits: [{ calc: 'TotalDamage', type: 'true' }],
      everyNthAttack: 3,
    },
    e: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    r: { hits: [], notes: 'Final Hour is stats and stealth only.' },
  },
});

add({
  champion: 'twitch',
  abilities: {
    e: {
      hits: [{ calc: 'MaxPhysicalDamage', type: 'physical' }],
      notes: 'Contaminate consumes Deadly Venom stacks; MaxPhysicalDamage is full stacks.',
    },
  },
});

/* ═══════════════════════════════════════════════════════ on-hit / bruiser */

add({
  champion: 'kogmaw',
  abilities: {
    w: {
      /**
       * Bio-Arcane Barrage adds % max health magic damage on-hit for
       * `Duration` seconds.
       * A timed buff: the on-hit lands only inside the window the cast opens.
       * Declared on every attack, it ran for the whole fight -- the buff's
       * cooldown and duration never mattered.
       */
      hits: [{ calc: 'TotalHealthDamage', type: 'magic', onlyInState: 'kogmaw.w' }],
      onHitWhileActive: true,
      entersState: { name: 'kogmaw.w', durationFrom: 'Duration' },
      /** Bio-Arcane Barrage is a listed on-hit effect. */
      propagatesOnHit: true,
    },
    q: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    e: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    r: { hits: [{ calc: 'BaseDamageCalc', type: 'magic' }] },
  },
});

add({
  champion: 'varus',
  abilities: {
    w: {
      /** Blighted Quiver adds flat magic damage on every attack. */
      hits: [{ calc: 'OnHitDamage', type: 'magic' }],
      onHitWhileActive: true,
      /** Blighted Quiver is a listed on-hit effect. */
      propagatesOnHit: true,
      /*
       * Blight: each attack stacks it, up to `MaxStacks` for `DebuffDuration`,
       * and Varus' other abilities detonate it for `PercentHPPerStack` of the
       * target's maximum health per stack. The detonation was noted and never
       * dealt, which is most of what an on-hit Varus build is for.
       */
      effect(unit) {
        if (!unit.isLearned('w')) return null;
        const dv = unit.spell('w')?.dataValues ?? {};
        const max = unit.atRank(dv.MaxStacks, 'w') || 3;
        const lasts = unit.atRank(dv.DebuffDuration, 'w') || 6;
        const get = (u, time) => {
          const s = u.state.counters.get('blight') ?? { n: 0, last: -Infinity };
          if (time - s.last > lasts) s.n = 0;
          return s;
        };
        return {
          onHit: ({ unit: u, time }) => {
            const s = get(u, time);
            s.n = Math.min(max, s.n + 1);
            s.last = time;
            u.state.counters.set('blight', s);
            return [];
          },
          /*
           * He attacks into full stacks before detonating them. Casting Q, E and
           * R the moment they were ready fired all three before his first attack,
           * so Blight never detonated in the simulation at all.
           */
          holdCast: ({ unit: u, slot, time }) => ['q', 'e', 'r'].includes(slot) && get(u, time).n < max,
          onAbilityHit: ({ unit: u, target, time, source, ceiling }) => {
            if (!/^[QER] /.test(source ?? '')) return [];
            const s = get(u, time);
            // The ceiling casts on cooldown from the first instant; it takes every detonation as full.
            if (ceiling) s.n = max;
            if (!(s.n > 0)) return [];
            const per = u.abilityDamage('w', 'PercentHPPerStack', { target }) ?? 0;
            const amount = per * s.n;
            u.state.counters.set('blight', { n: 0, last: time });
            return amount > 0 ? [damage({ amount, type: 'magic', source: 'Blight (detonation)' })] : [];
          },
          onKill: ({ unit: u }) => u.state.counters.delete('blight'),
        };
      },
    },
    q: { hits: [{ calc: 'TotalDamageMax', type: 'physical' }] },
    e: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    r: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
  },
});

add({
  champion: 'masteryi',
  abilities: {
    p: {
      hits: [{ calc: 'TotalDamage', type: 'physical', canCrit: true }],
      everyNthAttack: 3,
      notes: 'Double Strike: every third attack strikes twice.',
    },
    q: {
      hits: [{
        calc: 'SingleTotalDamage', type: 'physical',
        /*
         * "on-hit damage reduced to 75% effectiveness" on the first mark and
         * 18.75% on each further mark on the same enemy: `BaseOnHitMultiplier`
         * and `SubsequentHitMultiplier` of it, over `AlphaStrikeBounces`.
         * Alpha Strike carried none of the on-hit a Yi build is made of.
         */
        onHitApplications: (u, slot) => {
          const dv = u.spell(slot)?.dataValues ?? {};
          const base = u.atRank(dv.BaseOnHitMultiplier, slot);
          const strikes = u.atRank(dv.AlphaStrikeBounces, slot);
          return base * (1 + Math.max(0, strikes - 1) * u.atRank(dv.SubsequentHitMultiplier, slot));
        },
      }],
      notes: 'Single-target value; SubesquentDamage covers additional bounces.',
    },
    e: {
      /**
       * Wuju Style adds true damage to every attack for `Duration` seconds.
       * A timed buff: the on-hit lands only inside the window the cast opens.
       * Declared on every attack, it ran for the whole fight -- the buff's
       * cooldown and duration never mattered.
       */
      hits: [{ calc: 'TotalDamage', type: 'true', onlyInState: 'masteryi.e' }],
      onHitWhileActive: true,
      entersState: { name: 'masteryi.e', durationFrom: 'Duration' },
      /** Wuju Style is a listed on-hit effect. */
      propagatesOnHit: true,
    },
    r: { hits: [], notes: 'Highlander grants attack and move speed only.' },
  },
});

add({
  champion: 'jax',
  abilities: {
    q: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    w: {
      hits: [{ calc: 'TotalDamage', type: 'magic', appliesOnHit: true }],
      empowersNextAttack: true,
    },
    e: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    r: {
      /*
       * Grandmaster-at-Arms. Passive: every third attack deals OnHitDamage.
       * Active: a slam for SwingDamageTotal, once per cast. The slam was
       * appended to the every-third-attack hits, so it landed without a cast.
       */
      hits: [
        { calc: 'OnHitDamage', type: 'magic' },
        { calc: 'SwingDamageTotal', type: 'magic', onAttack: false, label: 'R Grandmaster-at-Arms (slam)' },
      ],
      everyNthAttack: 3,
    },
  },
});

add({
  champion: 'jinx',
  abilities: {
    q: {
      /*
       * Switcheroo! swaps weapons, and Jinx fights one target with Pow-Pow,
       * the minigun, whose attacks stack attack speed up to
       * MinigunAttackSpeedMax (`content/steroids.js`). The rocket launcher's
       * RocketDamage replaces an attack, but it was declared as a hit on every
       * attack on top of the attack itself -- both weapons at once. The
       * rockets' area damage is not modelled.
       */
      hits: [],
    },
    w: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    e: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    r: {
      /*
       * "@DamageFloor@ to @DamageMax@ + @PercentDamage@% missing Health": the
       * missing-health half was left out, which is most of an execute rocket.
       */
      hits: [
        { calc: 'DamageFloor', type: 'physical', label: 'R Super Mega Death Rocket!' },
        { dataValue: 'PercentDamage', type: 'physical', label: 'R Super Mega Death Rocket!' },
      ],
      notes: 'DamageMax applies at maximum travel; the floor is taken.',
    },
  },
});

add({
  champion: 'nasus',
  abilities: {
    q: {
      /** Siphoning Strike is an empowered attack and applies on-hit. */
      hits: [{ calc: 'TotalDamage', type: 'physical', canCrit: false, appliesOnHit: true }],
      empowersNextAttack: true,
    },
    e: {
      hits: [{ calc: 'InitialDamage', type: 'magic' }],
      notes: 'TotalDotDamage covers the full duration of Spirit Fire.',
    },
    /*
     * Fury of the Sands burns nearby enemies for a share of their maximum
     * health "each second" of its fifteen (`Duration`); it landed once.
     */
    r: { hits: [{ calc: 'DamageCalc', type: 'magic', perSecondFor: 15 }] },
  },
});

add({
  champion: 'trundle',
  abilities: {
    q: {
      hits: [{ calc: 'TotalDamage', type: 'physical', appliesOnHit: true }],
      empowersNextAttack: true,
    },
    r: { hits: [{ calc: 'TotalPercentHPDamage', type: 'magic' }] },
  },
});

/* ═══════════════════════════════════════════════════════════════ mages */

add({
  champion: 'annie',
  abilities: {
    q: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    w: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    r: { hits: [{ calc: 'InitialBurstDamage', type: 'magic' }] },
  },
});

add({
  champion: 'brand',
  abilities: {
    q: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    w: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
    e: { hits: [{ calc: 'EDamageCalc', type: 'magic' }] },
    r: { hits: [{ calc: 'TotalDamage', type: 'magic' }] },
  },
});

/* ═══════════════════════════════════════════════════════════ assassins */

add({
  champion: 'talon',
  abilities: {
    q: { hits: [{ calc: 'LeapDamage', type: 'physical', canCrit: true, appliesOnHit: true }] },
    w: {
      // Rake passes out and back, hitting twice.
      hits: [
        { calc: 'TotalInitialDamage', type: 'physical' },
        { calc: 'TotalReturnDamage', type: 'physical' },
      ],
    },
    r: { hits: [{ calc: 'Damage', type: 'physical' }] },
  },
});

add({
  champion: 'khazix',
  abilities: {
    w: { hits: [{ calc: 'BaseDamage', type: 'physical' }] },
    e: { hits: [{ calc: 'TotalDamage', type: 'physical' }] },
    // Taste Their Fear carries no tooltip-classified damage calculation this
    // patch, so it is deliberately left to the derived fallback.
  },
});

export const ABILITY_SPECS = SPECS;
