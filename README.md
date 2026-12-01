# lol-dps

A League of Legends damage and DPS simulator driven by Riot's own shipped game
data, rebuilt from the live patch on demand.

The design goal is not "a calculator that produces a number." It is **a
calculator that cannot quietly lie to you.** Every value is either derived from
Riot's data or explicitly marked as hand-entered, and a verification harness
fails loudly when a patch invalidates something.

```bash
npm run data                       # build the dataset from the current patch
npm run ui                         # comparison UI on http://localhost:5173, and on the LAN (--local for localhost only)
node src/cli/index.js sim caitlyn --items "Infinity Edge,Blade of The Ruined King"
```

## The UI

`npm run ui` serves Rift Bench: pick a champion, a fight length, an enemy team
and a level, then forge builds with the optimizer or slot items by hand. Builds
sit side by side on a scoreboard of team DPS, DPS on the carry, burst, simulated
DPS, survivability and gold, each with its delta against a baseline build. A
row opens onto its damage breakdown, a ranking of every keystone's best page,
which items are core, and its stat line. Change an item, a rune or the scenario
and every figure recomputes.

Items, champions and keystones are chosen from icon pickers; a warning mark on an
item means its passive is not simulated and it is scored on stats alone. The
bench is kept in local storage, and SHARE copies a link that reopens it. Art is
loaded from Data Dragon and CommunityDragon; offline, every image falls back to
text and the page works the same.

It runs this engine, not a copy of it. The page imports the same modules the CLI
imports and evaluates them in a worker, so there is no second model to keep in
sync -- which is why nothing under `src/engine`, `src/content` or `src/analysis`
may import `node:` anything.

The server maps `/src/...` to the working tree and `/dataset.json` to the newest
built patch, so the page always runs the code and the data on disk right now:
`npm run data`, reload, and it is on the new patch. That is the reason it is a
local server rather than a hosted page -- a hosted copy pins a dataset, and a
pinned dataset is wrong the moment Riot ships.

`node tools/build-ui.js <dir>` stages the same page as a static bundle, for when
a snapshot needs to go somewhere else.

---

## Why this is built the way it is

Most DPS calculators hardcode champion and item numbers, which means they are
wrong the moment a patch lands and nobody notices. The fix is to derive
everything derivable, and be loud about the rest.

Riot publishes far more than most tools use. The critical discovery is that
Community Dragon mirrors the game client's raw data files, which contain
**`mSpellCalculations` — the actual formula ASTs the game engine evaluates.**
Caitlyn's Q is not a tooltip string to be parsed; it is a tree:

```
InitialDamage = NamedDataValue("BaseDamage")
              + Stat(AttackDamage, total) * NamedDataValue("tADRatio")
```

This project implements an evaluator for that tree. That means ability damage is
computed the same way the game computes it, for every champion, automatically,
on every patch.

### What is derived vs. what is hand-written

| Layer | Source | Coverage |
|---|---|---|
| Champion base stats & growth | game character records | 173/173 champions |
| Ability damage formulas (Q/W/E/R) | `mSpellCalculations` ASTs | 786 damage calculations |
| Ability damage **types** | tooltip markup (`<physicalDamage>`) | automatic |
| Item stats | item bin (`mFlat*Mod`, `PhysicalLethality`) | all items |
| Item passive *parameters* | item `mDataValues` | most items |
| Item passive *magnitudes* | item `mItemCalculations` ASTs | 137 items |
| Global constants (crit, vamp) | Summoner's Rift map data | automatic |
| Rune values | parsed from live descriptions | automatic |
| **Ability proc semantics** | hand-written specs | 164/173 champions |
| **Item passive behaviour** | hand-written specs | 91/162 items |
| **Rune behaviour** | hand-written specs | 82/82 modellable runes |

Item coverage counts behaviour, not registration. A further 71 items carry a
spec that only documents why they are not modelled -- consumables, trinkets,
ally-facing support effects, and a handful whose magnitudes Riot genuinely does
not publish, such as Guardian Angel's revive. Those contribute nothing and are
reported separately rather than counted as modelled, which an earlier version of
this table did.

The 9 champions with no explicit spec are the ones whose damage lives in
machinery the auto-derived path cannot see: weapon systems, form changes and
plant summons. `lol-dps coverage` reports all of this rather than asserting
it.

The hand-written layer never hardcodes a number Riot publishes. A spec declares
the data values it needs *by Riot's own designer name* and receives them from
the dataset:

```js
add({
  id: 3153, name: 'Blade of The Ruined King',
  requires: ['RangedValue', 'MeleeValue'],
  assertText: ['current Health'],
  build(unit, dv) {
    const pct = isRanged(unit) ? dv.RangedValue : dv.MeleeValue;
    return { onHit: ({ target }) => [damage({
      amount: target.currentHealth * pct, type: 'physical', source: "Mist's Edge" })] };
  },
});
```

If Riot retunes Botrk from 6% to 5%, this is correct with no code change. If
Riot *removes* `RangedValue` or rewrites the passive so "current Health" no
longer appears, `lol-dps verify` fails and names the item.

---

## Things that were wrong until measured

These are documented because each one silently breaks a calculator, and each was
caught by building the verification harness rather than by inspection.

**Data Dragon reports `attackdamageperlevel: 0` for 172 of 173 champions.**
Riot's public CDN is simply wrong about AD growth this patch. A calculator using
ddragon for base stats gives every champion flat AD from level 1 to 18. This
project reads the game character record instead, and the harness reports the
disagreement rather than hiding it.

**Rank arrays do not use one indexing convention.** Seven-entry arrays are
1-indexed (slot 0 is padding); six-entry arrays are 0-indexed. Getting this
backwards shifts every ability by one rank — a mistake that looks plausible at
every rank. The rule was validated against 719 ground-truth cooldown and cost
values across all 173 champions (`tools/calibrate-indexing.js`).

**Base crit damage is 200%, taken from the champion record as it stands.**
Champion records say `critDamageMultiplier: 2.0` and that is what a critical
strike deals — measured in the practice tool, a level 3 Yunara critical strike
deals 119 against a base attack damage of 59.4.

This used to reduce the record by the map's `BonusCriticalDamage: 0.25` to reach
the long-familiar 175%, and two tests asserted it and passed. Every critical
strike the model produced was 12.5% light until a measurement said otherwise,
which is the single clearest thing in this repository about what internal
consistency can and cannot establish. Ashe is unaffected either way: her record
value is `1.0`, so her crits deal no bonus damage.

**51 damage calculations return a ratio, not a damage number.** Vayne's Silver
Bolts evaluates to `0.04` with `mDisplayAsPercent`; the game multiplies it by
the target's maximum health. Treating those as raw damage makes Vayne W, Cho'Gath
E, Trundle R, Kayle E and 47 others deal essentially zero. The multiplier basis
is recovered from the words following the placeholder ("`@TotalDamage@` max
Health true damage") rather than hand-listed.

**`attackSpeedRatio` is a separate stat from base attack speed.** Annie is
0.61/0.625, Olaf 0.72/0.694. Bonus attack speed is therefore worth a different
amount to different champions, and ddragon does not publish the ratio at all.

**Riot's stat enum was derived, not assumed.** Formula nodes reference stats
numerically (`mStat: 2`). The mapping was recovered by tallying which
designer-named data values each id multiplies across every ability in the game
(`tools/calibrate-stats.js`). `mStat: 9` is *crit damage* — every single use is
a crit calculation. `mStat: 29` is *lethality* — used by Pyke and nobody else,
and one of his own calculations is named `RLethalityDamage`. Ids that could not
be identified confidently are deliberately left unmapped so the evaluator raises
an explicit gap instead of producing a wrong number.

**Level breakpoints grow from `mInitialBonusPerLevel`.** 242 formula nodes scale
by level with breakpoints; 81 of them carry a per-level increment before the
first breakpoint, and every one of those names it `mInitialBonusPerLevel`. The
evaluator read `mBonusPerLevel`, which no node in the game uses, so all of that
early growth was dropped. Jhin's Whisper read 36% at level 18 where his tooltip
says 44%; Cassiopeia's E, Sona's, Akali's and Zoe's passives and Rengar's
empowered abilities were short by the same shape. All now match their stated
level ranges.

**Bonus attack speed means the percentage.** Formulas that read it -- Akshan's
E, Bel'Veth's E strikes, Katarina's R, Jhin's Whisper -- are written "per 1%
bonus attack speed". The stat accessor returned the attack speed *gained*,
which is the percentage times the champion's ratio: 36% low for Akshan, and zero
for Jhin, whose ratio is zero.

**Windup is written two ways.** Most records give an offset from a 0.3
baseline; 67 give a cast time out of a total attack time instead -- Yunara's
0.25 of 1.538 is 16.3%. Only the first form was read, so Yunara, Gwen, Viego and
55 others played with a 30% windup. The simulator also never used windup at
all: a cast could begin in the same instant as an attack and both counted.

**Some cast times live in data values.** Yunara's Arc of Judgment has no
`spellCastTime`; Riot ships `Cast_Time_Base`, `Cast_Time_Min` and a bonus
attack speed cap instead (0.45 falling to 0.225). Zeri's W read zero, Xayah's Q
and Yone's W were empty and Jinx's W read the generic 0.25 against a real 0.6.
They are in `src/content/cast-times.js`, each checked against the wiki's range.
Damage channels are there too: Miss Fortune, Jhin, Karthus, Katarina and
the rest attacked straight through their own ultimates.

**Abilities that apply on-hit do it at a stated strength.** Katarina's daggers
apply on-hit at 25-35% each, fifteen to a champion; Alpha Strike at 75% and then
18.75% per further mark; Royal Maelstrom at 12% per strike. None of it was
counted, and the ceiling counted no ability's on-hit at all -- so Yone's Q,
which the simulator did credit, realised more than the ceiling bounding it.
Bel'Veth's Maelstrom was also one strike a cast against Riot's `TotalStrikes`
of six plus one per 40% bonus attack speed.

---

## The damage pipeline

Ordering is where calculators drift. The implemented sequence is:

1. raw damage (ability formula, or AD for an auto-attack)
2. critical strike multiplier
3. pre-mitigation amplifiers (multiplicative with each other)
4. resistance, after penetration
5. post-mitigation multipliers
6. post-mitigation flat reduction

Resistance modification has its own strict order, and **reduction is not
penetration**:

```
flat reduction → percent reduction → percent penetration → flat penetration
```

Reduction lowers the target's real resistance and may drive it negative
(negative resistance amplifies damage on its own curve, approaching but never
reaching 2×). Penetration only affects the attacker's calculation, never applies
to an already-negative resistance, and never pushes a positive resistance below
zero.

---

## Metrics

Raw DPS does not answer itemization questions on its own, so the analysis layer
computes several grounded metrics.

**Potential damage** — the ceiling a kit and build can produce when every
ability connects and no auto-attack uptime is lost. Deliberately an upper
bound: compared against realised DPS it yields an **execution ratio**, which
says how much of a build's power depends on landing skill shots.

Area abilities are credited with multiple targets, scaled off the ability's
*validated damage radius*. That validation matters, because Riot's `castRadius`
is not reliably a damage radius: Annie's Disintegrate reports `castRadius: 710`
against a `castRange` of 625. A blast radius cannot exceed the ability's own
cast range, and the tooltip says "the target" singular — that field is encoding
targeting data, and using it blindly would hand a single-target nuke credit for
hitting a teamfight. Geometry is therefore only trusted when it passes a
plausibility check, the tooltip gets a veto, and every classification records a
`reason` you can read with `lol-dps ability`.

Target count follows a saturating curve on the equivalent-area radius, anchored
so a 250-unit radius maps to 2.5 targets and larger areas approach a cap with
diminishing returns. All three parameters are configurable
(`--aoe-anchor`, `--aoe-targets`, `--max-targets`).

**Attack uptime** — the share of a fight a champion actually spends
auto-attacking. Without it the simulator gave everyone continuous attacks,
which handed attack-gated effects to champions who cannot use them: Press the
Attack won on Annie, whose damage is 95% abilities.

It shapes the *realised* number only. `potential damage` keeps full attacks,
because that metric is defined as the ceiling with no lost uptime.

The default is derived from two signals already in the model — whether the
champion's own spec marks the kit as attacking continuously (an on-hit or
every-Nth-attack ability), and what share of the kit's damage is abilities.
An ability that empowers an auto-attack counts on the *attack* side, so Nasus
reads as an attacker while Lux does not, despite both empowering attacks.

This cannot be fully derived and the tool does not pretend otherwise. Cast
times take a mage from 100% to roughly 80%; the rest is positioning and safety,
which appears in no Riot data. So the value is a heuristic, printed on every
result with its reasoning, and overridable with `--attack-uptime`.

| champion | uptime | why |
|---|---|---|
| Caitlyn, Vayne, Kog'Maw | 0.95 | kit attacks continuously |
| Nasus | 0.79 | Siphoning Strike *is* an attack |
| Malphite | 0.42 | 58% of damage is abilities |
| Annie, Veigar, Lux | 0.29–0.35 | ability-dominant kits |

Abilities also occupy the champion for their published cast time, which Riot
ships for 448 of 692 abilities, so casting genuinely costs attacks.

**Survivability** — effective health against each damage type
(`eHP = HP × (1 + resist/100)`), a mixed figure weighted by the *enemy's actual
damage split*, plus sustain from lifesteal, omnivamp, spell vamp, health regen
and the champion's own healing and shielding abilities (read from the
`<healing>` / `<shield>` tooltip markup).

**Damage profile** — how much of your output is physical, magic and true. This
is what tells you whether the enemy can itemize against you.

**Threat** — what the enemy team deals and holds, derived from *their* ability
damage types. Ahri reads as 76% magic, Lee Sin 82% physical, and Darius as 33%
true damage because his ultimate is true damage — none of which is assumed from
a champion's class label.

**Efficiency** — DPS, potential damage and eHP per 1000 gold.

## Recommendations

`recommend` runs a rune pass and then a beam search over *sequential item
purchases*, which is deliberate: a build is bought one item at a time, so the
search order **is** the build path. The reported path is reconstructed from the
winning build's own lineage, not from the best node at each step, so it always
leads to the build being recommended.

```bash
lol-dps recommend caitlyn --vs darius,ahri,leesin,jhin,thresh --objective balanced
```

The candidate pool is filtered by the champion's own auto-derived damage
profile rather than a hand-maintained class list, so a kit that deals no
physical damage is never offered crit items.

Objectives: `damage`, `dps`, `burst`, `survivability`, `balanced`, `efficiency`.
`balanced` uses the geometric mean of the damage and survivability ratios, so a
build has to improve both to win — an arithmetic mean would let a pure-damage
build with no defence take the top spot.

### Rune pages

Runes are built against Riot's actual tree structure rather than picked from a
flat pool. A legal page is one primary tree (its keystone plus one rune from
each of rows 1-3), one different secondary tree (exactly two runes from two
different rows, never a keystone), and three stat shards.

Every slot is filled even when it does not raise damage, because in game those
slots are free. Stat shards are chosen per row and may repeat -- Adaptive Force
sits in rows 4 and 5, and taking both is a normal page.

All twenty primary/secondary tree pairings are evaluated exhaustively. Runes
that exist in the data but sit in no current tree (Predator) are not
selectable. `validateRunePage` asserts legality, and the test suite fails if a
recommendation cannot be equipped.

### Item pool

Six-digit item ids are alternate-mode variants and are filtered automatically.
Four-digit mode items cannot be detected: Riot's map flags, `inStore`,
`displayInItemSets`, shop-tree tags and categories are identical between
Hexoptics C44 and Infinity Edge. So the remainder is a hand-maintained list in
`data/excluded-items.json`, and `lol-dps pool <champion>` prints everything the
optimizer may currently pick so it can be reviewed.

**Recommendations are only as good as the modelled content**, and the tool says
so per item. Any pick whose unique passive is not simulated is marked `*`,
because an unmodelled passive contributes nothing and the search therefore
undervalues passive-heavy items and favours stat-heavy ones. That marker is the
difference between a recommendation you can trust and one that merely looks
authoritative.

## Commands

```
data [patch]                 build/refresh the dataset (default: latest)
sim <champion> [flags]       simulate and break down damage
compare <champion> --builds  compare builds by DPS and gold efficiency
ability <champion> [slot]    per-rank damage, with AoE classification
item <name|id>               item stats and passive data values
metrics <champion>           potential damage, survivability, efficiency
threat <enemies>             enemy damage split and defenses
optimize <champion>          search a build path for one objective
recommend <champion>         runes + build path against a matchup or team
coverage [--list]            what is modelled vs auto-derived
verify                       validate the dataset and every spec
```

`--vs` accepts one champion for a lane matchup or several for a whole enemy
team; with several, the target carries the team's average defenses and the
measured damage split drives the mixed-eHP figure and the defensive reading.

Useful flags: `--level`, `--max wqe` (skill max order ranks are derived from;
default an even spread), `--ranks q/w/e/r`, `--items`, `--runes`, `--duration`,
`--rotation`, `--vs <champion>`, `--hp/--armor/--mr`, `--kill`, `--json`,
`--patch`.

```bash
node src/cli/index.js compare vayne \
  --builds "Blade of The Ruined King,Berserker's Greaves | Infinity Edge,Berserker's Greaves" \
  --hp 3000 --armor 80
```

By default the target is a **kill chain**: its health really drains, a killing
blow is credited only up to the health that was left, and a fresh health bar of
the same enemy steps in, with none of the last one's shred. Every effect that
reads the target's health therefore sees the health it would really see:
Shadowflame and Coup de Grace for the stretch of each kill below their
thresholds, Kraken Slayer's missing-health ramp, Blade of the Ruined King
falling with current health, The Collector's execute, Dark Harvest's reset on a
takedown. A fixed window still measures a whole fight, and the time to the
first kill is reported beside it.

The ceiling calculation is not time-stepped, so it gets the same trajectory by
replay: the window is evaluated, its hits are walked in order through the kill
chain, and the window is evaluated again at the health each hit really lands
on. That second pass only runs when something in the build reads the target's
health.

This replaced a practice-tool dummy held at full health. It froze every
health-dependent effect at 100%: Shadowflame never fired in the simulation and
fired on everything at the ceiling, Kraken never ramped, and Blade of the
Ruined King always hit for its maximum. `--dummy` still gives that dummy;
`--kill` stops at the first kill. Crit is evaluated as an expectation rather
than rolled; `--random` samples instead.

---

## Honesty mechanisms

- **`verify`** evaluates every calculation in the game (1716 of them), checks
  every hand-written spec against the live patch, and exits non-zero on failure.
  Currently 1713/1716 evaluate; **all 786 damage calculations evaluate.** The
  three exceptions are non-damage utility calculations and are named in the
  output.
- **`coverage`** separates auto-derived coverage from hand-written coverage and
  will enumerate exactly what is unmodelled with `--list`.
- **Abilities without a hand spec still simulate**, using the auto-derived
  formula and damage type, and are marked `derived` (single instance, no crit,
  no on-hit) rather than presented as verified.
- **Hand-entered values are listed individually.** There is currently one
  (Kraken Slayer's proc base damage, which Riot does not publish anywhere); it
  defaults to zero rather than to a guess.
- **`assertText`** pins each spec to phrases in the live description, so a
  reworked item or rune fails the build instead of going stale. This is not
  theoretical: it caught seven specs written against calculation names that did
  not exist, and two rune patterns broken by a stray double space in Riot's own
  text, before any of them could produce a wrong number.
- **`audit`** lists every damage type that was inferred rather than stated, plus
  every hand-entered value and every ability deliberately modelled as dealing no
  damage. 91 damage types come from Riot's text; 17 are inferred and named.

---

## Known limits

- **Item passive magnitudes are derived, not hand-entered.** Community Dragon
  strips rendered numbers from passive text ("bonus magic damage", with no
  value), which made Wit's End, Stormrazor, Sheen, Bami's Cinder, Terminus,
  Manamune and others look unmodellable. They are not: 137 items ship
  `mItemCalculations`, formula ASTs in the same shape as champion spells, and
  they evaluate through the same evaluator. Kraken Slayer's proc was the one
  hand-entered constant in the project and is now read from `DamageAmount`,
  including the ranged multiplier the node carries. `lol-dps audit` reports
  zero hand-entered values.
- **21 runes ship with literal zero values** ("+0% Attack Speed"), an unreleased
  set. They are listed in `UNMODELABLE_RUNES` and excluded from the coverage
  denominator rather than counted as gaps.
- **17 damage types on champion passives are inferred**, not stated by Riot.
  Passives carry no damage-type markup, so where the prose does not name the
  type it was supplied from game knowledge. `lol-dps audit` prints all 17.
- **Energized charge rates are not published**, so energized items use a
  configurable attack interval that defaults to 6.
- **Press the Attack's cooldown is not published.** The rune's text gives the
  three-attack trigger and no cooldown, so the six seconds come from the League
  wiki and sit in `ENGINE_ASSUMPTIONS`. Without it the rune fired on every third
  attack for the whole fight.
- **Mana regeneration comes from Data Dragon.** The game record keeps it under
  hashed field names, so it is the one base stat read from ddragon by design.
- **Lethality converts to flat armour penetration 1:1** — an engine-side
  assumption, since no conversion constant ships in the map, item or champion
  data. It is declared in `ENGINE_ASSUMPTIONS` rather than buried.
- The simulator's DPS figures are single-target. Multi-target item effects
  (Runaan's bolts, hydra cleave) are represented explicitly and contribute zero
  to single-target DPS rather than silently inflating it; ability AoE is
  credited separately in `potential damage`.
- **The optimizer inherits the content coverage.** An item whose passive is not
  modelled is compared on its stat line alone, which systematically undervalues
  passive-heavy items; any such pick is flagged `*` in the output. Treat
  recommendations as a grounded starting point to reason from, not an oracle.
- **Five numbers have been checked against the game; everything else has not.**
  `test/ground-truth.test.js` holds practice-tool measurements confirming base
  attack damage, the mitigation curve, the formula evaluator, an ability power
  ratio and flat penetration. Those five anchor the bottom of the stack and all
  five matched the model exactly.
  Nothing above them is measured. Critical strikes, on-hit item calculations,
  amplifiers, area target counts, attack uptime and every stacking effect are
  still verified only against themselves, and a model can agree with itself and
  be uniformly wrong.
- **Conditions are met by default; mechanics and health are not.** `potential
  damage` is the ceiling, so a situational condition — a takedown, a target
  worth buying Giant Slayer against — is assumed satisfied. A runic condition
  is assumed satisfied everywhere, not only at the ceiling. The target's health
  is not a condition: thresholds (Shadowflame, Coup de Grace, Cut Down, Dark
  Harvest) are read off the kill chain, and config can still pin one either
  way. What never bends is mechanical:
  cooldowns, charges, mana, stack accrual and per-attack indexes all still gate,
  so nothing fires more often than the game allows. Stacking passives reach only
  the count the fight length permits, and a burn refreshes rather than stacking.
- **Positional conditions stay off.** Standing in the river is a location rather
  than a plan, so Waterwalking is not assumed; `runeEnvironment` marks that
  distinction and config can turn it on.
- **Stats are fixed while a window runs.** A buff that grants a stat for part
  of a fight -- Noxian Might, Blade of the Exile's attack damage, Gwen's Skip 'n
  Slash attack speed, Hallowed Mist's resistances -- is applied at the share of
  the window it covers rather than switched on and off. Windowed attack speed
  (Hail of Blades, Flurry, Yunara's Q, Opening Barrage) and timed on-hit buffs
  are exact; they are walked attack by attack.
- **Passives that are summons or resource systems are not modelled:** Zyra's
  plants, Yorick's Mist Walkers, Rumble's heat, Kayn's Shadow Assassin opener,
  Janna's move speed conversion and the stacking scalers (Aurelion Sol, Smolder).
  `lol-dps coverage --list` names what else no spec reads.

---

## Layout

```
src/data/      fetching, caching, formula AST evaluator, extraction
src/engine/    stats, damage pipeline, target, unit, simulator
src/analysis/  metrics, threat analysis, build and rune optimisation
src/content/   hand-written behaviour specs
               items/      core, extended, auras, support, components
               runes/      core, extended
               abilities/  core, passives, multicalc
src/cli/       command line interface
tools/         calibration probes and the verification harness
test/          tests covering the pipeline, data, analysis invariants and accuracy regressions
```

The calibration tools in `tools/` are kept deliberately: they are the evidence
for how the stat enum, rank indexing and node types were determined, and they
can be re-run when a patch changes something.

```bash
npm test        # the full suite, about seven minutes
npm run verify  # full dataset + spec validation
```

## License and legal

The code in this repository is MIT licensed; see [LICENSE](LICENSE).

No Riot game data or art is stored in this repository. `npm run data` downloads
it from Riot's Data Dragon and CommunityDragon at build time, and the UI loads
art from those services; that data and art remain the property of Riot Games.

lol-dps (Rift Bench) isn't endorsed by Riot Games and doesn't reflect the views
or opinions of Riot Games or anyone officially involved in producing or managing
Riot Games properties. Riot Games, and all associated properties are trademarks
or registered trademarks of Riot Games, Inc.
