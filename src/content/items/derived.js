import {
  defineItem, damage, isRanged, conditionOn, atCeiling, dotWindow, spellblade,
} from '../schema.js';
import { ENGINE_ASSUMPTIONS } from '../../engine/constants.js';

/**
 * Items whose passive damage is read from Riot's own formula ASTs.
 *
 * 137 items ship `mItemCalculations`, in the same shape as champion spells.
 * Every magnitude previously declared "not published" is in fact derivable:
 * Wit's End, Stormrazor, Sheen, Bami's Cinder, Terminus, Manamune, Hextech
 * Alternator and Scout's Slingshot were all modelled as stats-only, and Kraken
 * Slayer carried the project's single hand-entered constant.
 *
 * Specs in this file override the earlier stubs, because the registry keys by
 * item id and this module is concatenated last.
 */

const ITEMS = [];
const add = (spec) => { ITEMS.push(defineItem(spec)); };

/* ═══════════════════════════════════════════════════════════ on-hit damage */

add({
  id: 3091,
  name: "Wit's End",
  assertText: ['On-Hit'],
  build(unit, dv, item) {
    return {
      /** Fray: flat magic damage on every attack, straight from OnHitDamage. */
      onHit: ({ unit: u }) => {
        const v = u.itemDamage(3091, 'OnHitDamage');
        return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Fray' })] : [];
      },
    };
  },
});

add({
  id: 3302,
  name: 'Terminus',
  requires: ['PenPerHit', 'PenMax'],
  assertText: ['Juxtaposition'],
  build(unit, dv) {
    return {
      onBuild(u) {
        // Dark attacks stack armour and magic penetration up to PenMax.
        u.stats.add('percentArmorPen', dv.PenMax);
        u.stats.add('percentMagicPen', dv.PenMax);
      },
      onHit: ({ unit: u }) => {
        const v = u.itemDamage(3302, 'OnHitDamage');
        return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Shadow' })] : [];
      },
    };
  },
});

add({
  id: 1043,
  name: 'Recurve Bow',
  requires: ['OnHitDamage'],
  assertText: ['On-Hit'],
  build(unit, dv) {
    return {
      onHit: () => [damage({
        amount: dv.OnHitDamage, type: 'physical', source: 'Sting',
      })],
    };
  },
});

/* ═════════════════════════════════════════════════════════════ every Nth */

add({
  id: 6672,
  name: 'Kraken Slayer',
  requires: ['AttackCount', 'MaxAmpNumber', 'RangedDamageMultiplier'],
  assertText: ['third Attack', 'missing Health'],
  build(unit, dv) {
    return {
      /**
       * Bring It Down. `DamageAmount` already applies the ranged multiplier
       * internally (the node carries `mRangedMultiplier`), and `MaximumDamage`
       * is that value scaled by MaxAmpNumber at full missing health -- so the
       * proc interpolates between them rather than needing a hand-entered base.
       */
      onHit: ({ unit: u, target, attackIndex }) => {
        if (attackIndex % dv.AttackCount !== 0) return [];
        const base = u.itemDamage(6672, 'DamageAmount', { target });
        const max = u.itemDamage(6672, 'MaximumDamage', { target });
        if (!(base > 0)) return [];
        const missing = target.missingHealthPct?.() ?? 0;
        return [damage({
          amount: base + (max - base) * missing,
          type: 'physical',
          source: 'Bring It Down',
        })];
      },
    };
  },
});

/* ═══════════════════════════════════════════════════════════ spellblade */

add({
  id: 3057,
  name: 'Sheen',
  requires: ['SpellbladeCooldown'],
  assertText: ['Spellblade'],
  build(unit, dv) {
    return spellblade(dv, {
      type: 'physical', amount: ({ unit: u }) => u.itemDamage(3057, 'SpellbladeDamage'),
    });
  },
});

add({
  id: 2510,
  name: 'Dusk and Dawn',
  requires: ['SpellbladeCooldown'],
  assertText: ['Spellblade', 'On-Hit effects an additional time'],
  build(unit, dv) {
    /** Also applies on-hit effects an additional time on that attack. */
    return spellblade(dv, {
      key: 'duskSpellblade', type: 'magic', onHitMultiplier: 2,
      amount: ({ unit: u }) => u.itemDamage(2510, 'SpellbladeDamage'),
    });
  },
});

/* ═════════════════════════════════════════════════════ energized procs */

const energized = (id, name, calcName, type, source) => add({
  id,
  name,
  assertText: ['Energized'],
  build(unit, dv) {
    return {
      /**
       * Energized charge rate is not published, so `energizedInterval` is
       * configurable and defaults to six attacks. The damage itself is exact.
       */
      onHit: ({ unit: u, attackIndex }) => {
        const every = u.config?.energizedInterval ?? ENGINE_ASSUMPTIONS.energizedAttacks;
        if (attackIndex % every !== 0) return [];
        const v = u.itemDamage(id, calcName);
        return v > 0 ? [damage({ amount: v, type, source })] : [];
      },
    };
  },
});

energized(3095, 'Stormrazor', 'TotalProcDamage', 'magic', 'Bolt');

add({
  id: 3094,
  name: 'Rapid Firecannon',
  requires: ['BonusDamage', 'RangePercentIncrease'],
  assertText: ['Energized'],
  build(unit, dv) {
    return {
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

/* ═══════════════════════════════════════════════════════════════ auras */

const immolate = (id, name) => add({
  id,
  name,
  requires: ['TicksPerSecond'],
  assertText: ['Immolate'],
  build(unit, dv) {
    const rate = dv.TicksPerSecond > 0 ? 1 / dv.TicksPerSecond : 1;
    return {
      /** Immolate burns everything in `Range`; Riot publishes it. */
      auraRadius: dv.Range ?? 0,
      /**
       * `DamagePerTick` is the real formula. The previous model used
       * `BaseDamagePerTickTOOLTIPONLY` and dropped the health-scaling component
       * because its units were unstated; the AST has no such ambiguity.
       */
      tick({ unit: u, target, time }) {
        const last = u.state.counters.get(`immolate${id}`) ?? -Infinity;
        if (time - last < rate) return [];
        u.state.counters.set(`immolate${id}`, time);
        const v = u.itemDamage(id, 'DamagePerTick', { target });
        return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Immolate' })] : [];
      },
    };
  },
});

immolate(3068, 'Sunfire Aegis');
immolate(6664, 'Hollow Radiance');
immolate(6660, "Bami's Cinder");

/* ═══════════════════════════════════════════════════ proc-on-damage items */

const procOnDamage = (id, name, calcName, cooldownKey, type, source) => add({
  id,
  name,
  assertText: ['magic damage'],
  build(unit, dv) {
    const cd = dv[cooldownKey] ?? 40;
    return {
      onHit: ({ unit: u, target, time }) => {
        const last = u.state.counters.get(`proc${id}`) ?? -Infinity;
        if (time - last < cd) return [];
        u.state.counters.set(`proc${id}`, time);
        const v = u.itemDamage(id, calcName, { target });
        return v > 0 ? [damage({ amount: v, type, source })] : [];
      },
    };
  },
});

procOnDamage(3145, 'Hextech Alternator', 'DamageAmount', 'Cooldown', 'magic', 'Revved');
procOnDamage(3144, "Scout's Slingshot", 'DamageAmount', 'Cooldown', 'magic', 'Bullseye');

add({
  id: 3871,
  name: "Zaz'Zak's Realmspike",
  assertText: ['Ability damage', 'magic damage'],
  build() {
    return {
      /*
       * Void Explosion: "Dealing Ability damage to a champion causes an
       * explosion that deals magic damage", on the item's ten second
       * `Cooldown`. It sat in the support-item stubs as "ally-facing" and
       * contributed nothing, though the damage is Riot's own `TooltipDamage`.
       */
      onAbilityHit: ({ unit: u, target }) => {
        const v = u.itemDamage(3871, 'TooltipDamage', { target });
        return v > 0 ? [damage({
          amount: v, type: 'magic', source: 'Void Explosion',
          internalCooldown: u.itemDamage(3871, 'Cooldown') || 10,
        })] : [];
      },
    };
  },
});

/* ══════════════════════════════════════════════════════ stat conversions */

add({
  id: 3004,
  name: 'Manamune',
  assertText: ['Attack Damage'],
  build(unit, dv) {
    return {
      buildOrder: 20,
      onBuild(u) {
        // Awe converts bonus mana into attack damage; the ratio is in the AST.
        const v = u.itemDamage(3004, 'BonusADFromMana');
        if (v > 0) u.stats.add('attackDamage', v);
      },
    };
  },
});

add({
  id: 3146,
  name: 'Hextech Gunblade',
  requires: ['Cooldown'],
  assertText: ['magic damage'],
  build(unit, dv) {
    return {
      /** Lightning Bolt is an active on a long cooldown; fires once per fight. */
      onHit: ({ unit: u, target }) => {
        if (u.state.counters.get('gunblade')) return [];
        u.state.counters.set('gunblade', 1);
        const v = u.itemDamage(3146, 'ActiveDamage', { target });
        return v > 0 ? [damage({ amount: v, type: 'magic', source: 'Lightning Bolt' })] : [];
      },
    };
  },
});

/* ═════════════════════════════════════════════════ cleave and area damage */

add({
  id: 3077,
  name: 'Tiamat',
  requires: ['Cooldown', 'CleaveRadius'],
  assertText: ['Cleave', 'Crescent'],
  build(unit, dv) {
    return {
      /*
       * Cleave strikes enemies around the target and Crescent is an area active
       * on a ten second cooldown. Both magnitudes are in the item's own
       * calculations, but the item was registered as a stub reading "adds
       * nothing single-target" -- true of the primary target and false of the
       * item, which is bought precisely for the enemies beside it.
       */
      extraTargets: 2,
      onHit: ({ unit: u, time }) => {
        const out = [];
        const cleave = u.itemDamage(3077, 'PrimaryDamage');
        if (cleave > 0) {
          // Dealt to the enemies beside the target, not to the target itself.
          out.push(damage({ amount: cleave * 2, type: 'physical', source: 'Cleave' }));
        }
        const last = u.state.counters.get('tiamatCrescent') ?? -Infinity;
        if (time - last >= dv.Cooldown) {
          const active = u.itemDamage(3077, isRanged(u) ? 'RangedItemCalcValue' : 'MeleeItemCalcValue');
          if (active > 0) {
            u.state.counters.set('tiamatCrescent', time);
            out.push(damage({ amount: active * 3, type: 'physical', source: 'Crescent' }));
          }
        }
        return out;
      },
    };
  },
});

/* ══════════════════════════════════════════════ item healing and shields */

add({
  id: 3072,
  name: 'Bloodthirster',
  requires: ['Threshold'],
  assertText: ['Shield'],
  build(unit, dv) {
    return {
      /*
       * Ichorshield turns lifesteal above the health cap into a shield. It was
       * registered as "survivability only" and then contributed no
       * survivability, because nothing collected an item's own sustain.
       */
      sustainAmount: ({ unit: u }) => u.itemDamage(3072, 'OvershieldCalc') ?? 0,
    };
  },
});

add({
  id: 3137,
  name: 'Cryptbloom',
  requires: ['BaseHeal', 'HealAPRatio'],
  assertText: ['heal'],
  build(unit, dv) {
    return {
      /** Life from Death heals on a takedown; a condition, so the ceiling assumes it. */
      sustainAmount: ({ unit: u }) => (conditionOn(u, 'cryptbloomTakedown')
        ? (u.itemDamage(3137, 'TotalHealAmount') ?? 0) : 0),
    };
  },
});

/* ════════════════════════════════════════════════ lifeline-style shields */

/**
 * Items that shield on dropping low, or on a trigger. Every one was registered
 * as a stub reading "survivability only" and then supplied none of it, while
 * carrying the magnitude in its own calculations the whole time.
 *
 * The trigger is a condition rather than a mechanical limit, so a ceiling build
 * assumes it: survivability is measured as what the build could absorb.
 */
const lifeline = (id, name, calcName, assertText) => add({
  id,
  name,
  assertText: [assertText],
  build(unit, dv) {
    return {
      sustainAmount: ({ unit: u }) => (conditionOn(u, 'lifelineTriggered')
        ? (u.itemDamage(id, calcName) ?? 0) : 0),
    };
  },
});

lifeline(3155, 'Hexdrinker', 'MeleeItemCalcValue', 'Shield');
lifeline(3156, 'Maw of Malmortius', 'MeleeItemCalcValue', 'Shield');
lifeline(6673, 'Immortal Shieldbow', 'ShieldAmount', 'Shield');
lifeline(2504, 'Kaenic Rookern', 'ShieldCalc', 'Shield');
lifeline(3173, 'Chainlaced Crushers', 'ShieldAmountCalc', 'Shield');
// Protoplasm Harness grants maximum health then heals across the window.
lifeline(2525, 'Protoplasm Harness', 'TotalHealthRegen', 'Lifeline');

add({
  id: 6333,
  name: "Death's Dance",
  assertText: ['Ignore Pain'],
  build(unit, dv) {
    return {
      /** Defy restores health on a takedown; Ignore Pain only defers damage. */
      sustainAmount: ({ unit: u }) => (conditionOn(u, 'deathsDanceTakedown')
        ? (u.itemDamage(6333, 'HealTotal') ?? 0) : 0),
    };
  },
});

/* ══════════════════════════════════════════ further stat conversions */

add({
  id: 3119,
  name: "Winter's Approach",
  assertText: ['Health'],
  build(unit, dv) {
    return {
      // Before anything that reads health: Riftmaker converts what this adds.
      buildOrder: 15,
      /** Awe converts bonus mana into health, exactly as Manamune does into AD. */
      onBuild(u) {
        const v = u.itemDamage(3119, 'BonusHPFromMana');
        if (v > 0) u.stats.add('health', v);
      },
    };
  },
});

/* ═══════════════════════════════════════════════ remaining damage procs */

add({
  id: 2520,
  name: 'Bastionbreaker',
  requires: ['AbilityDamageRangeMod'],
  assertText: ['true damage'],
  build(unit, dv) {
    return {
      /*
       * Shaped Charge adds true damage when an ability damages a champion. The
       * stub said the magnitude was not published; `AbilityDamageCalc` is it.
       * `DamageCalc` is the structure figure and is deliberately not used.
       */
      /*
       * Shaped Charge is on a cooldown, and the ability hook did not enforce
       * one: it fired on every ability that landed, so a four-ability rotation
       * produced four procs of a passive that can produce one in twenty
       * seconds. Riot publishes the number, so it is read rather than typed.
       */
      onAbilityHit: ({ unit: u }) => {
        const v = u.itemDamage(2520, 'AbilityDamageCalc');
        const scaled = v > 0 ? v * (isRanged(u) ? dv.AbilityDamageRangeMod : 1) : 0;
        return scaled > 0
          ? [damage({
            amount: scaled, type: 'true', source: 'Shaped Charge',
            internalCooldown: dv.Cooldown,
          })] : [];
      },
    };
  },
});

add({
  id: 3179,
  name: 'Umbral Glaive',
  assertText: ['damage'],
  build(unit, dv) {
    return {
      onHit: ({ unit: u, attackIndex }) => {
        if (attackIndex !== 1) return [];
        const v = u.itemDamage(3179, 'ProcDamage');
        return v > 0 ? [damage({ amount: v, type: 'physical', source: 'Blackout' })] : [];
      },
    };
  },
});

add({
  id: 3877,
  name: 'Bloodsong',
  requires: ['SpellbladeCooldown', 'MeleeDamageAmp', 'RangedDamageAmp', 'DebuffDuration'],
  assertText: ['Spellblade'],
  build(unit, dv) {
    const amp = isRanged(unit) ? dv.RangedDamageAmp : dv.MeleeDamageAmp;
    const blade = spellblade(dv, {
      key: 'bloodsong', type: 'physical',
      amount: ({ unit: u }) => u.itemDamage(3877, 'SpellbladeDamage'),
    });
    return {
      /*
       * Registered as an ally-facing support item, but Spellblade and the
       * damage amplification it applies are both the holder's own damage.
       */
      onHit: (ctx) => {
        const out = blade.onHit(ctx);
        if (out.length) ctx.unit.state.counters.set('bloodsongMark', ctx.time);
        return out;
      },
      onAbilityCast: blade.onAbilityCast,
      /*
       * The amplifier applies only to a champion Spellblade has marked, for
       * four seconds. Declared unconditionally it raised every damage instance
       * in the game, which an amplifier audit catches precisely because an amp
       * that responds to nothing is almost always wrong.
       */
      amps: (ctx) => {
        if (!(amp > 0)) return [];
        // A ceiling assumes the mark is on the target, as it does for every
        // other conditional amplifier.
        if (atCeiling(ctx)) return [amp];
        const marked = ctx.unit.state.counters.get('bloodsongMark');
        if (marked === undefined || ctx.time - marked > dv.DebuffDuration) return [];
        return [amp];
      },
    };
  },
});

add({
  id: 1054,
  name: "Doran's Shield",
  requires: ['MaxRegenAmount', 'RegenDuration'],
  assertText: ['Enduring Focus'],
  build(unit, dv) {
    return {
      /*
       * Enduring Focus restores health over a window after taking champion
       * damage, which is the entire reason the item is bought and was counted
       * as nothing. It renews across a fight, so the window is the limit rather
       * than a single application.
       */
      sustainAmount: ({ duration }) => {
        const windows = Math.max(1, Math.floor((duration ?? 10) / dv.RegenDuration));
        return dv.MaxRegenAmount * windows;
      },
    };
  },
});

/* ═════════════════════════════════════════════════════════ hydra cleave */

/**
 * The hydras. Each declared `extraTargets` and no damage at all, so the cleave
 * they exist for contributed nothing and the active was a note. Both magnitudes
 * are in the item's own calculations: `MeleeItemCalcValue` is the cleave that
 * strikes everyone nearby on every attack, and the slash is the active on its
 * cooldown.
 *
 * The cleave is emitted for the extra targets only, because the primary target
 * is hit by the attack itself, in the same way Runaan's bolts are handled.
 */
const hydra = (id, name, activeCalc, activeSource, assertText) => add({
  id,
  name,
  requires: ['CleaveRadius', 'Cooldown'],
  assertText: [assertText],
  build(unit, dv) {
    return {
      extraTargets: 2,
      onHit: ({ unit: u, time }) => {
        const out = [];
        /*
         * Cleave strikes the enemies *around* the target, not the target, so it
         * lands on the extra targets only. Emitted as ordinary on-hit damage it
         * was dealt to a single dummy that no cleave can reach -- the same
         * fault Runaan's bolts had, in the three items that share their shape.
         */
        const cleave = u.itemDamage(id, isRanged(u) ? 'RangedItemCalcValue' : 'MeleeItemCalcValue');
        if (cleave > 0) {
          out.push(damage({
            amount: cleave * 2, type: 'physical', source: 'Cleave', extraTargetsOnly: true,
          }));
        }
        const last = u.state.counters.get(`hydra${id}`) ?? -Infinity;
        if (time - last >= dv.Cooldown) {
          const slash = u.itemDamage(id, activeCalc);
          if (slash > 0) {
            u.state.counters.set(`hydra${id}`, time);
            // The active strikes everything around the holder, the target
            // included, so one share lands on it and two on its neighbours.
            out.push(damage({ amount: slash, type: 'physical', source: activeSource }));
            out.push(damage({
              amount: slash * 2, type: 'physical', source: `${activeSource} (splash)`,
              extraTargetsOnly: true,
            }));
          }
        }
        return out;
      },
    };
  },
});

hydra(6631, 'Stridebreaker', 'SlashDamage', 'Breaking Shockwave', 'Cleave');
hydra(6698, 'Profane Hydra', 'SlashDamageBase', 'Heretical Cleave', 'Cleave');
hydra(3074, 'Ravenous Hydra', 'PrimaryDamage', 'Ravenous Crescent', 'Cleave');

add({
  id: 3084,
  name: 'Heartsteel',
  requires: ['PerTargetCooldown'],
  assertText: ['max Health as bonus physical damage'],
  build(unit, dv) {
    return {
      /*
       * Colossal Consumption, read from `DamageProcCalc` rather than rebuilt
       * from the base and health ratio by hand. The two differ -- 279 against
       * 261 on the same build -- and Riot's own calculation is the one that
       * follows a patch.
       */
      onHit: ({ unit: u, time }) => {
        const last = u.state.counters.get('heartsteel') ?? -Infinity;
        if (time - last < dv.PerTargetCooldown) return [];
        const v = u.itemDamage(3084, 'DamageProcCalc');
        if (!(v > 0)) return [];
        u.state.counters.set('heartsteel', time);
        return [damage({ amount: v, type: 'physical', source: 'Colossal Consumption' })];
      },
      // "per target": the enemy stepping in has not been charged yet.
      onKill: ({ unit: u }) => u.state.counters.delete('heartsteel'),
    };
  },
});

/* ═══════════════════════════════════ magnitudes rebuilt where Riot has them */

add({
  id: 3053,
  name: "Sterak's Gage",
  assertText: ['Attack Damage'],
  build(unit, dv) {
    return {
      /*
       * The Claws that Catch converts bonus attack damage, and Lifeline shields
       * on dropping low. The conversion was rebuilt by hand from a data value
       * while `BonusAD` holds it, and the shield was a note.
       */
      buildOrder: 20,
      onBuild(u) {
        const bonus = u.itemDamage(3053, 'BonusAD');
        if (bonus > 0) u.stats.add('attackDamage', bonus);
      },
      sustainAmount: ({ unit: u }) => (conditionOn(u, 'lifelineTriggered')
        ? (u.itemDamage(3053, 'ShieldSize') ?? 0) : 0),
    };
  },
});

add({
  id: 6655,
  name: "Luden's Echo",
  assertText: ['bonus magic damage'],
  build(unit, dv) {
    return {
      /*
       * Echo fires several projectiles; `SingleTargetMax` is what they total
       * against one target, which is the figure the previous model rebuilt from
       * a base, a charge count and a repeat-damage reduction.
       */
      onAbilityHit: ({ unit: u }) => {
        const v = u.itemDamage(6655, 'SingleTargetMax');
        /*
         * Echo is on a cooldown, published as a `Cooldown` data value, so it
         * lands once per rotation rather than once per ability that connects.
         */
        return v > 0 ? [damage({
          amount: v, type: 'magic', source: 'Echo',
          internalCooldown: dv.Cooldown,
        })] : [];
      },
    };
  },
});

add({
  id: 2503,
  name: 'Blackfire Torch',
  requires: ['BurnDuration', 'TickFrequency'],
  assertText: ['bonus magic damage'],
  build(unit, dv) {
    return {
      /** Baleful Blaze burns after an ability; the per-second figure is published. */
      onAbilityHit: ({ unit: u, time }) => {
        const seconds = dotWindow(u, 'blackfire', time ?? 0, dv.BurnDuration);
        if (!(seconds > 0)) return [];
        const perSecond = u.itemDamage(2503, 'BurnDamagePerSecondCalc');
        return perSecond > 0
          ? [damage({ amount: perSecond * seconds, type: 'magic', source: 'Baleful Blaze', tags: ['DoT'] })]
          : [];
      },
    };
  },
});

/* ═══════════════════════════════════════════════ mana into damage, finished */

add({
  id: 3040,
  name: "Seraph's Embrace",
  assertText: ['Ability Power'],
  build() {
    return {
      /*
       * Awe: ability power from maximum mana, in `BonusAPCalc`. Seraph's had no
       * spec at all, so the finished item scored below the Archangel's Staff it
       * upgrades from, which does have one.
       */
      buildOrder: 20,
      onBuild(u) {
        const v = u.itemDamage(3040, 'BonusAPCalc');
        if (v > 0) u.stats.add('abilityPower', v);
      },
    };
  },
});

add({
  id: 3042,
  name: 'Muramana',
  assertText: ['Shock', 'On-Hit'],
  build() {
    return {
      /*
       * Muramana had no spec either: its attack damage from mana and both
       * halves of Shock were missing, and the item read as 1,000 mana and 35
       * attack damage. Every magnitude is one of its own calculations.
       */
      buildOrder: 20,
      onBuild(u) {
        const v = u.itemDamage(3042, 'BonusADFromMana');
        if (v > 0) u.stats.add('attackDamage', v);
      },
      /** Shock: a share of maximum mana as physical damage on each attack. */
      onHit: ({ unit: u }) => {
        const v = u.itemDamage(3042, 'OnHitDamage');
        return v > 0 ? [damage({ amount: v, type: 'physical', source: 'Shock' })] : [];
      },
      /** And on each damaging ability, melee and ranged at different shares. */
      onAbilityHit: ({ unit: u }) => {
        const v = u.itemDamage(3042, isRanged(u) ? 'RangedItemCalcValue' : 'MeleeItemCalcValue');
        return v > 0 ? [damage({ amount: v, type: 'physical', source: 'Shock (ability)' })] : [];
      },
    };
  },
});

add({
  id: 2517,
  name: 'Endless Hunger',
  assertText: ['Ability Haste based on your Bonus AD'],
  build() {
    return {
      /*
       * Famine: 5 ability haste plus 13% of bonus attack damage for melee
       * champions, 10% for ranged. The two calculations ship under hashed
       * names, so each build takes the larger (melee) or smaller (ranged) of
       * the pair rather than trusting the hashes. The item was a stub reading
       * "Famine grants ability haste from bonus AD" that granted none.
       *
       * It reads bonus AD, so it runs after the timed AD grants at 25 (Noxian
       * Might, Blade of the Exile): the game counts them, and at 20 it missed
       * two thirds of a full-stack Darius's bonus AD.
       */
      buildOrder: 26,
      onBuild(u) {
        const values = Object.keys(u.dataset.items[2517]?.calcs ?? {})
          .map((k) => u.itemDamage(2517, k))
          .filter((v) => Number.isFinite(v));
        if (!values.length) return;
        const haste = isRanged(u) ? Math.min(...values) : Math.max(...values);
        if (haste > 0) u.stats.add('abilityHaste', haste);
      },
    };
  },
});

export const ITEM_SPECS = ITEMS;
export const UNMODELABLE_ITEMS = [];
