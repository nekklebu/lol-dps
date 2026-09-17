/**
 * Canonical upstream data sources.
 *
 * Two independent feeds are used, because neither alone is sufficient:
 *
 *  - Data Dragon (ddragon): Riot's official CDN. Authoritative for champion base
 *    stats / per-level growth and item gold costs. Versioned by full patch string
 *    ("16.18.1").
 *
 *  - Community Dragon (cdragon): a mirror of the *game client's* raw data files.
 *    This is the only public source for `mSpellCalculations` -- the formula ASTs
 *    the game engine itself evaluates -- and for item stat mods (`mFlat*Mod`).
 *    Versioned by major.minor ("16.18") or "latest".
 */

export const DDRAGON = 'https://ddragon.leagueoflegends.com';
export const CDRAGON = 'https://raw.communitydragon.org';

/** Full patch list, newest first. e.g. ["16.18.1", "16.17.1", ...] */
export const versionsUrl = () => `${DDRAGON}/api/versions.json`;

/** cdragon is keyed by major.minor; ddragon by major.minor.patch. */
export const toCdragonPatch = (v) => v.split('.').slice(0, 2).join('.');

export const ddragon = {
  championIndex: (v) => `${DDRAGON}/cdn/${v}/data/en_US/champion.json`,
  champion: (v, id) => `${DDRAGON}/cdn/${v}/data/en_US/champion/${id}.json`,
  items: (v) => `${DDRAGON}/cdn/${v}/data/en_US/item.json`,
  runes: (v) => `${DDRAGON}/cdn/${v}/data/en_US/runesReforged.json`,
};

const cdBase = (p) => `${CDRAGON}/${p}/plugins/rcp-be-lol-game-data/global/default`;

export const cdragon = {
  championSummary: (p) => `${cdBase(p)}/v1/champion-summary.json`,
  champion: (p, numericId) => `${cdBase(p)}/v1/champions/${numericId}.json`,
  items: (p) => `${cdBase(p)}/v1/items.json`,
  perks: (p) => `${cdBase(p)}/v1/perks.json`,
  perkstyles: (p) => `${cdBase(p)}/v1/perkstyles.json`,
  /** Raw game bin: formula ASTs live here. `alias` is lowercased, e.g. "caitlyn". */
  championBin: (p, alias) =>
    `${CDRAGON}/${p}/game/data/characters/${alias}/${alias}.bin.json`,
  /** Raw game bin for every item: authoritative stat mods + passive data values. */
  itemsBin: (p) => `${CDRAGON}/${p}/game/items.cdtb.bin.json`,
};
