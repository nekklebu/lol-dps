/**
 * The audit view: everything in the model that rests on inference rather than
 * on Riot's shipped data.
 *
 * Champion passives ship as prose with no damage-type markup, so a spec has to
 * supply the type. Where Riot's own text names it outright that is recorded as
 * `typeSource: 'stated'`; where it came from game knowledge it is `'inferred'`
 * and listed here, so it can be checked rather than trusted silently.
 */

const pad = (s, n) => String(s).padEnd(n);

export function collectAudit(dataset, registry) {
  const inferred = [];
  const stated = [];
  const excluded = [];

  for (const [alias, spec] of registry.abilities) {
    const champ = dataset.champions[alias];
    if (!champ) continue;
    for (const [slot, ability] of Object.entries(spec.abilities)) {
      if (!(ability.hits ?? []).length && ability.notes) {
        excluded.push({ champion: champ.name, slot, note: ability.notes });
      }
      for (const hit of ability.hits ?? []) {
        const row = {
          champion: champ.name, alias, slot, calc: hit.calc, type: hit.type,
        };
        if (hit.typeSource === 'inferred') inferred.push(row);
        else stated.push(row);
      }
    }
  }

  const manual = [];
  for (const spec of registry.items.values()) {
    for (const [key, info] of Object.entries(spec.manual ?? {})) {
      manual.push({ item: spec.name, key, reason: info.reason });
    }
  }

  inferred.sort((a, b) => a.champion.localeCompare(b.champion));
  return { inferred, stated, excluded, manual };
}

export function printAudit(dataset, registry, flags = {}) {
  const { inferred, stated, excluded, manual } = collectAudit(dataset, registry);

  console.log();
  console.log(`=== audit -- patch ${dataset.patch} ===`);
  console.log();
  console.log(`Damage types taken from Riot's own text : ${stated.length}`);
  console.log(`Damage types inferred from game knowledge: ${inferred.length}`);
  console.log();

  if (inferred.length) {
    console.log(pad('champion', 16) + pad('slot', 6) + pad('calculation', 30) + 'type');
    console.log('-'.repeat(62));
    for (const r of inferred) {
      console.log(pad(r.champion, 16) + pad(r.slot.toUpperCase(), 6)
        + pad(r.calc, 30) + r.type);
    }
    console.log();
    console.log('These are the entries worth a second opinion. Each is editable in');
    console.log('  src/content/abilities/passives.js');
    console.log();
  }

  if (manual.length) {
    console.log(`Hand-entered values absent from Riot data: ${manual.length}`);
    for (const m of manual) console.log(`  ${m.item}.${m.key} -- ${m.reason}`);
    console.log();
  }

  if (excluded.length) {
    if (flags.excluded) {
      console.log(`Deliberately modelled as dealing no damage (${excluded.length}):`);
      for (const x of excluded) {
        console.log(`  ${pad(x.champion + ' ' + x.slot.toUpperCase(), 20)} ${x.note}`);
      }
    } else {
      console.log(`${excluded.length} abilities are deliberately modelled as dealing no damage.`);
      console.log('Pass --excluded to see each one and the reason.');
    }
    console.log();
  }
}
