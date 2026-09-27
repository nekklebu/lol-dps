import { defineAbilities, damage, atCeiling, stateActive } from '../schema.js';
import { computeDamage } from '../../engine/damage.js';

/**
 * Kits whose mechanics are amplifiers, auras or on-hit states rather than
 * discrete ability hits.
 *
 * These cannot be written as `hits` entries, so they use the `effect(unit)`
 * hook, which gives an ability the same hooks an item has. Without it these
 * mechanics contribute nothing at all, which for a champion built around them
 * is not a rounding error -- it is the wrong champion.
 */

const SPECS = [];
const add = (champion, abilities) => { SPECS.push(defineAbilities({ champion, abilities })); };

/** Read a per-rank value out of a spell's data values, 1-indexed for 7-slot arrays. */
const dvAt = (spell, name, rank) => {
  const arr = spell?.dataValues?.[name];
  if (!Array.isArray(arr) || !arr.length) return 0;
  const i = arr.length >= 7 ? rank : rank - 1;
  return arr[Math.max(0, Math.min(i, arr.length - 1))] ?? 0;
};

add('yunara', {
  p: {
    hits: [],
    /**
     * Vow of the First Lands: critical strikes deal bonus magic damage.
     *
     * `Calc_Damage_Amp` evaluates to 0.1 + 0.001 per ability power, flagged
     * `mDisplayAsPercent` -- so it is a *share of the critical strike* dealt as
     * magic damage, and it scales with AP. That scaling is the whole reason an
     * AP-hybrid build works on her, so it has to be modelled rather than noted.
     *
     * Crit is evaluated as an expectation elsewhere in the engine, so the
     * bonus is weighted by crit chance here for consistency.
     */
    effect(unit) {
      if (!((unit.evaluate('p', 'Calc_Damage_Amp', { target: null }) ?? 0) > 0)) return null;
      return {
        /*
         * Its size comes from the attack that triggered it, so it does not
         * splash to Runaan's extra targets: those bolts neither critically
         * strike nor carry the primary attack's damage.
         */
        scalesWithAttack: true,
        onHit: ({ unit: u }) => {
          const critChance = u.stats.totalOf('critChance');
          if (!(critChance > 0)) return [];
          /*
           * Read when it fires, not when the effect is created: effects are
           * created before build-time stat changes run, so an ability power
           * ratio read then missed Rabadon's, adaptive runes and every
           * conversion.
           */
          const amp = u.evaluate('p', 'Calc_Damage_Amp', { target: null }) ?? 0;
          const critHit = u.autoAttackDamage() * u.stats.critMultiplier();
          return [damage({
            amount: critHit * amp * critChance,
            type: 'magic',
            source: 'Vow of the First Lands',
          })];
        },
      };
    },
    notes: 'Bonus magic damage on critical strikes, scaling with ability power.',
  },

  q: {
    /**
     * Cultivation of Spirit.
     *   Passive: Calc_Passive_Damage magic damage on every attack, always.
     *   Active:  8 Unleash, two per attack on a champion, buy Buff_Duration
     *            seconds of Calc_Attack_Speed and Calc_Damage on-hit. During
     *            the Transcendent State it is simply on, for the whole state.
     *
     * The active used to be on permanently -- its attack speed added to the
     * stat block and its on-hit on every attack. That is right for a fight
     * opened with the ultimate and shorter than it, and wrong for everything
     * else: between ultimates it is up for five seconds, then down for the four
     * attacks it takes to recharge.
     *
     * Calc_Damage_Spread is the attack spread to nearby enemies during the
     * active, so it adds nothing against a single target.
     */
    hits: [{ calc: 'Calc_Passive_Damage', type: 'magic', label: 'Q passive (on-hit)' }],
    onHitWhileActive: true,
    /** Cultivation of Spirit is on-hit magic damage, passive and active alike. */
    propagatesOnHit: true,
    effect(unit) {
      if (!unit.isLearned('q')) return null;
      const dv = unit.spell('q')?.dataValues ?? {};
      const at = (k) => unit.atRank(dv[k], 'q');
      const maxStacks = at('Resource_Max');
      const perAttack = at('Resource_Champion');
      const activeFor = at('Buff_Duration');
      const spreadEfficacy = at('Spread_Onhit_Efficacy');
      if (!(maxStacks > 0) || !(perAttack > 0)) return null;
      const on = (u, s, time) => time <= s.until + 1e-9 || stateActive(u, 'transcendent', time, { attack: true });
      /*
       * One attack under the rule. An attack made while the active is up is
       * empowered; one made while it is down adds Unleash, and the eighth
       * stack is spent at once on activation, so the attacks after it are
       * the empowered ones.
       */
      const attack = (u, key, time) => {
        const s = u.state.counters.get(key) ?? { stacks: 0, until: -Infinity };
        const active = on(u, s, time);
        if (active) s.spreadAt = time;
        else {
          s.stacks = Math.min(maxStacks, s.stacks + perAttack);
          if (s.stacks >= maxStacks) { s.stacks = 0; s.until = time + activeFor; }
        }
        u.state.counters.set(key, s);
        return { active, s };
      };
      return {
        /** The active's on-hit is an on-hit effect: Guinsoo's applies it again. */
        isOnHit: true,
        /*
         * While active her attacks also spread to enemies near the target for
         * Calc_Damage_Spread physical damage -- the same two nearby enemies a
         * hydra's cleave is credited with, and nothing on the target itself.
         */
        extraTargets: 2,
        /*
         * "Each spread attack applies life steal and on-hit effects, with
         * on-hit damage reduced to 30% effectiveness" -- `Spread_Onhit_Efficacy`.
         * The ceiling asks after every on-hit of an attack has fired, so the
         * whole build's on-hit that attack reaches the spread targets at that
         * share. It was missing, and Nashor's, Botrk and her own Q stopped at
         * the attacked enemy.
         */
        spreadsOnHit: ({ unit: u, time }) => {
          const s = u.state.counters.get('yunaraQ');
          return s && s.spreadAt === time && spreadEfficacy > 0
            ? { targets: 2, efficacy: spreadEfficacy, source: 'Q spread (on-hit)' } : null;
        },
        onHit: ({ unit: u, target, time }) => {
          if (!attack(u, 'yunaraQ', time).active) return [];
          const out = [];
          const v = u.abilityDamage('q', 'Calc_Damage', { target });
          if (v > 0) out.push(damage({ amount: v, type: 'magic', source: 'Q active (on-hit)' }));
          const spread = u.abilityDamage('q', 'Calc_Damage_Spread', { target });
          if (spread > 0) {
            out.push(damage({
              // "will critically strike if the triggering attack does".
              amount: spread * 2, type: 'physical', source: 'Q spread', extraTargetsOnly: true,
              canCrit: true,
            }));
            /*
             * A spread that crits carries Vow of the First Lands to the enemy it
             * lands on: bonus magic damage of the passive's share of that
             * critical spread. Confirmed in the practice tool -- the wiki is
             * silent on it. Weighted by crit chance, as the passive is on the
             * attacked enemy.
             */
            const amp = u.evaluate('p', 'Calc_Damage_Amp', { target: null }) ?? 0;
            const critChance = u.stats.totalOf('critChance');
            if (amp > 0 && critChance > 0) {
              out.push(damage({
                amount: spread * 2 * u.stats.critMultiplier() * amp * critChance,
                type: 'magic', source: 'Vow of the First Lands (spread)', extraTargetsOnly: true,
              }));
            }
          }
          return out;
        },
        /*
         * The active's attack speed, for the gap after an attack made while it
         * is up. The ceiling walks its attack chain before any on-hit fires, so
         * that walk keeps its own count under the same rule.
         */
        attackSpeedBonusPct: (ctx) => {
          const { unit: u, time } = ctx;
          const as = u.evaluate('q', 'Calc_Attack_Speed', { target: null }) ?? 0;
          if (!(as > 0)) return 0;
          if (atCeiling(ctx)) return on(u, attack(u, 'yunaraQChain', time).s, time) ? as : 0;
          const s = u.state.counters.get('yunaraQ');
          return s && on(u, s, time) ? as : 0;
        },
      };
    },
    notes: 'The active runs Buff_Duration seconds on eight Unleash, and for the whole '
         + 'Transcendent State; Calc_Damage_Spread hits nearby enemies only.',
  },

  w: {
    /**
     * Arc of Judgment: an impact plus a field that burns over time.
     *
     * `Calc_Damage_Per_Second` is a rate, not the size of a tick. Measured in
     * the practice tool a tick reads 8, against the 33 this treated as one
     * instance and then counted twice -- the field ticks four times a second
     * for a quarter of the rate each. Its damage is the rate across
     * `Linger_Duration`, which is one second, so the whole burn is one
     * `Calc_Damage_Per_Second` and the model was counting two.
     *
     * In the Transcendent State every W is Arc of Ruin instead, whose damage
     * lives on the ultimate's spell as `Calc_RW_Damage` and scales with the
     * ultimate's rank. It used to be dealt once, when the ultimate was cast,
     * beside an Arc of Judgment on every W -- one Ruin per ultimate where the
     * state holds two or three.
     */
    hits: [
      {
        calc: 'Calc_Damage_Initial', type: 'magic', label: 'W Arc of Judgment (impact)',
        notInState: 'transcendent',
      },
      {
        calc: 'Calc_Damage_Per_Second', type: 'magic', label: 'W Arc of Judgment (burn)',
        notInState: 'transcendent',
      },
      {
        calc: 'Calc_RW_Damage', from: 'r', type: 'magic', typeSource: 'stated',
        label: 'W Arc of Ruin', onlyInState: 'transcendent',
      },
    ],
  },

  r: {
    /**
     * Transcend One's Self deals nothing itself: it enters the Transcendent
     * State for Buff_Duration seconds. W becomes Arc of Ruin with its remaining
     * cooldown cut by RW_CDR as the state starts and again as it ends, and Q's
     * active is on throughout -- so W, then the ultimate, then W again.
     */
    hits: [],
    entersState: {
      name: 'transcendent', durationFrom: 'Buff_Duration', cutCooldowns: { w: 'RW_CDR' },
    },
    notes: 'A state, not a hit: its damage is the Arc of Ruin casts it enables.',
  },

  e: {
    hits: [],
    notes: 'Kanmei\'s Steps is move speed; the Transcendent form is a dash.',
  },
});

add('gwen', {
  p: {
    hits: [],
    /**
     * A Thousand Cuts: every attack deals a share of the target's maximum
     * health as magic damage -- 1% plus 0.6% per 100 ability power, in
     * `PercentHealth1000Cuts` -- and so does the centre of every Snip Snip!
     * snip and every Needlework needle. It heals her for part of what it deals.
     *
     * It had no spec. Riot ships passives as prose with no damage markup, so
     * the derived path found nothing to count, and the ability power scaling
     * that makes her an ability power champion was absent: her best simulated
     * builds were all attack damage.
     *
     * How many procs a Q and an R carry is read from Riot's own tooltip values,
     * `PassiveMaxQTooltip` and `PassiveMaxRTooltip`, which are those counts
     * times one proc.
     */
    effect(unit) {
      const per = (u) => u.evaluate('p', 'PercentHealth1000Cuts', { target: null }) ?? 0;
      const one = per(unit);
      if (!(one > 0)) return null;
      const procs = (name) => Math.round((unit.evaluate('p', name, { target: null }) ?? 0) / one);
      const qProcs = procs('PassiveMaxQTooltip');
      const rProcs = procs('PassiveMaxRTooltip');
      const cut = (u, target, n, source) => damage({
        amount: target.maxHealth * per(u) * n, type: 'magic', source,
      });
      return {
        /** An on-hit effect, so Guinsoo's Phantom Hit applies it again. */
        isOnHit: true,
        onHit: ({ unit: u, target }) => [cut(u, target, 1, 'A Thousand Cuts')],
        onAbilityHit: ({ unit: u, target, source }) => {
          const n = source?.startsWith('Q ') ? qProcs : source?.startsWith('R ') ? rProcs : 0;
          return n > 0 ? [cut(u, target, n, `A Thousand Cuts (${source[0]})`)] : [];
        },
        /**
         * Healing: `HealingPercent` of each proc's damage to champions, capped
         * per proc at `HealCap`. Counted over the procs the window holds.
         */
        sustainAmount: ({ unit: u, target, duration = 10 }) => {
          if (!target) return 0;
          const pct = u.evaluate('p', 'HealingPercent', { target: null }) ?? 0;
          const cap = u.evaluate('p', 'HealCap', { target: null }) ?? Infinity;
          const dealt = computeDamage({
            amount: target.maxHealth * per(u), type: 'magic', attacker: u.stats, target,
          }).final;
          const perProc = Math.min(dealt * pct, cap);
          const attacks = 1 + duration * u.stats.totalAttackSpeed();
          const casts = (slot) => (u.isLearned(slot) ? u.castsInWindow(slot, { duration }) : 0);
          return perProc * (attacks + casts('q') * qProcs + casts('r') * rProcs);
        },
      };
    },
  },
});

add('mordekaiser', {
  p: {
    hits: [],
    /**
     * Darkness Rise is a persistent damage aura, which has no `hits`
     * representation. It was previously excluded outright; the effect hook
     * makes it a periodic source like an item aura.
     */
    effect(unit) {
      const p = unit.spell('p');
      if (!((unit.evaluate('p', 'AuraDamagePerStack', { target: null }) ?? 0) > 0)) return null;
      return {
        tick({ unit: u, time }) {
          const last = u.state.counters.get('darknessRise') ?? -Infinity;
          if (time - last < 1) return [];
          u.state.counters.set('darknessRise', time);
          // Read when it ticks, with the finished stat block (see Yunara's passive).
          const perTick = u.evaluate('p', 'AuraDamagePerStack', { target: null }) ?? 0;
          return [damage({ amount: perTick, type: 'magic', source: 'Darkness Rise' })];
        },
      };
    },
    notes: 'Aura activates after landing three attacks or spells on champions, ' +
           'so sustained uptime is the ceiling rather than the average.',
  },
});

add('rammus', {
  p: {
    hits: [],
    /**
     * Spiked Shell: bonus attack damage scaling with armour and magic
     * resistance -- 15% of each, straight from the passive's own `TotalDamage`.
     *
     * This inverts his itemisation. Every one of his abilities deals magic
     * damage, so the candidate filter opened the AP shop and the search built
     * him Rabadon's and Void Staff; without the passive, resistances bought him
     * nothing but survivability and could never compete. Armour is his damage
     * stat, and the conversion has to exist for that to be visible.
     *
     * Evaluated in `onBuild` so the attack damage is present before anything
     * reads it, and re-read rather than hardcoded so a ratio change follows the
     * patch.
     */
    effect(unit) {
      return {
        // Reads armour and magic resist, so it runs after anything that raises them.
        buildOrder: 20,
        onBuild(u) {
          const bonusAd = u.abilityDamage('p', 'TotalDamage', { target: null }) ?? 0;
          if (bonusAd > 0) u.stats.add('attackDamage', bonusAd);
        },
      };
    },
  },
});

add('warwick', {
  p: {
    hits: [],
    /**
     * Eternal Hunger: every basic attack carries bonus magic damage. It is a
     * plain on-hit and most of what makes his attacks hurt, but with no spec it
     * contributed nothing and Warwick read as one of the weakest champions in
     * the roster.
     */
    effect(unit) {
      return {
        onHit: ({ unit: u }) => {
          const v = u.abilityDamage('p', 'OnHitDamage', { target: null }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Eternal Hunger' })] : [];
        },
      };
    },
  },
});

add('nocturne', {
  p: {
    hits: [],
    /**
     * Umbra Blades: on a cooldown, the next attack strikes everything nearby.
     * Attacks shorten that cooldown, which is the whole rhythm of the passive,
     * so the recharge is reduced per attack by AACDR rather than fixed.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const cd = dvAt(spell, 'Cooldown', 1) || 12;
      const perAttack = dvAt(spell, 'AACDR', 1) || 0;
      return {
        extraTargets: 2,
        onHit: ({ unit: u, time, attackIndex }) => {
          const last = u.state.counters.get('umbraBlades') ?? -Infinity;
          // Each attack since the last proc took `perAttack` seconds off.
          const reduced = Math.max(0, cd - perAttack * attackIndex);
          if (time - last < reduced) return [];
          u.state.counters.set('umbraBlades', time);
          const v = u.abilityDamage('p', 'TotalDamageNoCrit', { target: null }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'physical', source: 'Umbra Blades' })] : [];
        },
      };
    },
  },
});

add('olaf', {
  p: {
    hits: [],
    /**
     * Berserker Rage: attack speed scaling with missing health, capped once he
     * is below MaxStatsThreshold. Being at low health is a state rather than a
     * plan, so it is not assumed -- `selfHealthPct` drives it and defaults to
     * full, where the passive correctly grants nothing.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const perMissing = dvAt(spell, 'AttackSpeedPerMissingHPPerc', 1);
      const floor = dvAt(spell, 'MaxStatsThreshold', 1) || 0.3;
      return {
        onBuild(u) {
          const hpPct = u.config?.selfHealthPct ?? 1;
          const missing = Math.min(1 - floor, Math.max(0, 1 - hpPct));
          if (perMissing > 0 && missing > 0) {
            u.stats.add('attackSpeedPct', perMissing * missing * 100);
          }
        },
      };
    },
  },
});

add('orianna', {
  p: {
    hits: [],
    /**
     * Clockwork Windup: bonus magic damage on every attack, rising the more she
     * attacks the same target. `StackMult` is the increase per stack and
     * `StackCount` the cap, so the third attack onward lands at the maximum.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const perStack = dvAt(spell, 'StackMult', 1);
      const maxStacks = dvAt(spell, 'StackCount', 1);
      return {
        onHit: ({ unit: u, attackIndex }) => {
          const base = u.abilityDamage('p', 'TotalDamage', { target: null }) ?? 0;
          if (!(base > 0)) return [];
          const stacks = Math.min(maxStacks, Math.max(0, attackIndex - 1));
          return [damage({
            amount: base * (1 + perStack * stacks),
            type: 'magic',
            source: 'Clockwork Windup',
          })];
        },
      };
    },
  },
});

add('rell', {
  p: {
    hits: [],
    /**
     * Break the Mold: bonus magic damage on hit, and steals resistances. Only
     * the damage is modelled; the steal lowers the target's armour and magic
     * resistance, which the engine expresses as a target debuff rather than
     * something an effect can reach from here.
     */
    effect(unit) {
      return {
        onHit: ({ unit: u }) => {
          const v = u.abilityDamage('p', 'OnHitDamage', { target: null }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Break the Mold' })] : [];
        },
      };
    },
  },
});

add('amumu', {
  p: {
    hits: [],
    /**
     * Cursed Touch: his attacks curse enemies, and cursed enemies take bonus
     * true damage from incoming magic damage. Modelled as an amplifier scoped
     * to magic, which is what it is -- on a champion whose kit is almost
     * entirely magic damage, this is a flat increase to nearly all of it.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const amp = dvAt(spell, 'DamageAmp', 1);
      if (!(amp > 0)) return null;
      return {
        amps: ({ type }) => (type === 'magic' ? [amp] : []),
      };
    },
  },
});

add('jarvaniv', {
  p: {
    hits: [],
    /**
     * Martial Cadence: the first attack on an enemy takes a share of their
     * current health, clamped at both ends, and cannot repeat on that enemy for
     * a few seconds.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const pct = dvAt(spell, 'TooltipCurrentHealthDamage', 1);
      const lo = dvAt(spell, 'MinimumCadenceDamage', 1);
      const hi = dvAt(spell, 'MaximumCadenceDamage', 1);
      // TooltipCooldown is a calculation, which a data-value read never found.
      const cd = unit.specNumber('p', 'TooltipCooldown', 6) || 6;
      if (!(pct > 0)) return null;
      return {
        onHit: ({ unit: u, target, time }) => {
          const last = u.state.counters.get('martialCadence') ?? -Infinity;
          if (time - last < cd) return [];
          u.state.counters.set('martialCadence', time);
          const raw = (target?.currentHealth ?? 0) * pct;
          const amount = Math.min(hi || Infinity, Math.max(lo, raw));
          return amount > 0
            ? [damage({ amount, type: 'physical', source: 'Martial Cadence' })] : [];
        },
      };
    },
  },
});

add('ornn', {
  p: {
    hits: [],
    /**
     * Living Forge: additional bonus armour and magic resistance from all
     * sources, at `BaseStatAmp`. The forging and masterwork half of the passive
     * is a gold mechanic with no combat expression, but the resistance
     * amplification is exact and is most of why he is as durable as he is.
     *
     * Applied to *bonus* resistances only, which is what "from all sources"
     * means here -- his base resistances are not amplified.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const amp = dvAt(spell, 'BaseStatAmp', 1);
      if (!(amp > 0)) return null;
      return {
        buildOrder: 10,
        onBuild(u) {
          const bonusArmor = u.stats.bonusOf('armor');
          const bonusMr = u.stats.bonusOf('magicResist');
          if (bonusArmor > 0) u.stats.add('armor', bonusArmor * amp);
          if (bonusMr > 0) u.stats.add('magicResist', bonusMr * amp);
        },
      };
    },
  },
});

add('bard', {
  p: {
    hits: [],
    /**
     * Traveler's Call: meeps add magic damage to every basic attack. It is most
     * of his attack damage, and without it he sat second from the bottom of the
     * roster. The chime upgrades add an area component whose thresholds are
     * published but whose chime count over a fight is not, so only the base
     * meep damage is modelled.
     */
    effect(unit) {
      return {
        onHit: ({ unit: u }) => {
          const v = u.abilityDamage('p', 'MeepDamageNoChime', { target: null }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Meeps' })] : [];
        },
      };
    },
    notes: 'Chime-upgraded meeps also splash; the chime count over a fight is '
         + 'not published, so only the base meep damage is counted.',
  },
});

add('ksante', {
  /** Path Maker: "@BaseDamage@ + @TotalMaxHealthDamage@ max Health physical damage". */
  w: {
    hits: [
      { dataValue: 'BaseDamage', type: 'physical', typeSource: 'stated', label: 'W Path Maker' },
      { calc: 'TotalMaxHealthDamage', type: 'physical', label: 'W Path Maker' },
    ],
  },
  p: {
    hits: [],
    /**
     * Dauntless Instinct: his abilities mark a target, and his next attack
     * against a marked target takes a share of their maximum health. The share
     * scales with his own resistances -- 1% bare, rising past 7% with 300 bonus
     * of each -- which is what makes stacking defence offensive on him.
     */
    effect(unit) {
      return {
        onHit: ({ unit: u, target, time }) => {
          const armed = u.state.buffs.get('dauntless');
          if (!armed || time < armed.readyAt) return [];
          u.state.buffs.delete('dauntless');
          const pct = u.abilityDamage('p', 'MaxHealthDamagePercent', { target }) ?? 0;
          const amount = (target?.maxHealth ?? 0) * pct;
          return amount > 0
            ? [damage({ amount, type: 'physical', source: 'Dauntless Instinct' })] : [];
        },
        onAbilityCast({ unit: u, time }) {
          u.state.buffs.set('dauntless', { readyAt: time });
        },
      };
    },
  },
});

add('aphelios', {
  p: {
    hits: [],
    /**
     * The Hitman and the Seer: his weapons grant attack damage, attack speed
     * and armour penetration that grow with level. The passive publishes the
     * ends of each range -- 0 and 24 attack damage, 0 and 0.54 attack speed, 0
     * and 27 armour penetration -- and applies the level interpolation
     * somewhere this data does not expose, so the calculations read as constant
     * at every level.
     *
     * Interpolated linearly across levels 1 to 18, which reproduces both
     * published endpoints. That is a choice, not Riot's arithmetic, and it is
     * the reason Aphelios previously sat last in the roster on 68 potential
     * damage: none of these bonuses existed at all.
     *
     * His five weapons are a separate gap. Each has its own attack and ability
     * on its own bin entry, and none of them is modelled.
     */
    effect(unit) {
      const frac = Math.max(0, Math.min(1, (unit.level - 1) / 17));
      const at = (name) => (unit.abilityDamage('p', name, { target: null }) ?? 0) * frac;
      return {
        onBuild(u) {
          const ad = at('AttackDamageMax');
          const as = at('AttackSpeedMax');
          const pen = at('ArPenBonusMax');
          if (ad > 0) u.stats.add('attackDamage', ad);
          if (as > 0) u.stats.add('attackSpeedPct', as);
          if (pen > 0) u.stats.add('lethality', pen);
        },
      };
    },
    notes: 'Weapon-specific attacks and abilities are not modelled; only the '
         + 'level-scaled passive bonuses are.',
  },
});

add('kaisa', {
  p: {
    hits: [],
    /**
     * Second Skin: her attacks and her allies' impairments apply Plasma, each
     * stack raising the damage the next application deals, and at maximum
     * stacks the plasma detonates for a share of the target's current health.
     *
     * This is most of her damage and none of it existed: the passive carried no
     * damage classification, so `PBaseDamage`, `PCurrentPerStackDamage` and
     * `PExecutePercentage` were all sitting unread.
     */
    effect(unit) {
      const spell = unit.spell('p');
      const maxStacks = dvAt(spell, 'PMaxStacks', 1) || 4;
      const cap = dvAt(spell, 'PDamageCap', 1) || Infinity;
      return {
        onHit: ({ unit: u, target, attackIndex }) => {
          const base = u.abilityDamage('p', 'PBaseDamage', { target }) ?? 0;
          const perStack = u.abilityDamage('p', 'PCurrentPerStackDamage', { target }) ?? 0;
          if (!(base > 0)) return [];

          // One stack per attack; the detonation spends them, so the count cycles.
          const stacks = Math.max(0, attackIndex - 1) % (maxStacks + 1);
          const out = [damage({
            amount: Math.min(cap, base + perStack * stacks),
            type: 'magic',
            source: 'Plasma',
          })];

          /*
           * At maximum stacks the plasma detonates for a share of current
           * health, then the stacks reset -- so it lands once every
           * maxStacks + 1 attacks rather than on every one.
           */
          if (attackIndex > maxStacks && attackIndex % (maxStacks + 1) === 0) {
            // A share of *missing* health (League of Legends Wiki); current health was read.
            const pct = u.abilityDamage('p', 'PExecutePercentage', { target }) ?? 0;
            const missing = Math.max(0, (target?.maxHealth ?? 0) - (target?.currentHealth ?? 0));
            const execute = missing * pct;
            if (execute > 0) {
              out.push(damage({ amount: execute, type: 'magic', source: 'Plasma detonation' }));
            }
          }
          return out;
        },
      };
    },
  },
});

add('kaisa', {
  // Supercharge: "Attacks reduce this Ability's Cooldown by @Effect4Amount@ seconds."
  e: { hits: [], refundOnHit: { perAttack: 'Effect4Amount' } },
});

export const KIT_SPECS = SPECS;
