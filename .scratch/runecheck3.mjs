import { createEngine } from '../src/index.js';
import { optimizeRunes } from '../src/analysis/optimize.js';
import { buildRuneIndex, placementOf } from '../src/analysis/runes.js';
const e = await createEngine();
const t = e.target({ health:2800, armor:90, magicResist:60, immortal:true });
const idx = buildRuneIndex(e.dataset);
const r = optimizeRunes({ engine:e, champion:'yunara', target:t, objective:'burst', items:[3031], duration:3 });
console.log("primary:", r.primaryTree, " secondary:", r.secondaryTree, "\n");
console.log("rune                      all placements (tree:row)");
for (const id of r.runes) {
  const spots = idx.placement.get(id) ?? [];
  const desc = spots.map(s => `${idx.byTree.get(s.style).name}:${s.row}`).join('  ');
  console.log(`  ${e.dataset.runes.perks[id].name.padEnd(24)} ${desc}`);
}
// count by section
const KEY=0, MINOR=[1,2,3], SHARD=[4,5,6];
let primaryMinors=0, secondaryMinors=0, keystones=0, shards=0;
for (const id of r.runes) {
  const p = placementOf(idx.placement, id);
  if (SHARD.includes(p.row)) { shards++; continue; }
  if (p.row === KEY) { keystones++; continue; }
  const treeName = idx.byTree.get(p.style).name;
  if (treeName === r.primaryTree) primaryMinors++; else secondaryMinors++;
}
console.log(`\nkeystones=${keystones}  primary minors=${primaryMinors}  secondary minors=${secondaryMinors}  shards=${shards}`);
console.log("expected:  keystones=1  primary minors=3  secondary minors=2  shards=3");
