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
import { isMain } from '../src/data/is-main.js';

const TYPES = ['physical', 'magic', 'true'];
// An ultimate source is needed or Axiom Arcanist, which amplifies only
// ultimate damage, reads as an amplifier that never fires.
const SOURCES = ['Auto Attack', 'Q Test Ability', 'R Test Ultimate'];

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
              /*
               * Vary the target's bonus health too. Giant Slayer scales on it
               * and on nothing else, so holding it fixed made Lord Dominik's
               * Regards read as an amplifier that responds to nothing -- the
               * audit's own blind spot rather than a fault in the item.
               */
              target.bonus = target.bonus ?? {};
              target.bonus.health = hpPct > 0.5 ? 1500 : 0;
              target.bonusHealth = () => (hpPct > 0.5 ? 1500 : 0);
              unit.config = { ...(unit.config ?? {}), selfHealthPct: selfHp };
              /*
               * Probe both with and without the ceiling flag. Conditional
               * amplifiers take their maximum at the ceiling, and one whose
               * only other path needs live combat state -- Bloodsong needs its
               * own mark on the target -- read as never firing when the probe
               * could not set that state.
               */
              for (const ceiling of [false, true]) {
                let out = [];
                try {
                  out = effect.amps({ unit, target, time, type, source, ceiling }) ?? [];
                } catch { /* spec threw; reported elsewhere */ }
                const total = out.reduce((a, b) => a + b, 0);
                seen.set(`${type}|${source}|${hpPct}|${time}|${selfHp}|${ceiling}`, total);
              }
            }
          }
        }
      }
    }
    return seen;
  };

  /*
   * Dimension responses are measured on the non-ceiling probes only. At the
   * ceiling a conditional amplifier returns its maximum whatever the target is
   * doing, which would mask the very responsiveness being measured -- it made
   * Shadowflame read as indifferent to target health, which is the one thing it
   * is not. The ceiling probes are kept for the separate question of whether an
   * amplifier can fire at all.
   */
  const varies = (seen, keyIndex) => {
    const groups = new Map();
    for (const [k, v] of seen) {
      if (k.endsWith('|true')) continue;
      const part = k.split('|')[keyIndex];
      if (!groups.has(part)) groups.set(part, new Set());
      groups.get(part).add(v.toFixed(4));
    }
    const perGroup = [...groups.values()].map((s) => [...s].join(','));
    return new Set(perGroup).size > 1;
  };

  /*
   * Runes are audited alongside items. Their conditions are assumed met by
   * design, so most read as unconditional -- what matters for them is *scope*:
   * Axiom Arcanist amplifies ultimate damage and nothing else, and an amplifier
   * that responds to no dimension at all would be raising every instance in the
   * game.
   */
  const subjects = [
    ...[...registry.items.values()].map((sp) => ({ sp, kind: 'item' })),
    ...[...registry.runes.values()].map((sp) => ({ sp, kind: 'rune' })),
    /*
     * Champion kits amplify too -- Amumu's Cursed Touch raises magic damage,
     * Yunara's passive raises critical strikes. An unscoped one there is the
     * same fault as an unscoped item, so they are audited alongside.
     */
    ...[...registry.abilities.keys()].map((alias) => ({ sp: { id: alias }, kind: 'kit' })),
  ];

  for (const { sp: spec, kind } of subjects) {
    const item = kind === 'item' ? dataset.items[spec.id]
      : kind === 'rune' ? dataset.runes.perks[spec.id]
        : dataset.champions[spec.id];
    if (!item) continue;
    let unit;
    try {
      unit = engine.build({
        champion: kind === 'kit' ? spec.id : 'kaisa',
        level: 18,
        items: kind === 'item' ? [spec.id] : [],
        runes: kind === 'rune' ? [spec.id] : [],
      });
    } catch { continue; }
    const effect = kind === 'kit'
      ? unit.effects.find((e) => e.amps && String(e.source ?? '').startsWith('champion:'))
      : unit.effects.find((e) => e.source === `${kind}:${spec.id}`);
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
      name: (kind === 'rune' ? '(rune) ' : kind === 'kit' ? '(kit) ' : '') + item.name,
      alwaysZero,
      unconditional: alwaysSame && !alwaysZero,
      byType: varies(seen, 0),
      bySource: varies(seen, 1),
      byHealth: varies(seen, 2),
      byTime: varies(seen, 3),
      bySelfHealth: varies(seen, 4),
      description: String(item.description ?? item.longDesc ?? item.shortDesc ?? '').replace(/[\n]/g, ' | '),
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
