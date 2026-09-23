/**
 * Hand-maintained exclusions.
 *
 * Six-digit ids are filtered automatically. This list exists for anything that
 * slips through with a four-digit id, because no field in Riot's data separates
 * a four-digit alternate-mode item from a Summoner's Rift one -- map flags,
 * `inStore`, `displayInItemSets`, shop-tree tags and categories all match.
 *
 * It is empty, and correctly so. The 25xx block (Hexoptics C44, Actualizer,
 * Dusk and Dawn, Fiendhunter Bolts, Endless Hunger, Bastionbreaker, Bandlepipes,
 * Protoplasm Harness) reads like mode gear but is the 2026 Summoner's Rift item
 * pass. Check the wiki before adding an item on the strength of its name.
 *
 * The list is carried *in the dataset*, written there at build time from
 * `data/excluded-items.json`. It used to be read off disk here on first use,
 * which meant the runtime touched the filesystem and pinned the whole engine to
 * Node -- every other module under `engine/`, `content/` and `analysis/` is
 * plain JavaScript that runs anywhere. A dataset that carries its own
 * exclusions is also simply more honest: the item list a result was computed
 * against travels with it instead of depending on a file that may have moved on.
 */
export function excludedItemIds(dataset) {
  return new Set(dataset?.excludedItems ?? []);
}

/**
 * The canonical Summoner's Rift item list.
 *
 * Riot ships mode variants of many items under mirrored ids, and not all of
 * them are cleanly excluded by the map flags: `3003` (Archangel's Staff) and
 * `323003` are *both* flagged for map 11, differing only in the other maps they
 * allow. 27 item names currently resolve to more than one id this way.
 *
 * Leaving them in has two costs: the coverage denominator roughly doubles with
 * items that never appear in a normal game, and every lookup by name becomes
 * ambiguous. So among purchasable map-11 items sharing a name, the lowest id is
 * treated as canonical -- the mode variants are always the prefixed, larger ids.
 */
export function canonicalItems(dataset) {
  const excluded = excludedItemIds(dataset);
  const sr = Object.values(dataset.items).filter((i) => {
    if (!i.maps?.['11'] || !i.purchasable) return false;
    /*
     * Real Summoner's Rift items all carry four-digit ids (1001 Boots through
     * 8020 Abyssal Mask). Alternate-mode items are minted with a numeric
     * prefix -- 323003, 663039, 667101 -- and some of those are still flagged
     * for map 11, including event items that reference mechanics no normal
     * game has. The id width separates them cleanly: 218 four-digit items
     * against 36 six-digit variants on the current patch.
     */
    if (i.id >= 100000) return false;
    return !excluded.has(i.id);
  });

  // Belt and braces: if a name still resolves twice, the lower id is canonical.
  const byName = new Map();
  for (const item of sr) {
    const existing = byName.get(item.name);
    if (!existing || item.id < existing.id) byName.set(item.name, item);
  }
  return [...byName.values()];
}

/**
 * Whether a champion may buy an item. Riot restricts a few by attack type
 * (`purchaseIdentities`, e.g. Runaan's Hurricane is `["Ranged"]`); a champion
 * is ranged when its base attack range is over 300, as everywhere else here.
 */
export function canPurchase(item, champion) {
  const ids = item?.purchaseIdentities ?? [];
  if (!ids.length) return true;
  const ranged = (champion?.stats?.attackRange ?? 0) > 300;
  return ids.some((id) => (id === 'Ranged' ? ranged : id === 'Melee' ? !ranged : true));
}

/** Boots, by the two signals the dataset carries. */
export const isBoots = (item) => !!item
  && ((item.tags ?? []).includes('Boots') || (item.stats?.moveSpeedFlat ?? 0) >= 40);

/** Canonical items that carry a unique passive or active. */
export function itemsWithPassive(dataset) {
  return canonicalItems(dataset).filter(
    (i) => /<passive>|<active>/i.test(i.rawDescription));
}

/** Resolve one item by id or name against the canonical list. */
export function resolveCanonicalItem(dataset, token) {
  if (/^\d+$/.test(token)) {
    const byId = dataset.items[token];
    if (!byId) throw new Error(`No item with id ${token}`);
    return byId.id;
  }
  const needle = String(token).toLowerCase();
  const all = canonicalItems(dataset);
  const exact = all.find((i) => i.name.toLowerCase() === needle);
  if (exact) return exact.id;
  const matches = all.filter((i) => i.name.toLowerCase().includes(needle));
  if (!matches.length) throw new Error(`No item matching "${token}"`);
  if (matches.length > 1) {
    const names = matches.slice(0, 6).map((i) => `${i.name} (${i.id})`).join(', ');
    throw new Error(`"${token}" is ambiguous: ${names}`);
  }
  return matches[0].id;
}
