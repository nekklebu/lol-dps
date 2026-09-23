import { isBoots } from '../data/items-view.js';

/**
 * What a build is made of, read off the items it holds.
 *
 * Builds are generated first and described afterwards, so a lethality build
 * shows up as one because it is one, not because a lethality pool was searched.
 * An item's cost is split evenly between the characters it has: Riot publishes
 * no gold-per-stat table, and inventing one would put made-up constants under
 * every label. Coarse, but wrong in ways a reader can see.
 */

/**
 * The characters an item can have, in display order. `specific` ones name a
 * build; the rest are the substrate nearly every physical item shares.
 *
 * On-hit is a behaviour, not a stat line, so it is read from the registry.
 */
const CHARACTERS = [
  { key: 'crit', label: 'crit', specific: true, has: (s) => (s.critChance ?? 0) > 0 || (s.critDamage ?? 0) > 0 },
  {
    key: 'lethality',
    label: 'lethality',
    specific: true,
    has: (s) => (s.lethality ?? 0) > 0 || (s.flatArmorPen ?? 0) > 0 || (s.percentArmorPen ?? 0) > 0,
  },
  { key: 'onHit', label: 'on-hit', specific: true, has: (s, ctx) => ctx.onHit },
  { key: 'attackSpeed', label: 'attack speed', has: (s) => (s.attackSpeedPct ?? 0) > 0 },
  {
    key: 'ap',
    label: 'AP',
    specific: true,
    has: (s) => (s.abilityPower ?? 0) > 0 || (s.flatMagicPen ?? 0) > 0 || (s.percentMagicPen ?? 0) > 0,
  },
  { key: 'ad', label: 'AD', has: (s) => (s.attackDamage ?? 0) > 0 },
  {
    key: 'defensive',
    label: 'defensive',
    has: (s) => (s.health ?? 0) > 0 || (s.armor ?? 0) > 0 || (s.magicResist ?? 0) > 0,
  },
];

/**
 * Every character present in a build, strongest first, as a share of its
 * non-boots gold. Shares need not sum to one: a hybrid item counts toward each
 * character it has.
 */
export function buildProfile(itemIds, { dataset, registry }) {
  const totals = new Map();
  let gold = 0;

  for (const id of itemIds ?? []) {
    const item = dataset.items[id];
    if (!item || isBoots(item)) continue;
    const cost = item.gold?.total ?? 0;
    if (!(cost > 0)) continue;
    gold += cost;

    const spec = registry?.items?.get?.(id);
    const ctx = { onHit: !!spec?.onHit || /on-hit/i.test(item.rawDescription ?? '') };
    const present = CHARACTERS.filter((c) => c.has(item.stats ?? {}, ctx));
    const share = present.length ? cost / present.length : 0;
    for (const c of present) totals.set(c.key, (totals.get(c.key) ?? 0) + share);
  }

  if (!(gold > 0)) return [];
  return CHARACTERS
    .map((c) => ({ key: c.key, label: c.label, specific: !!c.specific, share: (totals.get(c.key) ?? 0) / gold }))
    .filter((c) => c.share > 0)
    .sort((a, b) => b.share - a.share);
}

/**
 * The short phrase beside a build: its specific characters, rescaled among
 * themselves, dropping anything under `floor`. A build with no specific
 * character falls back to its substrate, and one with nothing at all is "mixed".
 */
export function describeBuild(itemIds, engine, { max = 2, floor = 0.15 } = {}) {
  const profile = buildProfile(itemIds, engine);
  const phrase = (parts) => ({
    label: parts.map((c) => `${c.label} ${Math.round(c.share * 100)}%`).join('  '),
    parts,
  });

  const specific = profile.filter((c) => c.specific);
  const total = specific.reduce((n, c) => n + c.share, 0);
  if (total > 0) {
    const scaled = specific
      .map((c) => ({ ...c, share: c.share / total }))
      .filter((c) => c.share >= floor)
      .slice(0, max);
    if (scaled.length) return phrase(scaled);
  }

  const fallback = profile.filter((c) => !c.specific).slice(0, max);
  return fallback.length ? phrase(fallback) : { label: 'mixed', parts: [] };
}
