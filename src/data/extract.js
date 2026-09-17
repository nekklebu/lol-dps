import { f32 } from './util.js';

const SLOTS = ['q', 'w', 'e', 'r'];

/** Damage-type markup Riot wraps around calculation references in tooltips. */
const DAMAGE_TAGS = {
  physicalDamage: 'physical',
  magicDamage: 'magic',
  trueDamage: 'true',
};
const SUPPORT_TAGS = { healing: 'heal', shield: 'shield' };

/**
 * Map calculation name -> semantic role by reading the markup the tooltip wraps
 * it in. `<physicalDamage>@InitialDamage@ physical damage</physicalDamage>`
 * tells us InitialDamage is physical -- machine-derived, not assumed.
 */
export function rolesFromDescription(desc = '') {
  const roles = {};
  const tagRe = /<(physicalDamage|magicDamage|trueDamage|healing|shield)>([\s\S]*?)<\/\1>/g;
  for (const m of desc.matchAll(tagRe)) {
    const role = DAMAGE_TAGS[m[1]] ?? SUPPORT_TAGS[m[1]];
    const kind = DAMAGE_TAGS[m[1]] ? 'damage' : 'support';

    /*
     * Two placeholder forms appear in tooltips:
     *   @CalcName@                    a calculation on this spell
     *   @spell.OtherSpell:CalcName@   a cross-spell reference
     *
     * Form-swap and pet champions use the second form almost exclusively --
     * Jayce, Gnar, Kha'Zix, Illaoi, Elise -- because their tooltips describe
     * abilities that live on a different spell object. Matching only the first
     * form left 34 abilities with no derived damage type at all.
     */
    for (const ref of m[2].matchAll(/@(?:spell\.[A-Za-z0-9_]+:)?([A-Za-z0-9_]+)(\*[\d.]+)?@/g)) {
      const name = ref[1];
      if (!roles[name]) roles[name] = { role, kind };
    }
  }
  return roles;
}

/**
 * Some calculations return a *ratio* rather than a damage number: Vayne's
 * Silver Bolts evaluates to 0.04 with `mDisplayAsPercent`, and the game
 * multiplies it by the target's maximum health. Treating those as raw damage
 * makes 51 abilities across the roster deal essentially zero.
 *
 * The basis is recoverable from the words immediately after the placeholder --
 * "@TotalDamage@ max Health true damage" -- so it is derived, not hand-listed.
 */
export function percentBasisFrom(desc = '', calcName = '') {
  const re = new RegExp(
    `@${calcName}(?:\\*[\\d.]+)?@\\s*(?:of\\s+)?(?:the\\s+)?(?:target's\\s+)?([^<.,;]{0,40})`, 'i');
  const after = (desc.match(re)?.[1] ?? '').replace(/<[^>]+>/g, '').trim();
  if (/max(?:imum)?\s+health/i.test(after)) return 'maxHealth';
  if (/missing\s+health/i.test(after)) return 'missingHealth';
  if (/current\s+health/i.test(after)) return 'currentHealth';
  return null;
}

/** Every calculation the tooltip references, in order, with percent-scale hints. */
export function referencedCalcs(desc = '') {
  const out = new Map();
  for (const m of desc.matchAll(/@([A-Za-z0-9_]+)(?:\*([\d.]+))?@/g)) {
    if (!out.has(m[1])) out.set(m[1], { scale: m[2] ? Number(m[2]) : 1 });
  }
  return out;
}

const mod = (rec, key) => f32(rec?.[key]?.baseValue ?? rec?.[key] ?? null);

/** Bin cooldowns win unless they are missing or uniformly zero. */
function pickCooldown(binCooldown, ddSpell) {
  const usable = binCooldown.length && binCooldown.some((v) => v > 0);
  if (usable) return binCooldown;
  const burn = ddSpell?.cooldownBurn;
  if (!burn || burn === '0') return binCooldown;
  const parsed = burn.split('/').map(Number);
  if (parsed.some(Number.isNaN)) return binCooldown;
  // ddragon burn strings are rank 1..N; pad slot 0 so the 7-slot rule applies.
  return parsed.length >= 6 ? parsed : [parsed[0], ...parsed];
}

/**
 * Riot serialises per-rank arrays either bare (`[10,9,8]`) or wrapped
 * (`{values:[10,9,8]}`) depending on the field. Normalise both.
 */
const arrOf = (v) => {
  if (Array.isArray(v)) return v.map(f32);
  if (v && Array.isArray(v.values)) return v.values.map(f32);
  if (typeof v === 'number') return [f32(v)];
  return [];
};

/**
 * Base stats, preferring the raw character record and falling back to Data
 * Dragon field by field.
 *
 * The record wins where both exist: it carries `attackSpeedRatio` (ddragon
 * omits it entirely) and it is *correct* where ddragon has gone stale --
 * ddragon reports Caitlyn's attackdamageperlevel as 0 while the game record
 * holds the real 3.8. Some fields are hashed out of the record entirely
 * (mana), so ddragon covers those.
 */
export function baseStatsFromRecord(rec = {}, dd = null) {
  const pick = (recKeys, ddKey, scale = 1) => {
    for (const k of recKeys) {
      const v = mod(rec, k);
      if (v !== null && v !== undefined) return v;
    }
    const v = dd?.[ddKey];
    return v === undefined ? null : f32(v * scale);
  };

  return {
    hp: pick(['baseHPModifiable'], 'hp'),
    hpPerLevel: pick(['hpPerLevelModifiable'], 'hpperlevel'),
    mp: pick(['baseStaticManaModifiable', 'baseMP'], 'mp'),
    mpPerLevel: pick(['mpPerLevelModifiable'], 'mpperlevel'),
    ad: pick(['baseDamageModifiable'], 'attackdamage'),
    adPerLevel: pick(['damagePerLevelModifiable'], 'attackdamageperlevel'),
    armor: pick(['baseArmorModifiable'], 'armor'),
    armorPerLevel: pick(['armorPerLevelModifiable'], 'armorperlevel'),
    mr: pick(['baseMR', 'baseSpellBlockModifiable'], 'spellblock'),
    mrPerLevel: pick(['mrPerLevel', 'spellBlockPerLevelModifiable'], 'spellblockperlevel'),
    attackSpeed: pick(['attackSpeedModifiable'], 'attackspeed'),
    attackSpeedRatio: pick(['attackSpeedRatioModifiable'], 'attackspeed'),
    attackSpeedPerLevel: pick(['attackSpeedPerLevelModifiable'], 'attackspeedperlevel'),
    moveSpeed: pick(['baseMoveSpeedModifiable'], 'movespeed'),
    attackRange: pick(['attackRangeModifiable'], 'attackrange'),
    // Regen is per second in the record and per 5 seconds in ddragon.
    hpRegen: pick(['baseStaticHPRegenModifiable'], 'hpregen', 1 / 5),
    hpRegenPerLevel: pick(['hpRegenPerLevelModifiable'], 'hpregenperlevel', 1 / 5),
  };
}

/**
 * Attack windup: the fraction of the attack animation before damage lands.
 * Stored as an offset from a 0.3 baseline, per champion.
 */
export function windupFrom(rec = {}) {
  const off = rec?.basicAttack?.mAttackDelayCastOffsetPercent;
  return off === undefined ? null : f32(0.3 + off);
}

/**
 * Classify an ability's area of effect, and -- critically -- decide whether the
 * geometry Riot ships actually describes the *damage* area or something else.
 *
 * `castRadius` is not reliably a damage radius. Annie's Disintegrate carries
 * `castRadius: 710` against a `castRange` of 625: a damage radius larger than
 * the ability's own cast range is impossible, and the tooltip says "the target"
 * singular. That field is encoding targeting information, not a blast radius.
 * Caitlyn's single-target ultimate likewise reports `castRadius: 100`.
 *
 * So geometry is only trusted when it passes a plausibility check, and the
 * tooltip gets a veto. Every classification records `reason` so it can be
 * audited with `lol-dps ability <champion>` rather than taken on faith.
 */
export function aoeProfileFrom(m, desc = '', castRange = []) {
  const arr = (v) => (Array.isArray(v) ? v : Array.isArray(v?.values) ? v.values : []);
  const first = (v) => arr(v)[0] ?? (typeof v === 'number' ? v : 0);

  const radius = first(m.castRadius);
  const width = m.mLineWidth ?? 0;
  const cone = m.castConeDistance ?? 0;
  const range = castRange[0] ?? 0;
  const text = desc.replace(/<[^>]+>/g, ' ');

  // Tooltip veto: an ability that explicitly resolves on one unit is single
  // target -- unless it also describes an explosion or area on arrival, which
  // is how most "hits the first enemy, then detonates" abilities read.
  const resolvesOnOne = /\b(?:the\s+)?first\s+(?:enemy|champion|target)\b/i.test(text)
    || /\bsingle\s+target\b/i.test(text);
  const piercing = /\b(?:pierc|passing through|through (?:all|enemies)|beyond)/i.test(text);

  // "other enemies can intercept the shot" describes blocking, not splash, so
  // interception language must not be read as an area effect.
  const intercepts = /\b(?:intercept|block(?:ed|s)? the)\b/i.test(text);
  const areaLanguage = !intercepts && (
    /\benemies\b/i.test(text)
    || /\b(?:area|nearby|surrounding|around|splash|explod)/i.test(text));

  const pluralEnemies = areaLanguage;
  const singleTarget = resolvesOnOne && !areaLanguage;

  const out = { kind: 'single', radius: 0, expectedArea: 0, reason: '' };

  /*
   * Decide whether `castRadius` is plausibly a damage radius.
   *
   * A radius at or above the ability's own cast range is encoding targeting
   * data, not a blast radius (Annie's Disintegrate: radius 710, range 625).
   *
   * Two cases break a naive range comparison:
   *   - self-cast abilities report `castRange: 0`, so any positive radius would
   *     fail. Malphite's Ground Slam, Jax's Grandmaster-at-Arms and Nasus's
   *     Fury of the Sands are all centred on the caster and were wrongly read
   *     as single target -- 16 abilities in total.
   *   - global-range abilities have no meaningful comparison either.
   * Both fall back to an absolute bound, and an absurd value is rejected
   * outright (Shen's Twilight Assault reports 35000).
   */
  const SANE_MAX_RADIUS = 1000;
  const radiusIsDamage = radius > 0 && radius <= SANE_MAX_RADIUS
    && (range === 0 || range >= 2000 ? radius <= 600 : radius < range * 0.9);

  if (singleTarget && !piercing) {
    out.reason = 'tooltip resolves on a single target';
    return out;
  }

  if (cone > 100) {
    out.kind = 'cone';
    out.radius = radius || cone / 3;
    // Sector area, assuming Riot's typical ~60 degree cone.
    out.expectedArea = (Math.PI * cone * cone) / 6;
    out.reason = `cone, distance ${cone}`;
    return out;
  }

  if (width > 0 && (piercing || pluralEnemies)) {
    out.kind = 'line';
    out.radius = width;
    out.expectedArea = width * Math.min(range, 1500);
    out.reason = `line, width ${width}`;
    return out;
  }

  if (radiusIsDamage && pluralEnemies) {
    out.kind = 'circle';
    out.radius = radius;
    out.expectedArea = Math.PI * radius * radius;
    out.reason = `circle, radius ${radius} (within cast range ${range})`;
    return out;
  }

  /*
   * A self-cast ability with a plausible radius is an area effect even when the
   * tooltip never says so. Riot writes some of them tersely -- Malphite's
   * Ground Slam is just "slams the ground, dealing magic damage" -- but an
   * ability with no cast range cannot be aimed at a particular enemy, so its
   * damage is necessarily positional.
   */
  if (radiusIsDamage && range === 0) {
    out.kind = 'circle';
    out.radius = radius;
    out.expectedArea = Math.PI * radius * radius;
    out.reason = `circle, radius ${radius} (self-cast: no cast range to aim with)`;
    return out;
  }

  if (radius > 0 && !radiusIsDamage) {
    out.reason = `castRadius ${radius} rejected: not plausible as a damage ` +
      `radius against cast range ${range}`;
  } else if (!pluralEnemies) {
    out.reason = 'tooltip does not reference multiple enemies';
  } else {
    out.reason = 'no usable damage geometry';
  }
  return out;
}

/** Normalise one spell from the raw bin plus its Data Dragon counterpart. */
export function extractSpell(binSpell, ddSpell, cdSpell, slot) {
  const m = binSpell;
  const dataValues = Object.fromEntries(
    (m.DataValues ?? []).map((d) => [d.name, arrOf(d.values)]));
  const effectAmounts = (m.mEffectAmount ?? []).map((e) => arrOf(e?.value ?? e));
  const desc = cdSpell?.dynamicDescription ?? '';
  const roles = rolesFromDescription(desc);
  const calcs = m.mSpellCalculations ?? {};

  const damageCalcs = Object.keys(calcs)
    .filter((n) => roles[n]?.kind === 'damage')
    .map((n) => {
      const entry = { name: n, type: roles[n].role };
      if (calcs[n]?.mDisplayAsPercent) {
        entry.isPercent = true;
        entry.percentOf = percentBasisFrom(desc, n);
      }
      return entry;
    });

  return {
    slot,
    id: ddSpell?.id ?? cdSpell?.spellKey ?? null,
    name: ddSpell?.name ?? cdSpell?.name ?? null,
    maxRank: ddSpell?.maxrank ?? 5,
    /*
     * Cooldowns: prefer the bin, fall back to Data Dragon.
     *
     * Some abilities carry no cooldown field at all (Yunara's W), and chained
     * abilities report 0 on the first link while the real value sits on the
     * follow-ups (Karthus's Lay Waste). Data Dragon's burn strings are reliable
     * here -- they were the ground truth used to validate rank indexing -- so
     * they cover the gap rather than leaving a zero that lets the simulator
     * cast an ability every frame.
     */
    cooldown: pickCooldown(arrOf(m.cooldownTime), ddSpell),
    /*
     * Charge system. Abilities with charges publish a cast lockout as their
     * cooldown (Teemo's Noxious Trap ships 0.25s) and gate the real rate here,
     * so without this they read as castable forty times in ten seconds.
     */
    maxAmmo: arrOf(m.mMaxAmmo),
    ammoRechargeTime: arrOf(m.mAmmoRechargeTime),
    cost: arrOf(m.mana),
    castTime: f32(m.spellCastTime ?? null),
    totalTime: f32(m.spellTotalTime ?? null),
    castRange: arrOf(m.castRangeValues).length ? arrOf(m.castRangeValues) : arrOf(m.castRange),
    castRadius: arrOf(m.castRadius),
    lineWidth: f32(m.mLineWidth ?? null),
    coneDistance: f32(m.castConeDistance ?? null),
    missileSpeed: f32(m.missileSpeed ?? null),
    dataValues,
    effectAmounts,
    calcs,
    calcRoles: roles,
    damageCalcs,
    description: desc,
    aoe: aoeProfileFrom(
      m, desc,
      arrOf(m.castRangeValues).length ? arrOf(m.castRangeValues) : arrOf(m.castRange)),
    // Calculations with no tooltip role: real formulas we cannot classify from
    // data alone. Surfaced so the coverage report can flag them.
    unclassifiedCalcs: Object.keys(calcs).filter((n) => !roles[n]),
  };
}

/** Build the full normalised champion record. */
export function extractChampion({ alias, bin, dd, cd }) {
  const recKey = Object.keys(bin).find((k) => /CharacterRecords\/Root$/.test(k));
  const rec = bin[recKey] ?? {};

  const binSpells = new Map();
  for (const [k, o] of Object.entries(bin)) {
    if (o?.mSpell) binSpells.set(k.split('/').pop().toLowerCase(), o.mSpell);
  }

  const spells = [];
  (dd?.spells ?? []).forEach((s, i) => {
    const bs = binSpells.get((s.id ?? '').toLowerCase());
    if (!bs) return;
    const cdS = (cd?.spells ?? []).find((x) => x.spellKey === SLOTS[i]);
    spells.push(extractSpell(bs, s, cdS, SLOTS[i]));
  });

  /*
   * Passive: no ddragon spell entry, so it has to be found in the bin.
   *
   * There is no naming convention to rely on. Rammus's passive spell is
   * `RammusP`, Malphite's is `MalphiteShield`, Darius's is `DariusHemoMarker`,
   * Twitch's is `TwitchDeadlyVenom`. Matching on a name ending in "passive"
   * found 131 of 173 champions and silently dropped the other 42, Rammus and
   * Malphite among them -- their kits then read as having no passive at all.
   *
   * The character record names it outright in `mCharacterPassiveSpell`, so
   * follow that pointer and keep the old guess only as a fallback.
   */
  const passivePath = rec.mCharacterPassiveSpell
    ?? rec.mCharacterPassiveBuffs?.[0]?.mParentPassiveBuff;
  const pointed = typeof passivePath === 'string'
    ? passivePath.split('/').pop().toLowerCase() : null;
  const passiveKey = (pointed && binSpells.has(pointed))
    ? pointed
    : [...binSpells.keys()].find((k) => /passive$/.test(k));
  const passive = passiveKey
    ? extractSpell(binSpells.get(passiveKey), null, { name: dd?.passive?.name, dynamicDescription: cd?.passive?.description ?? '' }, 'p')
    : null;
  if (passive) { passive.name = dd?.passive?.name ?? passive.name; passive.id = passiveKey; }

  return {
    alias,
    key: Number(dd?.key ?? cd?.id ?? 0),
    name: dd?.name ?? cd?.name ?? alias,
    title: dd?.title ?? cd?.title ?? '',
    roles: cd?.roles ?? [],
    resource: dd?.partype ?? null,
    stats: baseStatsFromRecord(rec, dd?.stats),
    ddStats: dd?.stats ?? null,
    attackWindup: windupFrom(rec),
    critDamageMultiplier: f32(rec.critDamageMultiplier ?? 2),
    acquisitionRange: f32(rec.acquisitionRange ?? null),
    spells,
    passive,
  };
}
