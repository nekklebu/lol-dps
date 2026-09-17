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
      description: stripTags(cd?.description ?? dd.description ?? ''),
      // Kept raw so the coverage report can show exactly what a spec must model.
      rawDescription: cd?.description ?? dd.description ?? '',
      hasActive: /(?:^|\n)\s*Active|UNIQUE - Active/i.test(cd?.description ?? ''),
    };
  }
  return out;
}
