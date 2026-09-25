import { computeDamage, expectedDamage } from '../engine/damage.js';
import { simulate, attackDriven as isAttackDriven } from '../engine/sim.js';
import { Unit } from '../engine/unit.js';
import { Target } from '../engine/target.js';
import { COMPOSITIONS } from './composition.js';
import { stateActive } from '../content/schema.js';

/**
 * Build-evaluation metrics.
 *
 * These exist because raw single-target DPS does not answer itemization
 * questions on its own. A build that wins a dummy test can lose the game if it
 * cannot survive the enemy's damage profile or cannot connect its abilities.
 */

/* ────────────────────────────────────────────────────── expected targets */

/**
 * How many enemies an area ability is expected to hit.
 *
 * Scales off the ability's *validated damage radius* (see `aoeProfileFrom`,
 * which rejects Riot's `castRadius` when it is actually encoding cast range).
 * A saturating curve, anchored so a 250-unit radius lands on 2.5 targets and
 * larger areas approach `maxTargets` with diminishing returns -- a 700-radius
 * teamfight ultimate should not be credited with 14x a 50-radius cleave.
 *
 * Line and cone abilities are converted to an equivalent-area radius first, so
 * a long thin skillshot and a small circle with the same footprint score alike.
 */
export function expectedTargets(aoe, opts = {}) {
  const { maxTargets = 5, anchorRadius = 250, anchorTargets = 2.5 } = opts;
  if (!aoe || aoe.kind === 'single') return 1;

  const r = effectiveRadius(aoe);
  if (!(r > 0)) return 1;

  // Solve the saturating curve so anchorRadius maps exactly to anchorTargets.
  const frac = (anchorTargets - 1) / (maxTargets - 1);
  const scale = -anchorRadius / Math.log(1 - frac);
  return 1 + (maxTargets - 1) * (1 - Math.exp(-r / scale));
}

/** Equivalent-area radius, so line/cone/circle are comparable. */
export function effectiveRadius(aoe) {
  if (aoe.kind === 'circle') return aoe.radius;
  if (aoe.expectedArea > 0) return Math.sqrt(aoe.expectedArea / Math.PI);
  return aoe.radius ?? 0;
}

/* ──────────────────────────────────────────────────────── damage metrics */

/** Resistance debuffs an attacker's items write onto the target. */
const DEBUFFS = ['armorFlatReduction', 'armorPercentReduction', 'mrFlatReduction', 'mrPercentReduction', 'armorShred', 'mrShred'];

/**
 * Potential damage: the ceiling a kit and build can produce when every ability
 * connects and no auto-attack uptime is lost.
 *
 * This is deliberately an *upper bound*, not an expectation. Compared against
 * realised DPS it shows how much of a build's power depends on landing skill
 * shots -- the difference between a build that is good and one that is good
 * only when you play perfectly.
 *
 * Against a target that drains (see `Target`'s kill chain), every instance is
 * dealt at the health the target really has when it lands, and damage past a
 * kill is wasted. The window is not a time-stepped simulation, so this is done
 * by replay: the window is evaluated, its instances are walked in time order
 * through the kill chain to give the target's health, shred and kills at every
 * moment, and the window is evaluated again against that trajectory. One
 * re-evaluation is enough -- health-dependent effects move the trajectory only
 * slightly -- and none is spent on a build where nothing reads the target's
 * health.
 */
export function potentialDamage(unit, target, opts = {}) {
  const { duration = 10 } = opts;
  /*
   * Potential damage is measured on a unit built for this window with its
   * conditions treated as met. Both matter at build time: ramping stats resolve
   * against `config.duration`, and stats granted under a condition read
   * `config.ceiling`. Passing a realised-build unit here left Hail of Blades'
   * attack speed off and its stack counts set for the wrong window.
   */
  unit = forContext(unit, { duration, ceiling: true });
  const mode = target.mode ?? (target.immortal ? 'immortal' : 'kill');
  const tracksHealth = mode !== 'immortal';

  /*
   * Resistance shred and health live on the target, and this function used to
   * read whatever the last caller left there. `evaluateBuild` simulates first,
   * so a Black Cleaver build arrived with all five stacks already applied at
   * t=0, while the same build scored on a fresh target got no shred at all.
   * The target starts clean and is handed back as it was found.
   */
  const saved = { hp: target.currentHealth, debuffs: DEBUFFS.map((k) => target[k]) };
  for (const k of DEBUFFS) target[k] = 0;
  if (tracksHealth) setHealth(target, target.maxHealth);
  try {
    const shreds = unit.effects.some((e) => e.onDamage);
    if (!tracksHealth && !shreds) return potentialPass(unit, target, opts);

    let landed = [];
    const reads = target.healthReads ?? 0;
    let result = potentialPass(unit, target, opts, { landed });
    let timeline = targetTimeline(unit, target, landed, mode);
    const readsHealth = (target.healthReads ?? 0) > reads;
    const resetsOnKill = timeline.kills.length > 0 && unit.effects.some((e) => e.onKill);
    if (shreds || readsHealth || resetsOnKill) {
      landed = [];
      result = potentialPass(unit, target, opts, { landed, timeline });
      timeline = targetTimeline(unit, target, landed, mode);
    }
    return tracksHealth ? creditOverkill(result, landed, timeline) : result;
  } finally {
    DEBUFFS.forEach((k, i) => { target[k] = saved.debuffs[i] ?? 0; });
    setHealth(target, saved.hp);
  }
}

/** Set health without counting it as a read. */
const setHealth = (target, hp) => {
  if ('hp' in target) target.hp = hp; else target.currentHealth = hp;
};

/**
 * The target through the window: its health, shred and kills after each
 * instance that lands on it, in time order.
 *
 * A killing blow is credited up to the health left, and anything below an
 * execute threshold (The Collector) goes at once. On a respawning target the
 * enemy that steps in starts at full health with no shred, and every effect is
 * told so it can reset what it kept on the one that died.
 */
function targetTimeline(unit, target, landed, mode) {
  landed.sort((a, b) => a.time - b.time);
  const max = target.maxHealth;
  const tracks = mode !== 'immortal';
  const scratch = {
    immortal: !tracks, maxHealth: max, hp: max, takeDamage: () => 0,
    get currentHealth() { return this.hp; },
    set currentHealth(v) { this.hp = v; },
    bonusHealth: () => target.bonusHealth?.() ?? 0,
  };
  for (const k of DEBUFFS) scratch[k] = 0;
  unit.state.buffs.clear();
  unit.state.counters.clear();
  const executor = unit.effects.reduce(
    (best, e) => ((e.executeBelow ?? 0) > (best?.executeBelow ?? 0) ? e : best), null);

  const points = [];
  const kills = [];
  const executes = [];
  let hp = max;
  let dead = false;
  for (const ev of landed) {
    // Bolts and cleaves that land on other enemies do not touch this one.
    if (!ev.hits) { ev.credited = ev.amount; continue; }
    let credited = ev.amount;
    if (tracks) {
      credited = dead ? 0 : Math.min(ev.amount, hp);
      hp -= credited;
      if (!dead && hp > 1e-9 && executor && hp < max * executor.executeBelow) {
        executes.push({ time: ev.time, amount: hp, source: executor.name });
        hp = 0;
      }
    }
    ev.credited = credited;
    scratch.hp = hp;
    for (const e of unit.effects) {
      e.onDamage?.({
        unit, target: scratch, time: ev.time, source: ev.source,
        result: { type: ev.type, final: ev.amount },
      });
    }
    if (tracks && !dead && hp <= 1e-9) {
      kills.push(ev.time);
      if (mode === 'respawn') {
        hp = max;
        for (const k of DEBUFFS) scratch[k] = 0;
        for (const e of unit.effects) e.onKill?.({ unit, target: scratch, time: ev.time });
      } else {
        dead = true;
      }
    }
    points.push({ time: ev.time, hp, values: DEBUFFS.map((k) => scratch[k]) });
  }
  return { mode, max, points, kills, executes };
}

/** The target as it stands just before `at`: set by instances that landed earlier. */
function applyTimelineAt(target, timeline, at) {
  const pts = timeline.points;
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].time < at - 1e-9) lo = mid + 1; else hi = mid;
  }
  const p = lo > 0 ? pts[lo - 1] : null;
  DEBUFFS.forEach((k, i) => { target[k] = p ? p.values[i] : 0; });
  if (timeline.mode !== 'immortal') setHealth(target, p ? p.hp : timeline.max);
}

/**
 * Keep only the damage that removed health. Each row keeps the share of its
 * instances the kill chain credited, executes become a row of their own, and
 * the time to the first kill comes back with the totals.
 */
function creditOverkill(result, landed, timeline) {
  const raw = new Map();
  const got = new Map();
  for (const ev of landed) {
    if (!ev.hits || !ev.row) continue;
    raw.set(ev.row, (raw.get(ev.row) ?? 0) + ev.amount);
    got.set(ev.row, (got.get(ev.row) ?? 0) + (ev.credited ?? ev.amount));
  }
  const rows = result.breakdown;
  for (const row of rows) {
    const r = raw.get(row.key);
    if (!(r > 0)) continue;
    const ratio = Math.max(0, Math.min(1, (got.get(row.key) ?? 0) / r));
    if (ratio >= 1 - 1e-12) continue;
    row.overkill = row.singleTarget * (1 - ratio);
    row.singleTarget *= ratio;
    row.total *= ratio;
  }
  const executed = new Map();
  for (const x of timeline.executes) {
    const cur = executed.get(x.source) ?? { sum: 0, n: 0 };
    cur.sum += x.amount; cur.n += 1;
    executed.set(x.source, cur);
  }
  for (const [source, { sum, n }] of executed) {
    rows.push({
      source: `${source} (execute)`, type: 'true', instances: n,
      singleTarget: sum, total: sum, targets: 1, aoeKind: 'single', key: `execute:${source}`,
    });
  }
  rows.sort((a, b) => b.total - a.total);
  const singleTarget = rows.reduce((n, r) => n + r.singleTarget, 0);
  const total = rows.reduce((n, r) => n + r.total, 0);
  return {
    ...result,
    potential: total,
    singleTarget,
    aoeMultiplier: singleTarget > 0 ? total / singleTarget : 1,
    perSecond: total / result.duration,
    singleTargetPerSecond: singleTarget / result.duration,
    breakdown: rows,
    kills: timeline.kills.length,
    /** Seconds to take the first health bar from full to zero, or null. */
    timeToKill: timeline.kills[0] ?? null,
    killTimes: timeline.kills,
  };
}

function potentialPass(unit, target, opts, { landed = null, timeline = null } = {}) {
  /*
   * `attackUptime` scales only the attack-driven half of the window: autos,
   * on-hit items, and abilities that ride an attack. Casts are untouched.
   *
   * Potential leaves it at 1 by definition -- it is the ceiling, and the
   * ceiling assumes nothing is lost. Burst does not get that licence: three
   * seconds is a real trade, and crediting a mage with six uninterrupted autos
   * in it recommended a crit build for Ahri, whose autos then outscored her
   * whole ability kit three to one. The uptime model already knew an ability
   * power Ahri attacks 20% of the time; burst simply never asked it.
   */
  const {
    duration = 10, aoe = true, registry = unit.registry, attackUptime = 1,
    form = null,
  } = opts;
  // Every pass starts from the same state: procs, windows and stacks all live here.
  unit.state.buffs.clear();
  unit.state.counters.clear();

  const rows = [];
  let singleTarget = 0;
  let total = 0;

  const critChance = unit.stats.totalOf('critChance');

  /*
   * A cooldown-gated proc lands once, then not again until its cooldown is up.
   *
   * Nothing enforced this: the comment on the ability hook said "the
   * cooldown-gated ones gate themselves" and they do not. Fourteen items were
   * firing a timed proc on every single attack or cast -- Umbral Glaive's
   * ninety second Blackout eleven times in ten seconds, Hextech Gunblade's
   * sixty second bolt eleven times, Bastionbreaker's twenty second Shaped
   * Charge once per ability that landed.
   */
  const nextReady = new Map();
  const ready = (key, time, icd) => {
    if (!(icd > 0)) return true;
    const at = nextReady.get(key);
    if (at !== undefined && time < at - 1e-9) return false;
    nextReady.set(key, time + icd);
    return true;
  };

  /*
   * Extra targets granted by the build, needed before the ability loop because
   * attack-driven abilities are on-hit effects and reach them too.
   */
  /*
   * Only an effect that carries on-hit effects to its extra targets counts
   * here -- Runaan's bolts. A hydra's cleave strikes the enemies beside the
   * target without applying on-hit to them, and counting it tripled every
   * on-hit effect in the build, which is how hydras came to top every on-hit
   * champion's search. The cleave's own damage is still counted, by the hydra.
   */
  const buildExtraTargets = unit.effects
    .reduce((n, e) => (e.carriesOnHit ? Math.max(n, e.extraTargets ?? 0) : n), 0);

  /*
   * Amplifiers are resolved per damage instance rather than once up front:
   * several are scoped by damage type or source (Shadowflame is magic-only,
   * Spear of Shojin excludes attacks) and several ramp with time in combat
   * (Liandry's, Riftmaker, Haunting Guise).
   */
  /*
   * `scale` is what the caller multiplies the result by (attack uptime weight,
   * tick count), so the recorded instance is the damage that really lands;
   * `row` ties it back to its breakdown row for overkill; `hits` is false for
   * damage that lands only on other enemies.
   */
  const deal = (amount, type, canCrit, source = null, at = 0, {
    scale = 1, row = null, hits = true, critMultiplier,
  } = {}) => {
    if (!(amount > 0)) return 0;
    if (timeline) applyTimelineAt(target, timeline, at);
    const amps = collectAmps(unit, target, at, type, source, true);
    const params = { amount, type, attacker: unit.stats, target, amps, critMultiplier };
    const r = canCrit
      ? expectedDamage({ ...params, critChance })
      : computeDamage({ ...params, crit: false });
    if (landed && r.final * scale > 0) {
      landed.push({ time: at, type, amount: r.final * scale, source, row, hits });
    }
    return r.final;
  };

  /*
   * The attack chain, walked once. Windowed attack speed (Hail of Blades,
   * Opening Barrage, Hexcharged) changes the gap after the attacks it covers,
   * and its state is walked in order, so the chain is not rebuilt per caller.
   */
  /*
   * Timed states a cast enters (Yunara's Transcendent State), laid out first:
   * the attack chain and the kit's own effects read them, and they depend only
   * on when the entering ability is cast.
   */
  unit.state.stateWindows = {};
  for (const slot of ['q', 'w', 'e', 'r']) {
    const spec = registry?.abilitySpec(unit.champion.alias, slot);
    const st = spec?.entersState;
    if (!st || !unit.isLearned(slot)) continue;
    const length = unit.specNumber(slot, st.durationFrom, 0);
    if (!(length > 0)) continue;
    const cd = unit.cooldownOf(slot);
    const ownCut = st.cutCooldowns?.[slot]
      ? unit.atRank(unit.spell(slot)?.dataValues?.[st.cutCooldowns[slot]], slot) : 0;
    if (ownCut > 0 && cd > 0) {
      /*
       * A state that cuts its own cooldown -- Gwen's Skip 'n Slash refunds most
       * of itself -- is recast as soon as it is back, as the simulator does, so
       * the windows are walked through the cut rather than spaced by cooldown.
       */
      for (let t = 0; t <= duration + 1e-9;) {
        (unit.state.stateWindows[st.name] ??= []).push([t, t + length]);
        let ready = t + cd * (1 - ownCut);
        if (ready > t + length) ready = t + length + (ready - t - length) * (1 - ownCut);
        t = ready;
      }
    } else {
      const n = unit.castsInWindow(slot, { duration });
      for (let c = 0; c < n; c++) {
        const at = cd > 0 ? c * cd : 0;
        (unit.state.stateWindows[st.name] ??= []).push([at, at + length]);
      }
    }
  }

  const timings = attackTimings(unit, target, duration, attackUptime);

  /*
   * Every slot's casts, laid out before any damage is dealt: effects that stack
   * on damaging casts (Spear of Shojin) read the whole timeline, and the
   * proc pass below walks it in order.
   */
  const slots = [];
  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spec = registry?.abilitySpec(unit.champion.alias, slot);
    // A slot with no damage of its own still casts when it enters a state or resets an attack.
    if (!spec?.hits?.length && !spec?.entersState && !spec?.resetsAttack) continue;
    const spell = unit.spell(slot);
    // An ability with no point in it is not in the kit yet.
    if (!spell || !unit.isLearned(slot)) continue;

    // Attack-driven abilities are counted with the auto-attack chain instead.
    const attackDriven = isAttackDriven(spec);
    const cd = unit.cooldownOf(slot);
    /*
     * A toggle is entered once and then runs; its published cooldown is the
     * lockout between flicking it, not a rate. Read literally the three in the
     * game disagreed wildly: Amumu's Despair ticked eleven times in ten
     * seconds, Karthus's Defile twenty-one, and Singed's poison trail once,
     * because its cooldown is zero and zero reads as "no repeat". They declare
     * `perSecondFor: Infinity` and the window clamps them instead.
     */
    const sustained = (spec.hits ?? []).some((h) => h.perSecondFor === Infinity);
    // How many casts fit: cooldown, mana and whether the published cooldown is
    // real at all. See `Unit.castsInWindow` for why each limit is there.
    const n = Math.min(sustained && !attackDriven ? 1 : unit.castsInWindow(slot, { duration }),
      spec.castLimit > 0 ? spec.castLimit : Infinity);
    const castOnlyTimes = [];
    const stackedBy = unit.specNumber(slot, spec.stackedByAttacks, 0);
    if (stackedBy > 0 && !attackDriven) {
      /*
       * Stacked by attacks: each cast waits for the attacks that power it and
       * for its cooldown, whichever comes later, as the simulator casts it.
       */
      let used = 0;
      let prev = -Infinity;
      while (castOnlyTimes.length < n) {
        const a = timings[used + stackedBy - 1];
        if (!a) break;
        const at = Math.max(a.time, cd > 0 ? prev + cd : a.time);
        if (at > duration + 1e-9) break;
        castOnlyTimes.push({ time: at, weight: 1 });
        prev = at;
        // Attacks inside the slot's own state build no stacks (Ranger's Focus).
        const lockout = spec.entersState
          ? unit.specNumber(slot, spec.entersState.durationFrom, 0) : 0;
        while (used < timings.length && timings[used].time <= at + lockout + 1e-9) used += 1;
      }
    } else if (cooldownCuts(slot).length && cd > 0) {
      /*
       * A state that cuts this ability's remaining cooldown as it starts and
       * ends: Yunara's W comes back 80% sooner either side of her ultimate. Its
       * casts are walked through the cuts; only mana and charges limit how many.
       */
      const cuts = cooldownCuts(slot);
      const limit = Math.min(unit.chargeLimitedCasts(slot, { duration }),
        unit.castsAffordable(slot, { duration }), 1000);
      let t = 0;
      while (castOnlyTimes.length < limit && t <= duration + 1e-9) {
        castOnlyTimes.push({ time: t, weight: 1 });
        let ready = t + cd;
        for (const c of cuts) {
          if (c.time >= t - 1e-9 && c.time < ready) ready = c.time + (ready - c.time) * (1 - c.fraction);
        }
        t = ready;
      }
    } else {
      for (let c = 0; c < n; c++) castOnlyTimes.push({ time: cd > 0 ? c * cd : 0, weight: 1 });
    }

    const every = spec.everyNthAttack ?? 1;
    let attackTimes = attackDriven
      ? timings.filter((a) => every <= 1 || a.index % every === 0) : [];
    /*
     * A gated proc lands once per `perTargetCooldown`. Its health condition
     * (Zed's, below half) is taken as met: the ceiling is the most the build
     * can do, and a target does pass through it.
     */
    if (attackDriven && spec.procGate) {
      const cdGate = unit.gateCooldown(slot, spec.procGate);
      // Refunded by every attack that lands, as the simulation does (Aatrox).
      const refund = unit.specNumber(slot, spec.procGate.refundPerHit, 0);
      let ready = -Infinity;
      attackTimes = attackTimes.filter((a) => {
        if (a.time < ready - 1e-9) { ready = Math.max(a.time, ready - refund); return false; }
        ready = a.time + cdGate;
        return true;
      });
    }
    /*
     * Whether the slot is ever *cast*. An attack-driven slot is cast only for
     * the hits it marks as cast-driven, exactly as the simulator treats it.
     */
    const castsHappen = (!attackDriven && !spec.stackedByAbilities) || !!spec.entersState
      || !!spec.armedByCasts?.fromSlots?.includes(slot)
      || (spec.hits ?? []).some((h) => h.onAttack === false && !h.onlyInForm);
    slots.push({
      slot, spec, spell, attackDriven, every, castOnlyTimes, attackTimes, castsHappen,
      slotLabel: `${slot.toUpperCase()} ${spell.name ?? ''}`.trim() + (form ? ` (${form})` : ''),
      dealt: false,
    });
  }
  /** The cooldown cuts that states apply to `slot`, as the windows open and close. */
  function cooldownCuts(slot) {
    const cuts = [];
    for (const from of ['q', 'w', 'e', 'r']) {
      const st = registry?.abilitySpec(unit.champion.alias, from)?.entersState;
      const key = st?.cutCooldowns?.[slot];
      if (!key) continue;
      const fraction = unit.atRank(unit.spell(from)?.dataValues?.[key], from);
      if (!(fraction > 0)) continue;
      for (const [start, end] of unit.state.stateWindows[st.name] ?? []) {
        cuts.push({ time: start, fraction }, { time: end, fraction });
      }
    }
    return cuts.sort((a, b) => a.time - b.time);
  }

  /*
   * A proc armed by casts (Lucian's Lightslinger) lands on the first attack
   * after each cast, and a slot it refunds (Relentless Pursuit) comes back
   * sooner with every one that lands. Walked together, because each feeds the
   * other. The ceiling lets every cast arm its own attack, as a player who
   * weaves an attack between casts does.
   */
  const armedS = slots.find((x) => x.spec.armedByCasts && x.attackDriven);
  if (armedS) {
    const arm = armedS.spec.armedByCasts;
    const perArm = unit.specNumber(armedS.slot, arm.charges, 1);
    /*
     * Charges cap as the game caps them, except where the champion weaves
     * (Lucian): the simulation spaces those casts so none is wasted, while the
     * ceiling's fixed cast times can stack two before an attack.
     */
    const cap = arm.weave ? Infinity : unit.specNumber(armedS.slot, arm.maxCharges, perArm);
    const nth = unit.specNumber(armedS.slot, arm.everyNthCast, 1);
    let castCount = 0;
    const walked = slots
      .filter((x) => x.spec.refundedBy?.slot === armedS.slot && x.castsHappen)
      .map((x) => ({
        s: x,
        cd: unit.cooldownOf(x.slot),
        cut: unit.atRank(x.spell?.dataValues?.[x.spec.refundedBy.dataValue], x.slot) || 0,
        limit: unit.castsAffordable(x.slot, { duration }),
        ready: 0,
        times: [],
      }));
    const perSlot = arm.chargesBySlot ?? {};
    const fixed = slots
      .filter((x) => (x !== armedS || arm.fromSlots?.includes(x.slot)) && x.castsHappen
        && !walked.some((w) => w.s === x) && (!arm.fromSlots || arm.fromSlots.includes(x.slot)))
      .flatMap((x) => x.castOnlyTimes.map((c) => ({ time: c.time, charges: perSlot[x.slot] ?? perArm })))
      .sort((a, b) => a.time - b.time);
    const nextWalk = () => walked
      .filter((w) => w.cd > 0 && w.times.length < w.limit && w.ready <= duration + 1e-9)
      .reduce((best, w) => (!best || w.ready < best.ready ? w : best), null);
    let qi = 0;
    let armed = 0;
    const procs = [];
    for (const a of timings) {
      for (;;) {
        const w = nextWalk();
        const tFixed = qi < fixed.length ? fixed[qi].time : Infinity;
        const tWalk = w ? w.ready : Infinity;
        const t = Math.min(tFixed, tWalk);
        if (!(t <= a.time + 1e-9)) break;
        let gained = perArm;
        if (tFixed <= tWalk) { gained = fixed[qi].charges; qi += 1; } else { w.times.push(t); w.ready = t + w.cd; gained = perSlot[w.s.slot] ?? perArm; }
        castCount += 1;
        if (castCount % nth === 0) armed = Math.min(cap, armed + gained);
      }
      if (armed < 1) continue;
      // One charge an attack, or all of them at once (Mel's stacked missiles).
      const spent = arm.consumeAll ? armed : 1;
      armed -= spent;
      procs.push(spent === 1 ? a : { ...a, weight: a.weight * spent });
      for (const w of walked) if (w.ready > a.time) w.ready = Math.max(a.time, w.ready - w.cut);
    }
    armedS.attackTimes = procs;
    for (const w of walked) w.s.castOnlyTimes = w.times.map((time) => ({ time, weight: 1 }));
  }

  /*
   * A passive that bursts after enough ability hits (Vel'Koz's Organic
   * Deconstruction): walked over every damaging cast in order, stacks lapsing
   * after `expiresFrom`.
   */
  const stackS = slots.find((x) => x.spec.stackedByAbilities);
  if (stackS) {
    const st = stackS.spec.stackedByAbilities;
    const count = unit.specNumber(stackS.slot, st.count, 3);
    const lapse = unit.specNumber(stackS.slot, st.expiresFrom, Infinity);
    const casts = slots
      .filter((x) => x !== stackS && x.castsHappen && x.spec.hits?.length && !x.attackDriven)
      .flatMap((x) => x.castOnlyTimes.map((c) => c.time))
      .sort((a, b) => a - b);
    const bursts = [];
    let n = 0;
    let last = -Infinity;
    for (const t of casts) {
      if (t - last > lapse) n = 0;
      n += 1;
      last = t;
      if (n >= count) { bursts.push({ time: t, weight: 1 }); n = 0; }
    }
    stackS.castOnlyTimes = bursts;
  }

  /*
   * Every Nth basic spell cast twice (Seraphine): walked over the basic casts
   * in order, the echoing ones weighing double.
   */
  const echoEvery = unit.specNumber('p', registry?.abilitySpec(unit.champion.alias, 'p')?.echoEveryNthCast, 0);
  if (echoEvery > 0) {
    const basic = slots
      .filter((x) => ['q', 'w', 'e'].includes(x.slot) && x.castsHappen)
      .flatMap((x) => x.castOnlyTimes)
      .sort((a, b) => a.time - b.time);
    basic.forEach((c, i) => { if ((i + 1) % echoEvery === 0) c.weight += 1; });
  }

  /*
   * The same casts by slot, for effects whose window only some abilities open
   * (Horizon Focus's Hypershot, from the ones that land their damage at range).
   */
  unit.state.castTimesBySlot = Object.fromEntries(slots
    .filter((s) => s.castsHappen && s.spec.hits?.length)
    .map((s) => [s.slot, s.castOnlyTimes.map((c) => c.time)]));

  // Casts that damage: an attack reset that deals nothing is not one.
  unit.state.abilityCastTimes = slots
    .flatMap((s) => (s.castsHappen && s.spec.hits?.length ? s.castOnlyTimes.map((c) => c.time) : []))
    .sort((a, b) => a - b);

  /** Continuous on-hit kit damage, which Guinsoo's Phantom Hit applies again. */
  const kitOnHits = [];

  /* abilities: every cast that fits in the window, all connecting */
  for (const s of slots) {
    const { slot, spec, spell, attackDriven, castOnlyTimes, attackTimes } = s;
    const targets = aoe ? expectedTargets(spell.aoe, opts) : 1;

    /*
     * When each instance lands. Amplifiers that ramp with time in combat --
     * Liandry's, Riftmaker, Haunting Guise -- are zero at t=0 and reach their
     * full value seconds later, while First Strike is the reverse and expires.
     * Dealing every cast at t=0 and multiplying gave all three items an
     * amplifier of exactly nothing, which is why they never survived a build
     * search. On-hit effects below already time each instance; abilities and
     * attacks now do the same.
     */
    const slotTimes = attackDriven ? attackTimes : castOnlyTimes;
    if (!slotTimes.length && !castOnlyTimes.length) continue;

    let hitIndex = -1;
    for (const hit of spec.hits ?? []) {
      hitIndex += 1;
      const rowKey = `hit:${slot}:${hitIndex}`;
      // The spell the hit's numbers come from: its own, or another slot's.
      const src = hit.from ?? slot;
      /*
       * A hit that only exists in one form: Shyvana's dragon bite is a third
       * recast her human Q does not have, not a replacement for the strikes.
       */
      if (hit.onlyInForm && hit.onlyInForm !== form) continue;

      /*
       * One slot can hold both kinds. Shyvana's Q is a passive that rides every
       * attack *and* an active worth two strikes per cast; marking the slot
       * attack-driven fired the active on all nine attacks in the window.
       * A hit opts out with `onAttack: false`.
       */
      const castDriven = attackDriven && hit.onAttack === false;
      /*
       * A recast lands its delay after the cast, and only if the window still
       * holds it.
       */
      const delay = unit.hitDelay(src, hit);
      /*
       * A hit bound to a state lands only on the casts made inside it, and one
       * replaced by a state only on the casts made outside it: Yunara's W is
       * Arc of Ruin during her ultimate and Arc of Judgment otherwise.
       */
      const onAttacks = attackDriven && !castDriven;
      const live = (c) => (!hit.onlyInState || stateActive(unit, hit.onlyInState, c.time, { attack: onAttacks }))
        && (!hit.notInState || !stateActive(unit, hit.notInState, c.time, { attack: onAttacks }));
      /*
       * The attack chain ends in a partial attack, weighted by the share of it
       * the window holds and timed where it would land, just past the window.
       * The auto-attack and item on-hit rows keep that share; a kit hit riding
       * the attacks dropped it on the window check meant for delayed recasts,
       * so Yunara's Q passive landed 13.00 times beside 13.61 attacks.
       */
      const ridesAttacks = onAttacks && !(delay > 0);
      const castTimes = (castDriven ? castOnlyTimes : slotTimes)
        .filter(live)
        .map((c) => (delay > 0 ? { ...c, time: c.time + delay } : c))
        .filter((c) => ridesAttacks || c.time <= duration + 1e-9);
      if (!castTimes.length) continue;
      /*
       * In a form, the form's own calculation replaces the base one. Picking
       * per ability -- which is what `alternatives` does -- lets the ceiling
       * mix them: Shyvana would take her dragon Q beside her human E, a
       * champion that does not exist.
       */
      const variant = form ? hit.forms?.[form] : null;
      const calcName = typeof variant === 'string' ? variant : (variant?.calc ?? hit.calc);
      // A form may change the damage type too: Shyvana's dragon Q is true damage.
      const hitType = variant?.type ?? hit.type;
      const value = (hit.dataValue
        ? unit.abilityDataValueDamage(src, hit.dataValue, { target, percentOf: hit.percentOf })
        : unit.abilityDamage(src, calcName, { target, percentOf: hit.percentOf, maxCalc: hit.maxCalc, lerpBy: hit.lerpBy, alternatives: hit.alternatives, ceiling: true }))
        * unit.hitScale(slot, hit);
      if (!value) continue;
      s.dealt = true;
      /*
       * A hit that ticks once a second for a published duration, rather than
       * landing once. Riot writes these as "@Calc@ magic damage per second",
       * and the derived path counted a single tick -- Cassiopeia's Miasma was a
       * fifth of itself, Aurelion Sol's black hole a fifth, Karthus's Defile a
       * tenth.
       *
       * The count cannot be a fixed number on the spec, because several outlast
       * the window they are measured in: Renekton's ultimate runs fifteen
       * seconds and a ten second window holds ten of its ticks, not fifteen. A
       * toggle declares `Infinity` and is clamped the same way.
       */
      const ticksFor = (at) => (hit.perSecondFor
        ? Math.max(0, Math.min(hit.perSecondFor, duration - at))
        : unit.hitInstances(slot, hit));

      const instances = castTimes.reduce((n, c) => n + c.weight * ticksFor(c.time), 0);
      // A hit may name itself, for damage Riot files under another ability's spell.
      const label = hit.label ?? s.slotLabel;
      /*
       * Runaan's bolts "apply on-hit effects", so a kit's own on-hit damage
       * reaches the extra targets exactly as Nashor's does. This was pinned at
       * one target, which undercounted every true on-hit kit holding the item:
       * Yunara's Q was reporting single-target damage beside a Nashor's proc
       * from the same attack that was correctly credited across three.
       *
       * It only holds for abilities that really are on-hit effects. An attack
       * *modifier* -- Ashe's Ranger's Focus, Sivir's Ricochet, Draven's axe --
       * changes the attack itself and never rides a bolt, so `propagatesOnHit`
       * is recorded per ability rather than inferred from `onHitWhileActive`.
       */
      const hitTargets = attackDriven
        ? (aoe && spec.propagatesOnHit ? 1 + buildExtraTargets : 1)
        : targets;
      // A hit that converts part of itself to true damage is dealt as both.
      for (const part of unit.hitParts(src, { ...hit, type: hitType })) {
        const key = part.share < 1 ? `${rowKey}:${part.type}` : rowKey;
        const partValue = value * part.share;
        let st = 0;
        const critMultiplier = unit.critMultiplierOf(src, hit) ?? undefined;
        for (const c of castTimes) {
          const scale = ticksFor(c.time) * c.weight;
          st += deal(partValue, part.type, hit.canCrit, label, c.time, { scale, row: key, critMultiplier }) * scale;
        }
        const full = st * hitTargets;
        singleTarget += st;
        total += full;
        const row = {
          key,
          source: label,
          calc: hit.dataValue ?? calcName,
          type: part.type,
          instances,
          singleTarget: st,
          total: full,
          targets: hitTargets,
          aoeKind: attackDriven && hitTargets > 1 ? 'on-hit' : (spell.aoe?.kind ?? 'single'),
        };
        rows.push(row);
        if (attackDriven && !castDriven && s.every <= 1 && spec.propagatesOnHit) {
          kitOnHits.push({ row, value: partValue, type: part.type, canCrit: hit.canCrit, label });
        }
      }
    }
  }

  /* auto-attacks at full uptime */
  /*
   * Attacks in the window, counting the one at t=0 -- the simulator opens with
   * an attack, and casts are already counted as `floor(duration / cd) + 1` for
   * the same reason. Dropping it here made the realised number exceed the
   * ceiling for champions whose damage is mostly auto-attacks, which is
   * structurally impossible and so a reliable signal that the two paths had
   * drifted.
   */
  const attacks = timings.reduce((n, a) => n + a.weight, 0);
  for (const part of unit.autoAttackSplit()) {
    // Timed per attack for the same reason as abilities above.
    let sum = 0;
    for (const a of timings) {
      const attack = unit.autoAttackDamage({ time: a.time })
        + unit.attackDamageBonusAt({ target, time: a.time, ceiling: true });
      sum += deal(attack * part.share, part.type, true, 'Auto Attack', a.time, {
        scale: a.weight, row: `auto:${part.type}`, critMultiplier: unit.attackCritMultiplier({ time: a.time }),
      }) * a.weight;
    }
    if (!(sum > 0)) continue;
    singleTarget += sum;
    total += sum;
    rows.push({
      key: `auto:${part.type}`,
      source: 'Auto Attack', type: part.type, instances: attacks,
      singleTarget: sum, total: sum, targets: 1, aoeKind: 'single',
    });
  }

  /*
   * Procs, in the order they happen.
   *
   * Casts, the ability hits that follow them and attacks are walked as one
   * timeline. They used to be walked separately -- every slot's ability procs,
   * then every attack's on-hit -- and three things broke on that:
   *
   *  - nothing ever cast. `onAbilityCast` had no call here, so Spellblade was
   *    never armed and Lich Bane, Trinity Force, Sheen and the rest of the
   *    family contributed nothing to the ceiling the build search optimises;
   *  - burns that refresh (Liandry's, Blackfire, Hatefog) measured each
   *    application against whichever slot happened to be walked last, not the
   *    one that landed last;
   *  - a proc fed by attacks *and* abilities (Electrocute, Aery) could not see
   *    both.
   */
  const events = [];
  for (const s of slots) {
    if (s.castsHappen) {
      for (const c of s.castOnlyTimes) {
        events.push({
          kind: 'cast', time: c.time, weight: c.weight, slot: s.slot,
          label: s.slotLabel, hit: s.dealt && !s.attackDriven,
        });
      }
    }
    /*
     * An attack-driven ability hits whenever the attack does. "Damaging a
     * champion with an ability" is read that way, as it always has been here.
     */
    if (s.dealt && s.attackDriven) {
      for (const a of s.attackTimes) {
        events.push({ kind: 'abilityHit', time: a.time, weight: a.weight, label: s.slotLabel });
      }
    }
    // A double shot is an attack of its own to on-hit and to attack counters.
    if (s.dealt && s.spec.armedByCasts?.extraShot && (s.spec.hits ?? []).some((h) => h.appliesOnHit)) {
      for (const a of s.attackTimes) events.push({ kind: 'shot', time: a.time, weight: a.weight });
    }
  }
  for (const a of timings) events.push({ kind: 'attack', time: a.time, weight: a.weight, index: a.index });
  for (const at of timeline?.kills ?? []) events.push({ kind: 'kill', time: at });
  const ORDER = { cast: 0, abilityHit: 1, attack: 2, shot: 3, kill: 4 };
  events.sort((x, y) => (x.time - y.time) || (ORDER[x.kind] - ORDER[y.kind]));
  /*
   * With double shots in the chain, attacks are numbered as counters see them:
   * Kraken Slayer's third hit and Guinsoo's third count the second shot too.
   */
  if (events.some((ev) => ev.kind === 'shot')) {
    let n = 0;
    for (const ev of events) if (ev.kind === 'attack' || ev.kind === 'shot') ev.index = ++n;
  }

  const procs = new Map();
  const onHitSums = new Map();
  /** On-hit an attack spread carries to nearby enemies, by source and type. */
  const spreadSums = new Map();
  for (const ev of events) {
    if (ev.kind === 'kill') {
      for (const e of unit.effects) e.onKill?.({ unit, target, time: ev.time, ceiling: true });
      continue;
    }
    if (ev.kind === 'cast') {
      for (const e of unit.effects) {
        e.onAbilityCast?.({ unit, target, time: ev.time, slot: ev.slot, ceiling: true });
      }
      /*
       * An ability that applies on-hit itself. The simulator applied it and
       * the ceiling did not, so Yone's Q realised more than the ceiling that
       * bounds it; Katarina's daggers and Yi's Alpha Strike, which apply it at
       * a reduced strength, counted it nowhere. Applied once and scaled, as
       * the simulator does, so per-attack counters are not advanced by it.
       */
      const s = ev.hit ? slots.find((x) => x.slot === ev.slot) : null;
      const applications = (s?.spec.hits ?? [])
        .reduce((n, h) => n + unit.onHitApplications(ev.slot, h), 0);
      if (applications > 0) {
        for (const e of unit.effects) {
          if (!e.onHit) continue;
          const out = e.onHit({ unit, target, time: ev.time, attackIndex: null, ceiling: true, fromAbility: true }) ?? [];
          let acc = onHitSums.get(e);
          if (!acc) { acc = { byKey: new Map(), fired: new Map() }; onHitSums.set(e, acc); }
          for (const d of out) {
            if (d.extraTargetsOnly) continue;
            const key = `${d.source ?? e.name}|${d.type}|st`;
            if (!ready(key, ev.time, d.internalCooldown)) continue;
            const v = deal(d.amount * applications, d.type, d.canCrit, d.source ?? e.name, ev.time, {
              scale: ev.weight, row: `onhit:${e.name}:${key}`,
            }) * ev.weight;
            if (!(v > 0)) continue;
            acc.byKey.set(key, (acc.byKey.get(key) ?? 0) + v);
            acc.fired.set(key, (acc.fired.get(key) ?? 0) + ev.weight);
          }
        }
      }
    }
    if ((ev.kind === 'cast' && ev.hit) || ev.kind === 'abilityHit') {
      /*
       * Effects that fire when an ability damages a champion: Luden's Echo,
       * Liandry's Torment's burn, Malignance, Stormsurge's Squall, Arcane Comet
       * and Scorch. Fires once per cast, which is what "damaging a champion
       * with an ability" means.
       */
      for (const e of unit.effects) {
        if (!e.onAbilityHit) continue;
        const out = e.onAbilityHit({
          unit, target, time: ev.time, source: ev.label, ceiling: true,
        }) ?? [];
        for (const d of out) {
          const k = `${d.source ?? e.name}|${d.type}`;
          if (!ready(k, ev.time, d.internalCooldown)) continue;
          const v = deal(d.amount, d.type, d.canCrit, d.source ?? e.name, ev.time,
            { scale: ev.weight, row: `proc:${k}` }) * ev.weight;
          if (!(v > 0)) continue;
          const cur = procs.get(k) ?? { sum: 0, n: 0 };
          cur.sum += v; cur.n += ev.weight;
          procs.set(k, cur);
        }
      }
      continue;
    }
    if (ev.kind !== 'attack' && ev.kind !== 'shot') continue;
    // A second shot fires no bolts and spreads nothing; it is on-hit on the target.
    const shot = ev.kind === 'shot';

    /*
     * Guinsoo's "applies On-Hit effects twice" on every third attack. The
     * simulation applied it and the ceiling did not, so on a Guinsoo build
     * the simulated damage climbed above the ceiling that is supposed to
     * bound it -- Kled's realised DPS came out 1,704 against a ceiling of
     * 1,657. Rune procs are on-*attack* triggers rather than on-hit effects
     * and are excluded here exactly as they are in the simulation. Asked once
     * per attack, because Dusk and Dawn's extra application is spent by asking.
     */
    let multiplier = 1;
    for (const other of unit.effects) {
      if (!other.onHitMultiplier) continue;
      multiplier = Math.max(multiplier, other.onHitMultiplier({
        unit, target, attackIndex: ev.index, time: ev.time, ceiling: true,
      }));
    }
    /** This attack's on-hit damage on the attacked enemy, by type, for a spread. */
    const attackOnHit = new Map();
    for (const e of unit.effects) {
      if (!e.onHit) continue;
      // Item on-hit effects, and kit effects that declare themselves on-hit.
      const isOnHit = e.source?.startsWith('item:') || e.isOnHit;
      const repeats = isOnHit ? multiplier : 1;
      const out = e.onHit({
        unit, target, time: ev.time, attackIndex: ev.index, ceiling: true,
      }) ?? [];
      let acc = onHitSums.get(e);
      if (!acc) { acc = { byKey: new Map(), fired: new Map() }; onHitSums.set(e, acc); }
      for (const d of out) {
        if (shot && d.extraTargetsOnly) continue;
        // Keep each effect's damage under its real type and its own source name.
        const key = `${d.source ?? e.name}|${d.type}|${d.extraTargetsOnly ? 'aoe' : 'st'}`;
        // Phantom Hit doubles on-hit on the attacked enemy only; it fires no extra bolts.
        const reps = d.extraTargetsOnly || d.repeatsOnHit === false ? 1 : repeats;
        for (let i = 0; i < reps; i++) {
          if (!ready(key, ev.time, d.internalCooldown)) break;
          const v = deal(d.amount, d.type, d.canCrit, d.source ?? e.name, ev.time, {
            scale: ev.weight, row: `onhit:${e.name}:${key}`, hits: !d.extraTargetsOnly,
          }) * ev.weight;
          if (!(v > 0)) continue;
          if (isOnHit && !d.extraTargetsOnly) attackOnHit.set(d.type, (attackOnHit.get(d.type) ?? 0) + v);
          acc.byKey.set(key, (acc.byKey.get(key) ?? 0) + v);
          acc.fired.set(key, (acc.fired.get(key) ?? 0) + ev.weight);
        }
      }
    }
    // The kit's own true on-hit damage takes the Phantom Hit as well.
    if (multiplier > 1) {
      for (const k of kitOnHits) {
        const scale = ev.weight * (multiplier - 1);
        const extra = deal(k.value, k.type, k.canCrit, k.label, ev.time,
          { scale, row: k.row.key }) * scale;
        if (!(extra > 0)) continue;
        k.row.singleTarget += extra;
        k.row.total += extra * k.row.targets;
        k.row.instances += ev.weight * (multiplier - 1);
        singleTarget += extra;
        total += extra * k.row.targets;
      }
    }
    /*
     * An attack that spreads (Yunara's Q active) carries this attack's on-hit
     * to the enemies around the target at a reduced share. The kit's own
     * on-hit, which is walked with the ability rows, is counted here as well.
     */
    for (const e of unit.effects) {
      if (shot) break;
      const sp = e.spreadsOnHit?.({ unit, time: ev.time });
      if (!sp) continue;
      const byType = new Map(attackOnHit);
      for (const k of kitOnHits) {
        const v = deal(k.value, k.type, k.canCrit, k.label, ev.time, { scale: ev.weight, row: null, hits: false }) * ev.weight;
        if (v > 0) byType.set(k.type, (byType.get(k.type) ?? 0) + v);
      }
      for (const [type, v] of byType) {
        const key = `${sp.source}|${type}`;
        const cur = spreadSums.get(key) ?? { sum: 0, n: 0, targets: sp.targets };
        cur.sum += v * sp.efficacy * sp.targets;
        cur.n += ev.weight;
        spreadSums.set(key, cur);
      }
    }
  }

  for (const [k, { sum, n, targets }] of spreadSums) {
    const [source, type] = k.split('|');
    // On other enemies only, exactly as the spread's own physical damage is.
    total += sum;
    rows.push({
      key: `spread:${k}`, source, type, instances: n,
      singleTarget: 0, total: sum, targets: 1, aoeKind: 'splash',
      extraTargetsOnly: true, extraTargets: targets,
    });
  }

  for (const [k, { sum, n }] of procs) {
    const [source, type] = k.split('|');
    singleTarget += sum;
    total += sum;
    rows.push({
      key: `proc:${k}`,
      source, type, instances: n,
      singleTarget: sum, total: sum, targets: 1, aoeKind: 'single',
    });
  }

  /*
   * What share of the attack reaches those extra targets. Runaan's bolts carry
   * 65% of attack damage, so an effect sized by the attack -- Yunara's passive
   * converting a share of her critical strike -- reaches each of them at 65%,
   * not in full and not never.
   */
  const extraTargetRatio = unit.effects
    .reduce((r, e) => (e.carriesOnHit ? (e.extraTargetDamageRatio ?? 1) : r), 1);
  for (const [e, { byKey, fired }] of onHitSums) {
    /*
     * Extra targets. `extraTargets` was declared by four items and read by
     * nothing, so every one of them counted as single-target -- Runaan's, whose
     * entire purpose is hitting three enemies, added nothing at all.
     *
     * It is a property of the build, not of one effect: Runaan's bolts carry
     * *other* items' on-hit effects to the extra targets. The effect that
     * declares it accounts for its own multi-target damage itself, so it is
     * excluded from its own multiplier.
     *
     * An effect whose magnitude is derived from the attack that triggered it
     * does not splash at full value. Yunara's passive converts a share of her
     * critical strike into magic damage, so multiplying it by Runaan's extra
     * targets assumed each bolt critically struck for the same amount -- bolts
     * deal a fraction of attack damage and do not critically strike at all.
     */
    const carried = e.scalesWithAttack ? 1 + buildExtraTargets * extraTargetRatio
      : 1 + buildExtraTargets;
    for (const [key, sum] of byKey) {
      const [source, type, scope] = key.split('|');
      /*
       * Declaring `extraTargets` excused the whole effect, so Yunara's Q --
       * which declares it for its own spread -- kept its on-hit magic damage on
       * one enemy beside a Nashor's proc from the same attack credited across
       * three. Only the damage the effect already spreads itself, and a cleave
       * that is not an on-hit effect, stay out of the bolts.
       */
      const selfSpread = scope === 'aoe' || e.carriesOnHit || (e.extraTargets && !e.isOnHit);
      const hitTargets = selfSpread ? 1 : carried;
      // Extra-target damage belongs to the multi-target total and never to the
      // single-target figure, which is the whole reason it is marked.
      if (scope !== 'aoe') singleTarget += sum;
      total += sum * (aoe ? hitTargets : 1);
      rows.push({
        key: `onhit:${e.name}:${key}`,
        /*
         * How many times this effect actually landed, not how many attacks
         * there were. The attack count was reported regardless of gating, so a
         * proc on a six-attack charge and one on every swing both read the
         * same, and the figure said nothing about either.
         */
        source, type, instances: fired.get(key) ?? 0,
        /*
         * Damage that only ever lands on *other* enemies contributes nothing to
         * the single target, and the row has to say so. The aggregate above
         * already excluded it; the row did not, and anything reading rows
         * instead of totals therefore credited Runaan's bolts to the one enemy
         * they cannot hit. On a first-item comparison that was 43% of the
         * item's damage and put it top of a single-target ranking.
         */
        singleTarget: scope === 'aoe' ? 0 : sum,
        extraTargetsOnly: scope === 'aoe',
        /** How many *other* enemies this row reaches, when it is bolt damage. */
        extraTargets: scope === 'aoe' ? (e.extraTargets || buildExtraTargets) : 0,
        total: sum * (aoe ? hitTargets : 1),
        targets: aoe ? hitTargets : 1,
        aoeKind: hitTargets > 1 ? 'splash' : 'single',
      });
    }
  }

  /* periodic effects: auras and burns, integrated over the window */
  for (const e of unit.effects) {
    if (!e.tick) continue;
    const dt = 1 / 60;
    const byKey = new Map();
    for (let t = 0; t < duration; t += dt) {
      for (const d of e.tick({ unit, target, time: t, ceiling: true }, dt) ?? []) {
        // Keyed by the damage's own source, as the on-hit path is. Keying by
        // the effect name discarded it, so Sunfire's Immolate reported under
        // the item rather than under the effect that dealt it.
        const k = `${d.source ?? e.name}|${d.type}`;
        const v = deal(d.amount, d.type, d.canCrit, d.source ?? e.name, t, { row: `tick:${e.name}:${k}` });
        if (!(v > 0)) continue;
        byKey.set(k, (byKey.get(k) ?? 0) + v);
      }
    }
    /*
     * An aura burns everyone standing in it. Counting it against one target
     * valued Sunfire Aegis and its family at their single-target damage, which
     * is the one thing nobody buys them for. The radius is published.
     */
    const auraTargets = (aoe && e.auraRadius > 0)
      ? expectedTargets({ kind: 'circle', radius: e.auraRadius }, opts) : 1;
    for (const [k, sum] of byKey) {
      const [source, type] = k.split('|');
      singleTarget += sum;
      total += sum * auraTargets;
      rows.push({
        key: `tick:${e.name}:${k}`,
        source, type, instances: 0,
        singleTarget: sum, total: sum * auraTargets,
        targets: auraTargets, aoeKind: 'aura',
      });
    }
  }

  rows.sort((a, b) => b.total - a.total);
  return {
    duration,
    potential: total,
    singleTarget,
    aoeMultiplier: singleTarget > 0 ? total / singleTarget : 1,
    perSecond: total / duration,
    singleTargetPerSecond: singleTarget / duration,
    breakdown: rows,
  };
}

/**
 * Attacks inside the window, as `{ time, index, weight }`, the last one partial.
 *
 * `floor(duration * AS) + 1` is exact for a window that begins on an attack,
 * but it is a step function: every attack speed between 1.67 and 2.0 lands the
 * same six attacks in three seconds. So attack speed contributed *nothing* to
 * burst across that whole band, and on Kled a boot worth 16% attack speed tied
 * with 300g Boots to the decimal while magic penetration -- continuous, and
 * applying to the 7% of his damage that is magic -- took the slot.
 *
 * A fight does not begin at a fixed point in the attack rhythm. Averaged over
 * the phases a window could start at, the count is `1 + duration * AS`: the
 * opening attack plus the rest, continuous and monotonic in attack speed. It is
 * never below the integer count, so the ceiling still cannot fall under what
 * the simulation realises -- the invariant the `+ 1` exists to protect.
 *
 * The chain is walked one gap at a time, the first attack at t=0 as in the
 * simulator, so a windowed bonus shortens exactly the gaps it covers. At a
 * constant rate the count is the same `1 + duration * AS`.
 */
const attackTimings = (unit, target, duration, uptime = 1) => {
  const share = Math.max(0, Math.min(1, uptime));
  const out = [];
  let t = 0;
  for (let i = 1; i < 1e5; i++) {
    const gap = unit.attackGapAt({ target, time: t, attackIndex: i, ceiling: true });
    out.push({ time: t, weight: share, index: i });
    if (!(t + gap <= duration + 1e-9)) {
      const partial = Number.isFinite(gap) ? (duration - t) / gap : 0;
      if (partial > 1e-9) out.push({ time: t + gap, weight: partial * share, index: i + 1 });
      break;
    }
    t += gap;
  }
  return out;
};

function collectAmps(unit, target, time, type = null, source = null, ceiling = false) {
  const amps = [];
  for (const e of unit.effects) {
    if (!e.amps) continue;
    amps.push(...(e.amps({ unit, target, time, type, source, ceiling }) ?? []));
  }
  return amps;
}

/**
 * Damage composition of a build: how much of its output is physical, magic and
 * true. This is what tells you whether the enemy can itemize against you, and
 * whether armour or magic penetration is worth buying.
 */
export function damageProfile(unit, target, opts = {}) {
  const p = potentialDamage(unit, target, opts);
  const byType = { physical: 0, magic: 0, true: 0, mixed: 0 };
  for (const r of p.breakdown) byType[r.type] = (byType[r.type] ?? 0) + r.total;
  const total = Object.values(byType).reduce((a, b) => a + b, 0) || 1;
  return {
    physical: byType.physical / total,
    magic: byType.magic / total,
    true: byType.true / total,
    mixed: byType.mixed / total,
    total,
  };
}

/* ───────────────────────────────────────────────────── survivability */

/**
 * Effective health: how much raw damage of a given type the unit can absorb.
 *
 *   eHP = HP * (1 + resist/100)
 *
 * which is exactly HP divided by the mitigation multiplier, so it is directly
 * comparable to a damage number.
 */
export function effectiveHealth(unit, { physicalShare = 0.5, magicShare = 0.5, flatPen = 0, percentPen = 0 } = {}) {
  const hp = unit.stats.totalOf('maxHealth');
  const armor = Math.max(0, unit.stats.totalOf('armor') * (1 - percentPen) - flatPen);
  const mr = Math.max(0, unit.stats.totalOf('magicResist') * (1 - percentPen) - flatPen);

  const vsPhysical = hp * (1 + armor / 100);
  const vsMagic = hp * (1 + mr / 100);
  const trueShare = Math.max(0, 1 - physicalShare - magicShare);

  // Mixed eHP is the harmonic combination: the share-weighted mitigation.
  const mitigation = physicalShare * (100 / (100 + armor))
    + magicShare * (100 / (100 + mr))
    + trueShare;
  return {
    hp,
    armor,
    magicResist: mr,
    vsPhysical,
    vsMagic,
    vsTrue: hp,
    mixed: mitigation > 0 ? hp / mitigation : hp,
    physicalShare,
    magicShare,
  };
}

/**
 * Sustain: health recovered per second from every source the build provides.
 *
 * Lifesteal applies to auto-attack damage, omnivamp to all damage, spell vamp
 * to ability damage; the map's own vamp constants govern how much of that
 * carries over from area and damage-over-time effects.
 */
export function sustain(unit, target, opts = {}) {
  const { duration = 10 } = opts;
  const constants = unit.dataset.constants ?? {};
  const sim = simulate({
    unit, target,
    duration,
    rotation: opts.rotation ?? ['q', 'w', 'e', 'r'],
  });

  const aaDamage = sim.breakdown
    .filter((b) => b.source === 'Auto Attack')
    .reduce((a, b) => a + b.damage, 0);
  const totalDamage = sim.totalDamage;

  const lifeSteal = unit.stats.totalOf('lifeSteal');
  const omnivamp = unit.stats.bonus.omnivamp ?? 0;
  const spellVamp = unit.stats.bonus.spellVamp ?? 0;
  const abilityDamage = Math.max(0, totalDamage - aaDamage);

  const fromLifeSteal = aaDamage * lifeSteal;
  const fromOmnivamp = totalDamage * omnivamp * (constants.omnivampRatio ?? 1);
  const fromSpellVamp = abilityDamage * spellVamp * (constants.spellVampRatio ?? 1);

  // Health regeneration, and any healing or shielding the kit itself provides.
  const regenPerSec = (unit.champion.stats.hpRegen ?? 0)
    * (1 + (unit.stats.bonus.hpRegenPct ?? 0))
    + (unit.stats.bonus.hpRegenFlat ?? 0) / 5;

  const kit = kitSustain(unit, target, duration);

  /*
   * Flat healing per attack -- Cull's Reap. Declared by the content layer and
   * read by nothing, so an item whose entire purpose is sustain contributed
   * none of it.
   */
  const attacks = sim.breakdown
    .filter((b) => b.source === 'Auto Attack')
    .reduce((a, b) => a + b.hits, 0);
  const fromOnHitHealing = (unit.effects ?? [])
    .reduce((a, e) => a + (e.onHitHealing > 0 ? e.onHitHealing * attacks : 0), 0);

  /*
   * Healing and shielding an item provides in its own right: Bloodthirster's
   * shield from excess lifesteal, Cryptbloom's nova on a takedown. Several such
   * items were registered as "survivability only" stubs and then contributed no
   * survivability, because nothing collected it.
   */
  const fromItemSustain = (unit.effects ?? []).reduce((a, e) => {
    const v = e.sustainAmount?.({ unit, target, duration, totalDamage, aaDamage });
    return a + (Number.isFinite(v) && v > 0 ? v : 0);
  }, 0);

  const total = fromItemSustain + fromOnHitHealing + fromLifeSteal + fromOmnivamp + fromSpellVamp
    + regenPerSec * duration + kit.total;

  return {
    duration,
    lifeSteal: fromLifeSteal,
    omnivamp: fromOmnivamp,
    spellVamp: fromSpellVamp,
    regen: regenPerSec * duration,
    kitHealing: kit.healing,
    kitShielding: kit.shielding,
    total,
    perSecond: total / duration,
    /*
     * Every contributor, not just the kit's. This listed only abilities, so a
     * build sustaining 695 a fight off lifesteal and item shields reported no
     * sources at all -- the field existed and nothing ever filled it for the
     * contributors that usually dominate.
     */
    sources: [
      ...kit.sources,
      ...[
        ['lifesteal', fromLifeSteal],
        ['omnivamp', fromOmnivamp],
        ['spell vamp', fromSpellVamp],
        ['regeneration', regenPerSec * duration],
        ['item healing and shields', fromItemSustain],
        ['on-hit healing', fromOnHitHealing],
      ].filter(([, amount]) => amount > 0)
        .map(([source, amount]) => ({ source, kind: 'heal', amount })),
    ],
  };
}

/**
 * Healing and shielding from the champion's own kit, using the calculations the
 * tooltip marks with `<healing>` / `<shield>` markup.
 */
function kitSustain(unit, target, duration) {
  let healing = 0;
  let shielding = 0;
  const sources = [];
  const hsp = 1 + (unit.stats.bonus.healShieldPower ?? 0);

  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spell = unit.spell(slot);
    if (!spell?.calcRoles) continue;
    const cd = unit.attackRefundedCooldown(slot, unit.cooldownOf(slot));
    const casts = cd > 0 ? Math.max(1, Math.floor(duration / cd)) : 1;

    for (const [calcName, role] of Object.entries(spell.calcRoles)) {
      if (role.kind !== 'support') continue;
      const value = unit.evaluate(slot, calcName, { target });
      if (!value || !Number.isFinite(value) || value <= 0) continue;
      const amount = value * casts * hsp;
      if (role.role === 'heal') healing += amount; else shielding += amount;
      sources.push({
        source: `${slot.toUpperCase()} ${spell.name ?? ''}`.trim(),
        calc: calcName, kind: role.role, amount,
      });
    }
  }
  return { healing, shielding, total: healing + shielding, sources };
}

/**
 * Survivability: effective health plus what the build recovers during a fight,
 * expressed as the total damage it can absorb over the window.
 */
/**
 * Damage reduction contributed by effects rather than by resistances.
 *
 * Randuin's Omen, Doran's Shield, Frozen Heart and Bramble Vest all reduce what
 * an attacker actually lands, and every one of those fields was declared by the
 * content layer and read by nothing -- so items bought specifically to survive
 * attacks counted only their raw armour and health.
 *
 * Scoped to basic attacks, which is what these effects reduce; ability damage
 * passes through untouched. Returns the share of incoming attack damage that
 * still lands.
 */
export function incomingAttackMultiplier(unit, { attackerAttacks = 20 } = {}) {
  let mult = 1;
  let flat = 0;
  let critReduction = 0;
  let asSlow = 0;
  for (const e of unit.effects ?? []) {
    if (e.incomingAttackReduction > 0) mult *= 1 - e.incomingAttackReduction;
    if (e.incomingAttackFlatBlock > 0) flat += e.incomingAttackFlatBlock;
    if (e.incomingCritReduction > 0) critReduction = Math.max(critReduction, e.incomingCritReduction);
    if (e.enemyAttackSpeedReduction > 0) asSlow = Math.max(asSlow, e.enemyAttackSpeedReduction);
  }
  /*
   * A crit-damage reduction is worth the share of attacks that crit; without a
   * known attacker, half is assumed and stated rather than hidden.
   */
  mult *= 1 - critReduction * 0.5;
  // Slowing the attacker's rate reduces damage taken over a window one for one.
  mult *= 1 - Math.min(0.5, asSlow);
  return { multiplier: Math.max(0.1, mult), flatPerAttack: flat, attackerAttacks };
}

export function survivability(unit, target, opts = {}) {
  const ehp = effectiveHealth(unit, opts);
  const sus = sustain(unit, target, opts);
  const inc = incomingAttackMultiplier(unit, opts);
  /*
   * Effect-based reduction applies to the attack share of incoming damage only,
   * so it is weighted by that share rather than applied to the whole pool.
   */
  const attackShare = opts.physicalShare ?? 0.5;
  const effectFactor = 1 / (1 - attackShare * (1 - inc.multiplier));
  /*
   * Flat damage blocked per incoming attack -- Bone Plating, Doran's Shield --
   * is worth that much extra health for every attack it blocks. It was being
   * collected and then read by nothing, so a rune whose whole effect is a flat
   * block contributed nothing at all.
   */
  const flatBlocked = inc.flatPerAttack * inc.attackerAttacks * attackShare;
  return {
    ...ehp,
    mixed: ehp.mixed * effectFactor,
    attackDamageTakenMultiplier: inc.multiplier,
    sustain: sus,
    /**
     * Effective damage absorbed: raw eHP plus recovery, scaled by the same
     * mitigation, since healed health is re-mitigated when it is chewed through
     * a second time.
     */
    flatDamageBlocked: flatBlocked,
    effectiveDamageAbsorbed: ehp.mixed * effectFactor + flatBlocked
      + sus.total * (ehp.mixed * effectFactor / Math.max(1, ehp.hp)),
  };
}

/**
 * A copy of a build whose situational context is resolved for a given window
 * and ceiling setting. Both are applied once, at build time: ramping effects
 * (Conqueror's stacks, any `reachableStacks` caller) read `config.duration`,
 * and conditionally granted stats read `config.ceiling`. Changing either after
 * construction does not change them, so the unit has to be rebuilt.
 */
function forContext(unit, { duration, ceiling }) {
  const sameWindow = (unit.config?.duration ?? 10) === duration;
  const sameCeiling = (unit.config?.ceiling === true) === (ceiling === true);
  if (sameWindow && sameCeiling) return unit;
  return new Unit({
    dataset: unit.dataset,
    champion: unit.champion,
    level: unit.level,
    ranks: unit.ranks,
    items: unit.items.map((i) => i.id),
    runes: unit.runes.map((r) => r.id),
    registry: unit.registry,
    config: { ...unit.config, duration, ceiling },
  });
}

/* ──────────────────────────────────────────────────────────── teamfight */

const rowKey = (r) => `${r.source}|${r.type}|${r.aoeKind ?? 'single'}`;

/**
 * Damage over a fight against a whole team, each enemy at its own resistances.
 *
 * The single-dummy ceiling scores penetration against one armour value and
 * credits every extra area target with the priority target's resistances.
 * Here each enemy gets a full pass and area damage is spread over the enemies
 * it reaches. Two totals come back: everything the build puts out across the
 * team, and what lands on the enemy it is trying to kill.
 */
export function teamfightDamage(unit, composition, opts = {}) {
  const comp = composition ?? COMPOSITIONS.standard;
  const enemies = comp.enemies ?? [];
  if (!enemies.length) return null;
  const pri = Math.max(0, Math.min(comp.priority ?? 0, enemies.length - 1));
  const duration = opts.duration ?? 35;

  const constants = unit.dataset?.constants;
  const per = enemies.map((e) => potentialDamage(
    unit,
    new Target({
      constants, health: e.health, bonusHealth: e.bonusHealth ?? 0,
      armor: e.armor, magicResist: e.magicResist, respawn: true,
    }),
    { ...opts, duration },
  ));
  const byKey = per.map((p) => new Map((p.breakdown ?? []).map((r) => [rowKey(r), r])));

  let team = 0;
  let priority = 0;
  const contribution = [];
  for (const row of per[pri].breakdown ?? []) {
    const key = rowKey(row);
    /*
     * Bolt damage never touches the priority target; it is spread across the
     * enemies beside them, at each of their own resistances.
     */
    if (row.extraTargetsOnly) {
      let left = Math.min(row.extraTargets ?? 0, enemies.length - 1);
      let spread = 0;
      for (let i = 0; i < enemies.length && left > 1e-9; i++) {
        if (i === pri) continue;
        const share = Math.min(1, left);
        const other = byKey[i].get(key);
        if (other) spread += (other.total ?? 0) * share;
        left -= share;
      }
      team += spread;
      contribution.push({ source: row.source, type: row.type, team: spread, priority: 0 });
      continue;
    }
    priority += row.singleTarget;
    let total = row.singleTarget;
    /*
     * Extra targets are taken in team order, skipping the priority who already
     * took a share. `targets` is fractional by design -- 2.5 means "two for
     * certain and a coin flip on the third" -- so the last enemy reached is
     * weighted by the remainder rather than rounded into or out of the fight.
     */
    let remaining = Math.max(0, Math.min(row.targets ?? 1, enemies.length) - 1);
    for (let i = 0; i < enemies.length && remaining > 1e-9; i++) {
      if (i === pri) continue;
      const share = Math.min(1, remaining);
      const other = byKey[i].get(key);
      if (other) total += other.singleTarget * share;
      remaining -= share;
    }
    team += total;
    contribution.push({ source: row.source, type: row.type, team: total, priority: row.singleTarget });
  }

  contribution.sort((a, b) => b.team - a.team);
  return {
    composition: comp.label ?? 'team',
    duration,
    team,
    priority,
    teamPerSecond: duration > 0 ? team / duration : 0,
    priorityPerSecond: duration > 0 ? priority / duration : 0,
    enemies: enemies.map((e) => e.name),
    contribution,
  };
}

/* ─────────────────────────────────────────────────────── combined view */

const registryOf = (unit, opts) => opts?.registry ?? unit.registry;

/** Every form this champion's specs declare, in declaration order. */
function formsOf(unit, registry) {
  const names = new Set();
  for (const slot of ['p', 'q', 'w', 'e', 'r']) {
    const spec = registry?.abilitySpec(unit.champion.alias, slot);
    for (const hit of spec?.hits ?? []) {
      for (const name of Object.keys(hit.forms ?? {})) names.add(name);
      // A hit that exists only in a form names that form too, or it would never
      // be evaluated: Jayce's Thundering Blow is hammer-only and vanished.
      if (hit.onlyInForm) names.add(hit.onlyInForm);
    }
  }
  return [...names];
}

/** Gold spent on a build. */
export const buildGold = (unit) => unit.items.reduce((a, i) => a + (i.gold?.total ?? 0), 0);

/**
 * Full metric set for one build, which is what the optimizer scores against and
 * what `lol-dps metrics` prints.
 */
export function evaluateBuild(unit, target, opts = {}) {
  const duration = opts.duration ?? 10;
  const sim = simulate({
    unit, target, duration,
    rotation: opts.rotation ?? ['q', 'w', 'e', 'r'],
  });
  /*
   * A form is a state, not a per-ability choice. Shyvana in dragon form has a
   * dragon Q *and* a dragon E; the ceiling is the better of the two whole kits,
   * not the best of each ability taken separately. Every form is evaluated in
   * full and the strongest wins, so a mixed-form champion can never be scored.
   */
  const forms = formsOf(unit, registryOf(unit, opts));
  let form = null;
  if (forms.length) {
    let best = potentialDamage(unit, target, { ...opts, duration }).singleTarget;
    for (const candidate of forms) {
      const v = potentialDamage(unit, target, { ...opts, duration, form: candidate })
        .singleTarget;
      if (v > best) { best = v; form = candidate; }
    }
  }

  const potential = potentialDamage(unit, target, { ...opts, duration, form });
  /*
   * Survivability is a capability metric in the same sense as potential damage:
   * how much this build could absorb. It is therefore measured at the ceiling,
   * so an item whose defensive effect is conditional -- Cryptbloom's nova on a
   * takedown, Sterak's on dropping low -- counts toward it. Measured on the
   * realised unit those items contributed nothing anywhere, which is how
   * several came to be registered as survivability-only stubs that supplied no
   * survivability.
   */
  const surv = survivability(forContext(unit, { duration, ceiling: true }), target, opts);
  const profile = damageProfile(unit, target, { ...opts, duration });
  const gold = buildGold(unit);

  /*
   * Burst: one rotation with no cooldown repeats, the assassin-facing number.
   *
   * The unit is rebuilt for the shorter window rather than merely being asked
   * for a 3-second total. Ramping effects resolve in `onBuild`, against
   * `config.duration`, so a unit built for a ten-second fight has already
   * banked its full stack count -- Conqueror arrived at burst scoring with all
   * twelve stacks and won comparisons it should lose by construction, since a
   * three-second window is exactly the case it has not yet ramped in.
   */
  /*
   * Burst is single-target. It is the number for killing a priority target, so
   * counting a hydra cleaving the enemies beside them makes it mean something
   * else: on the multi-target total an attack damage build won burst on Ahri
   * and Veigar, and on the single-target figure ability power wins on both, by
   * a margin, which is what a burst mage is.
   */
  /*
   * The same ceiling, at the rate this champion actually attacks.
   *
   * `potentialDps` is the pure ceiling and stays that way: nothing lost, which
   * means ten unbroken seconds of auto-attacks for everyone. That is a fair
   * description of a ceiling and a useless thing to optimise against, because
   * at full uptime attack damage wins for every champion in the game. Searching
   * on it returned one identical build -- Runaan's, Botrk, Dominik's, Yun Tal,
   * Gunmetal Greaves -- for all twenty champions sampled, Veigar and Karthus
   * included.
   *
   * So the search scores this instead: everything still connects, AoE still
   * reaches its targets, but a mage is not credited with a marksman's time
   * spent attacking. Both numbers are reported, because the gap between them is
   * worth seeing.
   */
  const effective = potentialDamage(unit, target, {
    ...opts, duration, attackUptime: sim.attackUptime, form,
  });
  const teamfight = opts.composition
    ? teamfightDamage(unit, opts.composition, {
      ...opts, duration: opts.fightLength ?? 35, attackUptime: sim.attackUptime, form,
    })
    : null;
  const burst = potentialDamage(unit, target, {
    ...opts, duration: 3, attackUptime: sim.attackUptime, form,
  });

  return {
    champion: unit.champion.name,
    patch: unit.dataset.patch,
    gold,
    items: unit.items.map((i) => i.name),
    runes: unit.runes.map((r) => r.name),
    stats: unit.stats.snapshot(),

    realisedDps: sim.dps,
    attackUptime: sim.attackUptime,
    attackUptimeReason: sim.attackUptimeReason,
    potentialDps: potential.perSecond,
    effectiveDps: effective.perSecond,
    effectiveSingleTargetDps: effective.singleTargetPerSecond,
    singleTargetDps: potential.singleTargetPerSecond,
    aoeMultiplier: potential.aoeMultiplier,
    /** How much of the ceiling the simulated rotation actually realises. */
    executionRatio: potential.perSecond > 0 ? sim.dps / potential.perSecond : 0,
    /**
     * Seconds to take the target from full health to zero, at this champion's
     * attack rate with everything connecting; null if the window never gets
     * there. The simulated rotation's own figure is `simulatedTimeToKill`.
     */
    timeToKill: effective.timeToKill ?? null,
    simulatedTimeToKill: sim.timeToKill ?? null,
    burstDamage: burst.singleTarget,

    damageProfile: profile,
    survivability: surv,

    dpsPerGold: gold > 0 ? (sim.dps / gold) * 1000 : 0,
    ehpPerGold: gold > 0 ? (surv.mixed / gold) * 1000 : 0,
    potentialPerGold: gold > 0 ? (potential.perSecond / gold) * 1000 : 0,

    /** Opt-in: one full pass per enemy, too slow for the search to run on every build. */
    teamfight,

    breakdown: sim.breakdown,
    potentialBreakdown: potential.breakdown,
  };
}
