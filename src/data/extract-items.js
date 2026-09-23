import { getJSON } from './fetch.js';
import { ddragon, cdragon } from './sources.js';
import { f32 } from './util.js';

/**
 * Item stat fields, enumerated exhaustively from the live item bin (every
 * `*Mod`/lethality field present on any item this patch). Mapping to canonical
 * stat names used by the engine.
 */
export const ITEM_STAT_FIELDS = {
  mFlatHPPoolMod: 'health',
  flatMPPoolMod: 'mana',
  mFlatPhysicalDamageMod: 'attackDamage',
  mFlatMagicDamageMod: 'abilityPower',
  mFlatArmorMod: 'armor',
  mFlatSpellBlockMod: 'magicResist',
  mAbilityHasteMod: 'abilityHaste',
  mPercentAttackSpeedMod: 'attackSpeedPct',
  mPercentMultiplicativeAttackSpeedMod: 'attackSpeedMultiplicative',
  mPercentMovementSpeedMod: 'moveSpeedPct',
  mFlatMovementSpeedMod: 'moveSpeedFlat',
  mFlatCritChanceMod: 'critChance',
  mFlatCritDamageMod: 'critDamage',
  mPercentLifeStealMod: 'lifeSteal',
  PercentOmnivampMod: 'omnivamp',
  mPercentHealingAmountMod: 'healShieldPower',
  mFlatMagicPenetrationMod: 'flatMagicPen',
  mPercentMagicPenetrationMod: 'percentMagicPen',
  mPercentArmorPenetrationMod: 'percentArmorPen',
  mFlatArmorPenetrationMod: 'flatArmorPen',
  PhysicalLethality: 'lethality',
  mPercentTenacityItemMod: 'tenacity',
  mPercentSlowResistMod: 'slowResist',
  mFlatHPRegenMod: 'hpRegenFlat',
  mPercentBaseHPRegenMod: 'hpRegenPct',
  flatMPRegenMod: 'mpRegenFlat',
  percentBaseMPRegenMod: 'mpRegenPct',
  mFlatAttackRangeMod: 'attackRange',
  mPercentCooldownMod: 'cooldownReduction',
};

const stripTags = (s = '') =>
  s.replace(/<br\s*\/?>/g, '\n')
   .replace(/<[^>]+>/g, '')
   .replace(/\n{2,}/g, '\n')
   .trim();

export async function extractItems(patch) {
  const [ddItems, cdItems, bin] = await Promise.all([
    getJSON(ddragon.items(patch.ddragon)),
    getJSON(cdragon.items(patch.cdragon)),
    getJSON(cdragon.itemsBin(patch.cdragon), { label: 'items.cdtb.bin.json' }),
  ]);
  const cdById = new Map(cdItems.map((i) => [i.id, i]));

  /*
   * Mutually exclusive item families. Riot lists each item's groups in
   * `mItemGroups` and caps each group with `mMaxGroupOwnable`: Terminus, Lord
   * Dominik's Regards, Mortal Reminder, Black Cleaver, Last Whisper and
   * Serylda's Grudge all share the LastWhisper group at one, which is the
   * Fatality keyword on their tooltips.
   *
   * None of this was extracted, so the optimizer paired them and recommended
   * builds that cannot be bought. `Default` carries no cap and is unlimited, as
   * are the groups that omit the field.
   */
  const groupLimits = {};
  for (const [key, value] of Object.entries(bin)) {
    if (value?.__type !== 'ItemGroup') continue;
    const limit = value.mMaxGroupOwnable;
    if (limit === undefined) continue;
    groupLimits[key.split('/').pop()] = limit;
    if (value.mItemGroupID) groupLimits[value.mItemGroupID] = limit;
  }

  const out = {};

  for (const [idStr, dd] of Object.entries(ddItems.data)) {
    const id = Number(idStr);
    const raw = bin[`Items/${id}`];
    const cd = cdById.get(id);

    const stats = {};
    if (raw) {
      for (const [field, name] of Object.entries(ITEM_STAT_FIELDS)) {
        if (typeof raw[field] === 'number' && raw[field] !== 0) stats[name] = f32(raw[field]);
      }
    }

    // Passive parameters, keyed by Riot's own designer names. Behaviour specs
    // reference these by name so a value change next patch flows through
    // automatically without touching any hand-written code.
    const dataValues = {};
    for (const d of raw?.mDataValues ?? []) {
      if (d?.mName) dataValues[d.mName] = f32(d.mValue ?? 0);
    }

    /*
     * Formula ASTs for item passives. 137 items ship these, and they use the
     * same node types as champion spells -- so an item's passive damage is
     * derivable exactly, rather than being read off a description that has the
     * number stripped out.
     */
    const calcs = raw?.mItemCalculations ?? {};

    out[id] = {
      id,
      name: dd.name,
      stats,
      dataValues,
      calcs,
      gold: { total: dd.gold?.total ?? 0, base: dd.gold?.base ?? 0, sell: dd.gold?.sell ?? 0 },
      purchasable: dd.gold?.purchasable !== false,
      from: (dd.from ?? []).map(Number),
      into: (dd.into ?? []).map(Number),
      tags: dd.tags ?? [],
      maps: dd.maps ?? {},
      requiredChampion: cd?.requiredChampion || null,
      /*
       * Who may buy it: Runaan's Hurricane ships `["Ranged"]`. Not extracted,
       * the build search offered it to melee champions, and its bolts carrying
       * every on-hit effect to two more enemies made it the top pick for Gwen.
       */
      purchaseIdentities: raw?.mRequiredPurchaseIdentities ?? [],
      description: stripTags(cd?.description ?? dd.description ?? ''),
      // Kept raw so the coverage report can show exactly what a spec must model.
      rawDescription: cd?.description ?? dd.description ?? '',
      hasActive: /(?:^|\n)\s*Active|UNIQUE - Active/i.test(cd?.description ?? ''),
      /** Exclusivity groups this item belongs to, with how many may be owned. */
      itemGroups: (raw?.mItemGroups ?? [])
        .map((g) => g.split('/').pop())
        .filter((g) => groupLimits[g] !== undefined)
        .map((g) => ({ group: g, max: groupLimits[g] })),
    };
  }
  return out;
}
