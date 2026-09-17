import { getJSON } from './fetch.js';
import { cdragon } from './sources.js';

const stripTags = (s = '') =>
  s.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/\n{2,}/g, '\n').trim();

/**
 * Pull every number out of a rune's resolved description, including
 * level-scaling ranges ("40 - 160"). Behaviour specs declare the constants they
 * rely on and tools/verify.js asserts those constants still appear here, so a
 * balance change turns into a build failure instead of a silent inaccuracy.
 */
export function numericHints(longDesc = '') {
  const text = stripTags(longDesc);
  const ranges = [...text.matchAll(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/g)]
    .map((m) => ({ from: Number(m[1]), to: Number(m[2]) }));
  const percents = [...text.matchAll(/(\d+(?:\.\d+)?)%/g)].map((m) => Number(m[1]));
  const scalars = [...text.matchAll(/(?<![\d.%-])(\d+(?:\.\d+)?)(?![\d.%])/g)].map((m) => Number(m[1]));
  return { ranges, percents, scalars, text };
}

export async function extractRunes(patch) {
  const [perks, styles] = await Promise.all([
    getJSON(cdragon.perks(patch.cdragon)),
    getJSON(cdragon.perkstyles(patch.cdragon)),
  ]);

  const out = { perks: {}, styles: {}, shards: {} };

  for (const p of perks) {
    out.perks[p.id] = {
      id: p.id,
      name: p.name,
      shortDesc: stripTags(p.shortDesc),
      longDesc: stripTags(p.longDesc),
      rawLongDesc: p.longDesc ?? '',
      tooltip: p.tooltip ?? '',
      hints: numericHints(p.longDesc),
      endOfGameStatDescs: p.endOfGameStatDescs ?? [],
    };
  }

  for (const s of styles.styles ?? []) {
    out.styles[s.id] = {
      id: s.id,
      name: s.name,
      slots: (s.slots ?? []).map((slot) => ({
        type: slot.type,
        perks: (slot.perks ?? []).filter((x) => x > 0),
      })),
      allowedSubStyles: s.allowedSubStyles ?? [],
    };
  }

  // Stat shards are perks too, but live in the STAT_MOD slots.
  for (const s of styles.styles ?? []) {
    for (const slot of s.slots ?? []) {
      if (slot.type !== 'kStatMod') continue;
      for (const id of slot.perks ?? []) {
        if (id > 0 && out.perks[id]) out.shards[id] = out.perks[id];
      }
    }
  }
  return out;
}
