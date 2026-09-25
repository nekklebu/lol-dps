import { defineAbilities, damage, atCeiling } from '../schema.js';
import { ENGINE_ASSUMPTIONS } from '../../engine/constants.js';

/**
 * Champion passives whose damage Riot ships only in calculations.
 *
 * Passives carry no damage markup in their tooltips, so the derived path finds
 * nothing to count and a passive with no hand spec contributes nothing. An
 * audit of every champion for passive damage calculations that no spec read
 * found twenty-two. These are the ones that decide how a champion fights: a
 * bleed, a venom, a fixed-rate gun, a crit conversion, a charged attack.
 *
 * Every magnitude is read from the passive's own calculations and data values.
 */

const SPECS = [];
const add = (champion, abilities) => { SPECS.push(defineAbilities({ champion, abilities })); };

/** A passive data value at its first rank (passives have no ranks). */
const pdv = (unit, name, fallback = 0) => {
  const v = unit.champion.passive?.dataValues?.[name];
  if (!Array.isArray(v)) return typeof v === 'number' ? v : fallback;
  return v[v.length >= 7 ? 1 : 0] ?? fallback;
};

/**
 * A bleed that stacks on hits and refreshes on each, dealing each stack's
 * damage per second for as long as it runs.
 *
 * Settled at every hit for the time since the last one: exact in the
 * simulator, and exact in the ceiling because both walk hits in time order. The
 * stretch after the last hit in a window is left out, which understates a
 * bleed by at most one refresh's worth.
 */
function stackingBleed({ key, maxStacks, duration, type, source }, perStackPerSecond) {
  return {
    hit({ unit: u, time }) {
      const s = u.state.counters.get(key) ?? { stacks: 0, last: time, until: time };
      const dt = Math.max(0, Math.min(time, s.until) - s.last);
      const amount = s.stacks * perStackPerSecond(u) * dt;
      s.stacks = Math.min(maxStacks, (time > s.until ? 0 : s.stacks) + 1);
      s.last = time;
      s.until = time + duration;
      u.state.counters.set(key, s);
      return amount > 0 ? [damage({ amount, type, source })] : [];
    },
    stacks: (u) => u.state.counters.get(key)?.stacks ?? 0,
    reset: (u) => u.state.counters.delete(key),
  };
}

/* ═══════════════════════════════════════════════════════════════ Jhin */

add('jhin', {
  p: {
    hits: [],
    /**
     * Whisper. Jhin's attack speed is fixed -- his record's attack speed ratio
     * is zero, so items never raised it -- but it grows with level by
     * `PercentAttackSpeedPerLevel`, which was not applied, so he attacked at
     * his level 1 rate at level 18. Crit chance and bonus attack speed become
     * attack damage instead (`TotalADPercent`), his critical strikes deal
     * `CritReductionPercent` less, and he fires `MaxAmmo` shots before a
     * `ReloadTime` reload. The last shot always critically strikes and
     * executes for `FourthShotExecutePercent` of missing health.
     *
     * None of it was modelled: Jhin was a normal marksman with a fixed attack
     * speed and no passive.
     */
    effect(unit) {
      const ammo = pdv(unit, 'MaxAmmo', 4);
      const reload = pdv(unit, 'ReloadTime', 2.5);
      const perLevel = pdv(unit, 'PercentAttackSpeedPerLevel');
      const critCut = pdv(unit, 'CritReductionPercent');
      return {
        // After every other attack damage source and conversion, before Rabadon's.
        buildOrder: 25,
        onBuild(u) {
          if (perLevel > 0) {
            u.stats.add('attackSpeedMultiplicative', perLevel * ENGINE_ASSUMPTIONS.growthCurve(u.level));
          }
          const pct = u.evaluate('p', 'TotalADPercent', { target: null }) ?? 0;
          if (pct > 0) u.stats.add('attackDamage', u.stats.totalOf('attackDamage') * pct);
          if (critCut > 0) u.stats.critDamageMod *= 1 - critCut;
        },
        /** The reload after the last shot, whatever the attack speed. */
        attackGap: ({ attackIndex }) => (attackIndex % ammo === 0 ? reload : undefined),
        /*
         * The fourth shot: a guaranteed critical strike -- only the share of
         * it the expected-crit attack did not already count -- plus the
         * missing-health execute.
         */
        onHit: ({ unit: u, target, attackIndex }) => {
          if (attackIndex % ammo !== 0) return [];
          const crit = Math.min(1, u.stats.totalOf('critChance'));
          const guaranteed = u.autoAttackDamage() * (u.stats.critMultiplier() - 1) * (1 - crit);
          const execute = (u.evaluate('p', 'FourthShotExecutePercent', { target: null }) ?? 0)
            * (target.missingHealth?.() ?? 0);
          const amount = guaranteed + execute;
          return amount > 0 ? [damage({ amount, type: 'physical', source: 'Whisper (fourth shot)' })] : [];
        },
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Ashe */

add('ashe', {
  p: {
    hits: [],
    /**
     * Frost Shot. Ashe's critical strikes deal no bonus damage -- her record's
     * crit multiplier is 1.0 -- and instead every attack deals bonus physical
     * damage worth her crit chance of the attack, plus crit damage bonuses such
     * as Infinity Edge's. That is the same expected value a normal marksman
     * gets from crit, paid on every attack; without it crit was worth nothing
     * at all to Ashe.
     */
    effect() {
      return {
        // Sized by the attack, so a Runaan's bolt carries its share, not all of it.
        scalesWithAttack: true,
        onHit: ({ unit: u }) => {
          const crit = Math.min(1, u.stats.totalOf('critChance'));
          if (!(crit > 0)) return [];
          const amount = u.autoAttackDamage() * crit * (1 + (u.stats.bonus.critDamage ?? 0));
          return [damage({ amount, type: 'physical', source: 'Frost Shot' })];
        },
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Darius */

add('darius', {
  p: {
    hits: [],
    /**
     * Hemorrhage: attacks and damaging abilities stack a bleed, up to
     * `MaxStacks`, each stack dealing `BleedDamagePerStack` over
     * `BleedDuration`. At full stacks Noxian Might grants
     * `NoxianMightBonusAD`, and while it lasts his attacks keep the stacks at
     * full, so it holds for as long as he keeps hitting.
     *
     * Noxian Might is a stat, and stats are fixed while a window runs, so it is
     * applied at the share of the window it covers: all of it after the stacks
     * are built, which takes his opening abilities and about two attacks.
     */
    effect(unit) {
      const maxStacks = pdv(unit, 'MaxStacks', 5);
      const duration = pdv(unit, 'BleedDuration', 5);
      const bleed = stackingBleed({
        key: 'hemorrhage', maxStacks, duration, type: 'physical', source: 'Hemorrhage',
      }, (u) => (u.evaluate('p', 'BleedDamagePerStack', { target: null }) ?? 0) / duration);
      return {
        onHit: (ctx) => bleed.hit(ctx),
        onAbilityHit: (ctx) => bleed.hit(ctx),
        onKill: ({ unit: u }) => bleed.reset(u),
        buildOrder: 25,
        onBuild(u) {
          const might = u.evaluate('p', 'NoxianMightBonusAD', { target: null }) ?? 0;
          const window = u.config?.duration ?? 10;
          const ramp = 2 / Math.max(0.2, u.stats.totalAttackSpeed());
          const share = Math.max(0, 1 - ramp / window);
          if (might > 0 && share > 0) u.stats.add('attackDamage', might * share);
        },
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════ Brand, Lillia, Briar */

add('brand', {
  p: {
    hits: [],
    /*
     * Blaze: each ability hit adds a stack, up to three, each burning
     * PercentHealthDamage% of maximum health over four seconds. At three the
     * target detonates two seconds later for ExplosionDamage of its maximum
     * health. None of it was modelled. The ceiling keeps three stacks burning
     * and detonates once.
     */
    effect(unit) {
      const pct = pdv(unit, 'PercentHealthDamage', 0) / 100;
      const lasts = 4;
      const st = (u) => u.state.counters.get('blaze') ?? { stacks: 0, until: -Infinity, detonateAt: Infinity };
      return {
        onAbilityHit({ unit: u, time, source, ceiling }) {
          if (ceiling || source?.startsWith('P ')) return [];
          const s = st(u);
          if (time > s.until) s.stacks = 0;
          s.stacks = Math.min(3, s.stacks + 1);
          s.until = time + lasts;
          if (s.stacks === 3 && s.detonateAt === Infinity) s.detonateAt = time + 2;
          u.state.counters.set('blaze', s);
          return [];
        },
        tick({ unit: u, target, time, ceiling }, dt) {
          if (!target) return [];
          const out = [];
          const s = st(u);
          const stacks = ceiling ? 3 : (time <= s.until ? s.stacks : 0);
          if (stacks > 0 && pct > 0) {
            out.push(damage({ amount: stacks * pct * target.maxHealth * dt / lasts, type: 'magic', source: 'P Blaze' }));
          }
          const due = ceiling ? 2 : s.detonateAt;
          if (time + 1e-9 >= due && !u.state.counters.get('blazeDetonated')) {
            u.state.counters.set('blazeDetonated', true);
            s.stacks = 0;
            u.state.counters.set('blaze', s);
            const v = u.evaluate('p', 'ExplosionDamage', { target: null }) ?? 0;
            if (v > 0) out.push(damage({ amount: v * target.maxHealth, type: 'magic', source: 'P Blaze (detonation)' }));
          }
          return out;
        },
        onKill: ({ unit: u }) => { u.state.counters.delete('blaze'); u.state.counters.delete('blazeDetonated'); },
      };
    },
  },
});

add('lillia', {
  p: {
    hits: [],
    /*
     * Dream-Laden Bough: an ability hit burns DotPercentTotal% of maximum
     * health over Duration seconds, refreshed rather than stacked. It was not
     * modelled. The ceiling keeps it burning.
     */
    effect(unit) {
      const lasts = pdv(unit, 'Duration', 3);
      return {
        onAbilityHit({ unit: u, time, source, ceiling }) {
          if (!ceiling && !source?.startsWith('P ')) u.state.counters.set('lilliaDot', time + lasts);
          return [];
        },
        tick({ unit: u, target, time, ceiling }, dt) {
          if (!target || (!ceiling && time > (u.state.counters.get('lilliaDot') ?? -Infinity))) return [];
          const pct = (u.evaluate('p', 'DotPercentTotal', { target: null }) ?? 0) / 100;
          return pct > 0 ? [damage({ amount: pct * target.maxHealth * dt / lasts, type: 'magic', source: 'P Dream-Laden Bough' })] : [];
        },
        onKill: ({ unit: u }) => u.state.counters.delete('lilliaDot'),
      };
    },
  },
});

add('briar', {
  p: {
    hits: [],
    /*
     * Crimson Curse: her attacks and abilities apply a bleed, up to
     * MaxBleedStacks, lasting BleedDuration from the last. One stack bleeds
     * the per-second calculation; each further stack adds BleedPercentAdd of
     * it. It was not modelled. The ceiling bleeds at full stacks.
     */
    effect(unit) {
      const lasts = pdv(unit, 'BleedDuration', 5);
      const max = pdv(unit, 'MaxBleedStacks', 5);
      const add = pdv(unit, 'BleedPercentAdd', 0.25);
      const stack = ({ unit: u, time, ceiling, source }) => {
        if (ceiling || source?.startsWith('P ')) return [];
        const s = u.state.counters.get('crimsonCurse') ?? { stacks: 0, until: -Infinity };
        if (time > s.until) s.stacks = 0;
        s.stacks = Math.min(max, s.stacks + 1);
        s.until = time + lasts;
        u.state.counters.set('crimsonCurse', s);
        return [];
      };
      return {
        onHit: stack,
        onAbilityHit: stack,
        tick({ unit: u, target, time, ceiling }, dt) {
          const s = u.state.counters.get('crimsonCurse');
          const stacks = ceiling ? max : (s && time <= s.until ? s.stacks : 0);
          if (!(stacks > 0)) return [];
          const perSecond = u.evaluate('p', '{15da76ad}', { target: null }) ?? 0;
          const amount = perSecond * (1 + add * (stacks - 1)) * dt;
          return amount > 0 ? [damage({ amount, type: 'physical', source: 'P Crimson Curse' })] : [];
        },
        onKill: ({ unit: u }) => u.state.counters.delete('crimsonCurse'),
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Twitch */

add('twitch', {
  p: {
    hits: [],
    /**
     * Deadly Venom: each attack adds a stack, up to `MaxStacks`, every stack
     * dealing `DamagePerSecond` true damage each second for `Duration`. Venom
     * Cask applies a stack too. It was absent, so Twitch's true damage -- and
     * the reason he shreds tanks -- was missing.
     */
    effect(unit) {
      const venom = stackingBleed({
        key: 'deadlyVenom', maxStacks: pdv(unit, 'MaxStacks', 6), duration: pdv(unit, 'Duration', 6),
        type: 'true', source: 'Deadly Venom',
      }, (u) => u.evaluate('p', 'DamagePerSecond', { target: null }) ?? 0);
      return {
        onHit: (ctx) => venom.hit(ctx),
        onAbilityHit: (ctx) => (ctx.source?.startsWith('W ') ? venom.hit(ctx) : []),
        onKill: ({ unit: u }) => venom.reset(u),
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Talon */

add('talon', {
  p: {
    hits: [],
    /**
     * Blade's End: each ability hit wounds -- both passes of Rake and of
     * Shadow Assault count -- and at three wounds his next attack makes the
     * target bleed for `BleedDamage` over `BleedDuration`, during which no
     * wound can be applied. The bleed is the payoff of his whole combo and was
     * not modelled.
     */
    effect(unit) {
      const lockout = pdv(unit, 'BleedDuration', 2);
      const state = (u) => u.state.counters.get('talonWound') ?? { stacks: 0, lockedUntil: -Infinity };
      return {
        onAbilityHit: ({ unit: u, time, source }) => {
          const s = state(u);
          if (time < s.lockedUntil) return [];
          const passes = source?.startsWith('W ') || source?.startsWith('R ') ? 2 : 1;
          s.stacks = Math.min(3, s.stacks + passes);
          u.state.counters.set('talonWound', s);
          return [];
        },
        onHit: ({ unit: u, time }) => {
          const s = state(u);
          if (s.stacks < 3) return [];
          s.stacks = 0;
          s.lockedUntil = time + lockout;
          u.state.counters.set('talonWound', s);
          const v = u.evaluate('p', 'BleedDamage', { target: null }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'physical', source: "Blade's End" })] : [];
        },
        onKill: ({ unit: u }) => u.state.counters.delete('talonWound'),
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Volibear */

add('volibear', {
  p: {
    hits: [],
    /**
     * The Relentless Storm: every damaging attack or ability adds a stack, up
     * to `BounceCounterMax`, each worth `AttackSpeedCalc` attack speed; at full
     * stacks his attacks call down `ChainLightningDamage` on the target and
     * chain to enemies near it. Neither half was modelled.
     */
    effect(unit) {
      const maxStacks = pdv(unit, 'BounceCounterMax', 5);
      const lasts = pdv(unit, 'BuffDuration', 6);
      const stackUp = (u, key, time) => {
        const s = u.state.counters.get(key) ?? { n: 0, last: -Infinity };
        if (time - s.last > lasts) s.n = 0;
        const before = s.n;
        s.n = Math.min(maxStacks, s.n + 1);
        s.last = time;
        u.state.counters.set(key, s);
        return before;
      };
      const perStack = (u) => u.evaluate('p', 'AttackSpeedCalc', { target: null }) ?? 0;
      return {
        /** The chain reaches enemies beside the target, as a hydra's cleave does. */
        extraTargets: 2,
        onAbilityHit: ({ unit: u, time }) => { stackUp(u, 'voliStorm', time); return []; },
        onHit: ({ unit: u, time }) => {
          if (stackUp(u, 'voliStorm', time) < maxStacks) return [];
          const v = u.evaluate('p', 'ChainLightningDamage', { target: null }) ?? 0;
          if (!(v > 0)) return [];
          return [
            damage({ amount: v, type: 'magic', source: 'Lightning Claws' }),
            damage({ amount: v * 2, type: 'magic', source: 'Lightning Claws (chain)', extraTargetsOnly: true }),
          ];
        },
        /*
         * The stacks' attack speed, for the gap after each attack. The ceiling
         * walks its attack chain first and counts attacks only there.
         */
        attackSpeedBonusPct: (ctx) => {
          const { unit: u, time, attackIndex } = ctx;
          const n = atCeiling(ctx)
            ? Math.min(maxStacks, attackIndex ?? 0)
            : (u.state.counters.get('voliStorm')?.n ?? 0);
          return n > 0 ? perStack(u) * n : 0;
        },
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Ziggs */

add('ziggs', {
  p: {
    hits: [],
    /**
     * Short Fuse: every `cooldown` seconds his next attack deals `TotalDamage`
     * bonus magic damage, and each ability he casts takes `SpellCdr` seconds
     * off the wait. For a champion who casts constantly that is an empowered
     * attack every few seconds, and it was not modelled.
     */
    effect(unit) {
      const cd = unit.champion.passive?.cooldown?.[1] ?? unit.champion.passive?.cooldown?.[0] ?? 12;
      const state = (u) => u.state.counters.get('shortFuse') ?? { readyAt: 0 };
      return {
        onAbilityCast: ({ unit: u }) => {
          const s = state(u);
          s.readyAt -= u.evaluate('p', 'SpellCdr', { target: null }) ?? 0;
          u.state.counters.set('shortFuse', s);
        },
        onHit: ({ unit: u, time }) => {
          const s = state(u);
          if (time < s.readyAt - 1e-9) return [];
          s.readyAt = time + cd;
          u.state.counters.set('shortFuse', s);
          const v = u.evaluate('p', 'TotalDamage', { target: null }) ?? 0;
          return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Short Fuse' })] : [];
        },
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Aurora */

add('aurora', {
  p: {
    hits: [],
    /**
     * Spirit Abjuration: attacks and abilities stack a target up to three
     * times, stacks lasting `DebuffDuration`, and the third consumes them for
     * `ProcDamage` of the target's maximum health as magic damage.
     */
    effect(unit) {
      const lasts = pdv(unit, 'DebuffDuration', 4);
      const hit = ({ unit: u, target, time }) => {
        const s = u.state.counters.get('abjuration') ?? { n: 0, last: -Infinity };
        if (time - s.last > lasts) s.n = 0;
        s.n += 1;
        s.last = time;
        if (s.n < 3) { u.state.counters.set('abjuration', s); return []; }
        u.state.counters.set('abjuration', { n: 0, last: time });
        const pct = u.evaluate('p', 'ProcDamage', { target: null }) ?? 0;
        return pct > 0 ? [damage({ amount: pct * target.maxHealth, type: 'magic', source: 'Spirit Abjuration' })] : [];
      };
      return {
        onHit: hit,
        onAbilityHit: hit,
        onKill: ({ unit: u }) => u.state.counters.delete('abjuration'),
      };
    },
  },
});

/* ═══════════════════════════════════════════════════════════════ Naafiri */

add('naafiri', {
  p: {
    hits: [],
    /**
     * We Are More: packmates, `PackmateCap` of them by level, attack whatever
     * she attacks, each hit worth `PackmateTotalDamage` physical damage at
     * `PackmateBaseAS` attacks a second. The pack is a large share of her
     * sustained damage and was absent.
     */
    effect(unit) {
      const rate = pdv(unit, 'PackmateBaseAS', 0.688);
      if (!(rate > 0)) return null;
      return {
        tick: ({ unit: u, time }) => {
          const last = u.state.counters.get('pack') ?? -Infinity;
          if (time - last < 1 / rate) return [];
          u.state.counters.set('pack', time);
          const count = u.evaluate('p', 'PackmateCap', { target: null }) ?? 0;
          const each = u.evaluate('p', 'PackmateTotalDamage', { target: null }) ?? 0;
          const amount = count * each;
          return amount > 0 ? [damage({ amount, type: 'physical', source: 'Packmates' })] : [];
        },
      };
    },
  },
});

export const DAMAGE_PASSIVE_SPECS = SPECS;
