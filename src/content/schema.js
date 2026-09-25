/**
 * The contract for hand-written behaviour.
 *
 * Design rule: a spec never hardcodes a number that Riot ships. It declares the
 * data values it needs by Riot's own designer name (`AttackCount`,
 * `RangedDamageMultiplier`, ...) and receives them from the dataset. A balance
 * patch that changes Kraken Slayer from 3 attacks to 4 therefore needs no code
 * change, and `requires` turns a *removed* value into a loud failure instead of
 * a silent zero.
 *
 * Hooks (all optional) are called by the simulator:
 *
 *   onBuild(unit)                     one-off setup; conditional flat stats
 *   onHit(ctx)      -> Damage[]       extra damage on a landed basic attack
 *   onAbilityHit(ctx)-> Damage[]      extra damage when an ability hits
 *   amps(ctx)       -> number[]       pre-mitigation amplifiers, e.g. [0.08]
 *   postAmps(ctx)   -> number[]       post-mitigation multipliers
 *   onDamage(ctx)                     reactive: stacks, resistance shred
 *   tick(ctx, dt)                     periodic effects
 *
 * ctx = { unit, target, time, attackIndex, damage, source, sim }
 */

/** Confidence in a spec, surfaced by the coverage report. */
export const CONFIDENCE = {
  /** Behaviour hand-modelled and cross-checked against the live description. */
  MODELED: 'modeled',
  /** Stats only; the unique passive is not simulated. */
  STATS_ONLY: 'stats-only',
  /** Auto-derived from the formula AST with assumed semantics. */
  DERIVED: 'derived',
};

const required = (spec, field) => {
  if (spec[field] === undefined) {
    throw new Error(`Spec "${spec.name ?? spec.id}" is missing required field "${field}"`);
  }
};

/**
 * Declare item behaviour.
 *
 * @param {object} spec
 * @param {number} spec.id
 * @param {string} spec.name              must match the live item name
 * @param {string[]} [spec.requires]      data value names that must exist
 * @param {string[]} [spec.assertText]    substrings that must appear in the live
 *                                        description; a balance change that
 *                                        invalidates the model fails the build
 * @param {(unit:object, dv:object)=>object} spec.build
 */
export function defineItem(spec) {
  required(spec, 'id');
  required(spec, 'name');
  return { kind: 'item', confidence: CONFIDENCE.MODELED, requires: [], assertText: [], ...spec };
}

/** Declare rune behaviour. Runes ship no structured values, so `assertText` is
 *  the safety net: the constants a spec uses must still appear in the live
 *  description or verification fails. */
export function defineRune(spec) {
  required(spec, 'id');
  required(spec, 'name');
  return { kind: 'rune', confidence: CONFIDENCE.MODELED, requires: [], assertText: [], ...spec };
}

/**
 * Declare ability semantics. Damage *values* and *types* are auto-derived from
 * the formula AST, so a spec only supplies what data cannot express: how many
 * times a calculation lands, whether it can crit, and whether it applies
 * on-hit effects.
 *
 * @param {object} spec
 * @param {string} spec.champion   dataset alias, e.g. "caitlyn"
 * @param {object} spec.abilities  slot -> { hits: HitSpec[], notes?, effect? }
 *
 * `effect(unit)` lets an ability contribute the same hooks an item can
 * (`amps`, `tick`, `onHit`, `onBuild`). Some kit mechanics are amplifiers or
 * auras rather than discrete hits and cannot be written as a `hits` entry.
 */
export function defineAbilities(spec) {
  required(spec, 'champion');
  required(spec, 'abilities');
  return { kind: 'abilities', confidence: CONFIDENCE.MODELED, ...spec };
}

/**
 * @typedef {object} HitSpec
 * @property {string}  calc            calculation name in the dataset
 * @property {number}  [instances]     how many times it lands (default 1)
 * @property {string} [label]   what to call this hit in a damage breakdown,
 *   when the slot it is declared on is not what a player would call it
 * @property {boolean} [canCrit]       default false
 * @property {number}  [scale]         multiplies the hit's value: a tooltip that
 *   splits one figure across two damage types lands each half as its own hit
 * @property {string}  [critCalc]
 *   A calculation Riot ships for this hit's critical strike. Its ratio to
 *   `calc` is the hit's crit multiplier, instead of the attacker's.
 * @property {boolean} [appliesOnHit]  triggers on-hit effects
 * @property {number}  [onHitEffectiveness] partial on-hit, e.g. 0.5
 * @property {string}  [type]          override the auto-derived damage type
 * @property {number}  [perSecondFor]
 *   Seconds this hit ticks for, once a second, instead of landing once. Riot
 *   writes these as "@Calc@ magic damage per second" with the duration beside
 *   them. Clamped to whatever is left of the measurement window, so an ability
 *   that outlasts the window contributes only the ticks that fit; a toggle
 *   declares `Infinity`.
 * @property {string}  [dataValue]
 *   Damage Riot ships as a data value instead of a calculation, which
 *   `abilityDamage` cannot reach. Two dozen abilities keep their percent-health
 *   half here. The basis and scale are read from the tooltip.
 * @property {boolean} [onAttack]
 *   On an attack-driven slot, `false` marks this hit as cast-driven instead.
 *   One slot can hold both: Shyvana's Q is a passive riding every attack and an
 *   active worth two strikes per cast.
 * @property {string}  [onlyInForm]
 *   This hit exists only in the named form. Shyvana's dragon bite is a third
 *   recast her human Q does not have, not a replacement for the strikes.
 * @property {object}  [forms]
 *   `{ formName: calcName }`. In that form this hit uses that calculation
 *   instead. A form is a *state*, so the ceiling evaluates each one across the
 *   whole kit and takes the strongest -- unlike `alternatives`, which is chosen
 *   per ability and would let a champion be scored half in one form and half in
 *   the other.
 * @property {object}  [dot]           { duration, ticks }
 * @property {string}  [label]
 * @property {'maxHealth'|'currentHealth'|'missingHealth'} [percentOf]
 *   Required when a calculation returns a ratio and the basis cannot be derived
 *   from tooltip markup -- which is always the case for champion passives.
 * @property {'stated'|'inferred'} [typeSource]
 *   Where the damage type came from. 'stated' means Riot's own text says it
 *   outright; 'inferred' means it was supplied from game knowledge and should
 *   be spot-checked. `lol-dps audit` lists every inferred type.
 */

/** A single damage instance produced by an effect. */
export function damage({
  amount, type, source, canCrit = false, appliesOnHit = false, tags = [],
  /*
   * Damage that lands on enemies *other* than the one attacked: Runaan's bolts
   * fly at additional targets. It belongs to a multi-target total and never to
   * a single-target figure, and the simulator -- which models one target --
   * skips it. This helper drops any field it does not name, so marking the
   * instance at the call site did nothing until it was named here.
   */
  extraTargetsOnly = false,
  /*
   * Seconds this particular damage must wait before it can land again.
   *
   * It belongs on the damage instance rather than the effect, because an item's
   * published `Cooldown` governs one named part of it and not the rest. A
   * hydra's Cleave is its passive splash on every attack while the Crescent
   * beside it is on a ten second cooldown; Blade of the Ruined King's fifteen
   * seconds belong to Clawing Shadows, a slow that deals no damage at all, and
   * gating Mist's Edge with it would be wrong twice over. Gating by item would
   * be wrong in both directions.
   *
   * Riot publishes the number as a `Cooldown` data value; it is read from there
   * rather than typed in, so a balance change follows automatically.
   */
  internalCooldown = 0,
  /*
   * Whether an extra application of on-hit effects (Guinsoo's Phantom Hit,
   * Dusk and Dawn) repeats this instance. False for damage that *is* the extra
   * application's trigger, which would otherwise pay for itself twice.
   */
  repeatsOnHit = true,
}) {
  return {
    amount, type, source, canCrit, appliesOnHit, tags, extraTargetsOnly,
    internalCooldown, repeatsOnHit,
  };
}

/**
 * Spellblade: after an ability, the next attack inside the window is
 * empowered, and the item then waits out its cooldown before a cast can arm it
 * again.
 *
 * Seven items carried their own copy of this and none read the cooldown they
 * all `require`, so casts in quick succession armed a Spellblade per cast. The
 * Sheen family shares one `key` because only one Spellblade is armed at a time.
 * `amount(ctx)` is the item's own calculation wherever Riot ships one: Essence
 * Reaver's hand-built figure left out its critical strike scaling and read 175
 * where Riot's `SpellbladeDamage` reads 213.
 */
export function spellblade(dv, {
  key = 'spellblade', amount, type, source = 'Spellblade', onHitMultiplier = 1,
}) {
  const cooldown = dv.SpellbladeCooldown ?? dv.Cooldown ?? 0;
  const window = dv.SpellBladeDuration ?? 10;
  const armedAt = (u, time) => {
    const armed = u.state.buffs.get(key);
    return !!armed && time >= armed.readyAt && time <= armed.until;
  };
  const effect = {
    onAbilityCast({ unit: u, time }) {
      const last = u.state.counters.get(`${key}:proc`) ?? -Infinity;
      if (time - last < cooldown) return;
      u.state.buffs.set(key, { readyAt: time, until: time + window });
    },
    onHit(ctx) {
      const { unit: u, time } = ctx;
      if (!armedAt(u, time)) return [];
      u.state.buffs.delete(key);
      u.state.counters.set(`${key}:proc`, time);
      const v = amount(ctx);
      return v > 0
        ? [damage({ amount: v, type, source, repeatsOnHit: onHitMultiplier <= 1 })] : [];
    },
  };
  /*
   * Dusk and Dawn applies on-hit effects again on the empowered attack. The
   * multiplier is read before any on-hit fires, so it only *looks* at the
   * buff; spending it there, as the old spec did, left the item's own damage
   * nothing to find, and it never landed once.
   */
  if (onHitMultiplier > 1) {
    effect.onHitMultiplier = ({ unit: u, time }) => (armedAt(u, time) ? onHitMultiplier : 1);
  }
  return effect;
}

/** Helper: read a data value with a clear error if the name has gone away. */
export function dv(values, name) {
  const v = values?.[name];
  if (v === undefined) {
    throw new Error(`Data value "${name}" not present this patch`);
  }
  return v;
}

/**
 * True when the caller is measuring the *ceiling* rather than simulating a
 * fight.
 *
 * `potential damage` is defined as the most a build can produce with everything
 * connecting, so a conditional effect must be treated as active: a threshold
 * passive that never triggers because the dummy sits at full health is not a
 * ceiling, it is an omission. The simulated number gates conditions normally,
 * and the gap between the two is exactly how much of a build depends on its
 * conditions being met.
 */
export const atCeiling = (ctx) => ctx?.ceiling === true;

/**
 * The build-time counterpart of `atCeiling`, for conditional *stats*.
 *
 * `onBuild` receives a unit rather than a damage context, so it cannot see the
 * ceiling flag that gates conditional damage -- which meant a stat granted
 * under a condition stayed off even for potential damage. Hail of Blades'
 * attack speed and Yunara's Q bonus were both permanently disabled, so the
 * rune's headline effect never once applied.
 *
 * An explicit setting always wins; otherwise a ceiling build turns the
 * condition on and a realised build leaves it off.
 */
export const conditionOn = (unit, key) => unit.config?.[key] ?? unit.config?.ceiling === true;

/**
 * A rune's own condition, which is assumed met unless explicitly disabled.
 *
 * A rune is a deliberate choice about how a fight will go: you take Dark
 * Harvest to execute, Hail of Blades for its opening window, Cheap Shot against
 * a team that immobilises. Gating those on the ceiling flag scored every
 * conditional keystone at exactly zero in the realised numbers, so a DPS
 * ranking could only ever return the unconditional ones -- Hail of Blades has
 * the best burst of any keystone and could never win a DPS comparison.
 *
 * Mechanical limits are not conditions and still apply: cooldowns, stack
 * accrual and per-attack indexes stay real, so a rune still cannot fire more
 * often than the game allows it to.
 *
 * Pass `{ <key>: false }` in config to model the case where it does not connect.
 */
export const runeActive = (ctxOrUnit, key) => {
  const config = ctxOrUnit?.config ?? ctxOrUnit?.unit?.config ?? null;
  return config?.[key] !== false;
};

/**
 * A rune condition that depends on where you are standing rather than on how
 * the fight goes, which is assumed NOT met unless config enables it.
 *
 * `runeActive` treats a rune as doing its job, because taking Dark Harvest is a
 * plan to execute and taking Hail of Blades is a plan to open with it. Standing
 * in the river is not a plan, it is a location: Waterwalking's adaptive force
 * is real but its uptime in an actual fight is close to zero, and defaulting it
 * on put it into recommended pages it has no business in.
 */
export const runeEnvironment = (ctxOrUnit, key) => {
  const config = ctxOrUnit?.config ?? ctxOrUnit?.unit?.config ?? null;
  return config?.[key] === true;
};

/**
 * Seconds of burn a fresh application actually adds.
 *
 * A damage-over-time refreshes rather than stacks: applying it again while it
 * is still running extends the end, it does not start a second copy. Emitting
 * the whole duration on every application counted a full burn per ability cast,
 * so a champion casting twice inside a three second burn was credited with six
 * seconds of it. Returns the newly covered time, which is the full duration on
 * a fresh application and the elapsed gap on a refresh.
 */
export function dotWindow(unit, key, time, duration) {
  const last = unit.state?.counters?.get(key);
  unit.state?.counters?.set(key, time);
  if (last === undefined || time - last >= duration) return duration;
  return Math.max(0, time - last);
}

/**
 * Whether a timed state (Yunara's Transcendent State) covers `time`.
 *
 * Windows are open at the start: a cast in the same instant as the one that
 * enters the state was made before it, as a rotation casts them in order, so
 * Yunara's opening W is Arc of Judgment and the one after her ultimate is Arc
 * of Ruin.
 */
export function stateActive(unit, name, time, { attack = false } = {}) {
  for (const [start, end] of unit.state?.stateWindows?.[name] ?? []) {
    // An attack in the same instant as the cast comes after it, so it is inside.
    const after = attack ? time >= start - 1e-9 : time > start + 1e-9;
    if (after && time <= end + 1e-9) return true;
  }
  return false;
}

/**
 * A resistance shred that follows a slot's timed state: `delay` seconds after
 * each window opens, for `duration`. It is written onto the target as each
 * damage instance is amplified, which both the simulation and the ceiling do
 * just before mitigation, so it is exact to the instant.
 */
export function shredWindow({ state, field, amount, delay = 0, duration }) {
  const fields = [].concat(field);
  return {
    amps({ unit, target, time = 0 }) {
      if (!target) return [];
      const on = (unit.state?.stateWindows?.[state] ?? [])
        .some(([start]) => time >= start + delay - 1e-9 && time <= start + delay + duration + 1e-9);
      for (const f of fields) target[f] = on ? amount : 0;
      return [];
    },
  };
}

/** Ranged vs melee, which many item passives branch on. */
export function isRanged(unit) {
  return (unit.champion.stats.attackRange ?? 0) > 300;
}
