/**
 * Amplifier audit.
 *
 * Probes every amplifier in the content layer across the dimensions it could
 * legitimately depend on -- damage type, damage source, target health, time in
 * combat -- and reports which ones it actually responds to.
 *
 * This exists because two separate bugs hid in this layer and neither was
 * visible by reading the specs: scoped amplifiers applied to every damage type
 * because the hook never received one, and source-gated amplifiers silently
 * returned nothing because the hook never received a source. An amplifier that
 * responds to *nothing* is the signature of both.
 *
 *   node tools/audit-amps.js
 */
import { createEngine } from '../src/index.js';
import { isMain } from '../src/data/util.js';

const TYPES = ['physical', 'magic', 'true'];
const SOURCES = ['Auto Attack', 'Q Test Ability'];

export async function auditAmps() {
  const engine = await createEngine();
  const { dataset, registry } = engine;
  const rows = [];

  const probe = (unit, effect, target) => {
    const seen = new Map();
    for (const type of TYPES) {
      for (const source of SOURCES) {
        for (const hpPct of [1.0, 0.25]) {
          for (const time of [0, 10]) {
            // Some amplifiers gate on the *wearer's* health rather than the
            // target's (Immortal Path, Last Stand), so vary that too.
            for (const selfHp of [1.0, 0.25]) {
              target.currentHealth = target.maxHealth * hpPct;
              unit.config = { ...(unit.config ?? {}), selfHealthPct: selfHp };
              let out = [];
              try {
                out = effect.amps({ unit, target, time, type, source }) ?? [];
              } catch { /* spec threw; reported elsewhere */ }
              const total = out.reduce((a, b) => a + b, 0);
              seen.set(`${type}|${source}|${hpPct}|${time}|${selfHp}`, total);
            }
          }
        }
      }
    }
    return seen;
  };

  const varies = (seen, keyIndex) => {
    const groups = new Map();
    for (const [k, v] of seen) {
      const part = k.split('|')[keyIndex];
      if (!groups.has(part)) groups.set(part, new Set());
      groups.get(part).add(v.toFixed(4));
    }
    const perGroup = [...groups.values()].map((s) => [...s].join(','));
    return new Set(perGroup).size > 1;
  };

  for (const spec of registry.items.values()) {
    const item = dataset.items[spec.id];
    if (!item) continue;
    let unit;
    try {
      unit = engine.build({ champion: 'kaisa', level: 18, items: [spec.id] });
    } catch { continue; }
    const effect = unit.effects.find((e) => e.source === `item:${spec.id}`);
    if (!effect?.amps) continue;

    // A target carrying bonus health, so effects scaling on it can fire.
    const target = engine.target({
      health: 3200, armor: 0, magicResist: 0, bonusHealth: 1500,
    });
    const seen = probe(unit, effect, target);
    const values = [...seen.values()];
    const alwaysZero = values.every((v) => v === 0);
    const alwaysSame = new Set(values.map((v) => v.toFixed(4))).size === 1;

    rows.push({
      id: spec.id,
      name: item.name,
      alwaysZero,
      unconditional: alwaysSame && !alwaysZero,
      byType: varies(seen, 0),
      bySource: varies(seen, 1),
      byHealth: varies(seen, 2),
      byTime: varies(seen, 3),
      bySelfHealth: varies(seen, 4),
      description: item.description.replace(/\n/g, ' | '),
    });
  }
  return rows;
}

if (isMain(import.meta.url)) {
  const rows = await auditAmps();
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`\namplifiers in the content layer: ${rows.length}\n`);
  console.log(pad('item', 26) + pad('type', 6) + pad('src', 6) + pad('tgtHP', 7)
    + pad('time', 6) + pad('selfHP', 8) + 'verdict');
  console.log('-'.repeat(80));
  for (const r of rows.sort((a, b) => a.name.localeCompare(b.name))) {
    const verdict = r.alwaysZero
      ? 'NEVER FIRES -- check the gate'
      : r.unconditional
        ? 'unconditional'
        : 'conditional';
    console.log(pad(r.name.slice(0, 24), 26)
      + pad(r.byType ? 'yes' : '-', 6)
      + pad(r.bySource ? 'yes' : '-', 6)
      + pad(r.byHealth ? 'yes' : '-', 7)
      + pad(r.byTime ? 'yes' : '-', 6)
      + pad(r.bySelfHealth ? 'yes' : '-', 8)
      + verdict);
  }
  console.log('\nColumns show whether the amplifier RESPONDS to that dimension.');
  console.log('An amplifier that responds to nothing and is non-zero is applying');
  console.log('itself to every damage instance in the game -- verify that is intended.\n');
}
