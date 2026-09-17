import { defineAbilities, damage } from '../schema.js';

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
      const amp = unit.evaluate('p', 'Calc_Damage_Amp', { target: null }) ?? 0;
      if (!(amp > 0)) return null;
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
     * Cultivation of Spirit is an on-hit ability, not a cast-once nuke.
     *   Passive: Calc_Passive_Damage magic damage on every attack.
     *   Active:  consumes Unleash for Calc_Attack_Speed and adds Calc_Damage
     *            magic damage on-hit for the duration.
     * Calc_Damage_Spread is the attack spread to nearby enemies during the
     * active, so it adds nothing against a single target.
     */
    hits: [
      { calc: 'Calc_Passive_Damage', type: 'magic' },
      { calc: 'Calc_Damage', type: 'magic' },
    ],
    onHitWhileActive: true,
    /** Cultivation of Spirit is on-hit magic damage, passive and active alike. */
    propagatesOnHit: true,
    effect(unit) {
      const q = unit.spell('q');
      const rank = unit.rankOf('q');
      const as = unit.evaluate('q', 'Calc_Attack_Speed', { target: null }) ?? 0;
      if (!(as > 0)) return null;
      return {
        /** The active's attack speed is a large part of her damage. */
        onBuild(u) {
          if (u.config?.yunaraQActive !== false) u.stats.add('attackSpeedPct', as);
        },
        buffDuration: dvAt(q, 'Buff_Duration', rank),
      };
    },
    notes: 'Calc_Damage applies only while the active is up; Calc_Damage_Spread ' +
           'hits nearby enemies and contributes nothing single-target.',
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
     */
    hits: [
      { calc: 'Calc_Damage_Initial', type: 'magic' },
      { calc: 'Calc_Damage_Per_Second', type: 'magic' },
    ],
    notes: 'Transcendent State replaces this with Arc of Ruin, whose damage ' +
           'lives on R as Calc_RW_Damage.',
  },

  r: {
    /**
     * Transcend One's Self is a state change, but it carries the empowered W
     * (Arc of Ruin) damage on its own spell: Calc_RW_Damage, built from
     * RW_Damage_Base with RW_ADRatio 1.2 and RW_APRatio 0.75.
     *
     * W's tooltip references it as @Spell.YunaraR:Calc_RW_Damage@, so the
     * calculation belongs to R and is credited here.
     */
    hits: [{ calc: 'Calc_RW_Damage', type: 'magic', typeSource: 'stated' }],
    notes: 'Damage is the empowered Arc of Ruin cast during the Transcendent ' +
           'State, which lasts Buff_Duration seconds.',
  },

  e: {
    hits: [],
    notes: 'Kanmei\'s Steps is move speed; the Transcendent form is a dash.',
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
      const perTick = unit.evaluate('p', 'AuraDamagePerStack', { target: null }) ?? 0;
      if (!(perTick > 0)) return null;
      return {
        tick({ unit: u, time }) {
          const last = u.state.counters.get('darknessRise') ?? -Infinity;
          if (time - last < 1) return [];
          u.state.counters.set('darknessRise', time);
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
      const cd = dvAt(spell, 'TooltipCooldown', 1) || 6;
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

          // One stack per attack, so the count rises until it caps.
          const stacks = Math.min(maxStacks, Math.max(0, attackIndex - 1));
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
            const pct = u.abilityDamage('p', 'PExecutePercentage', { target }) ?? 0;
            const execute = (target?.currentHealth ?? 0) * pct;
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

export const KIT_SPECS = SPECS;
