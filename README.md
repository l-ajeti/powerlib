# powerlib

powerlib calculates voltages, loadings, losses and short-circuit currents in electricity grids. It is made for people who work with AI: an AI app can use it directly, and an AI that writes code gets a small TypeScript library with clear names and helpful errors.

- **Real equipment.** Cables have a type and a length, transformers a nameplate, and loads are in MW. 51 standard lines and 16 standard transformers are built in.
- **It opens grid files** from [pandapower](https://www.pandapower.org) and [MATPOWER](https://matpower.org), and says what it converted or left out.
- **It calculates a whole year.** You learn how many hours something is overloaded, when the worst moment is, and how much energy gets lost. The values come from your own files, or from a real year that is built in, with homes, heat pumps, electric cars, solar and wind.
- **It knows that a street has three phases.** Sockets, small solar roofs and slow car chargers only use one of them. If nobody knows which one, powerlib draws the phases by chance, and says what to expect.
- **It knows what home batteries do.** You only say how large they are. powerlib works out when each one charges from its own roof, and whether that helps the grid.
- **It knows limits on feed-in.** In many places, new solar roofs may only feed in a part of what they could, such as 60% of their size. powerlib works out how much that helps the grid, and how much solar energy gets lost.
- **It notices mistakes,** such as kW in place of MW, or a transformer connected the wrong way round. It names the equipment and the probable cause.
- **It is checked.** Results match pandapower in more than 250 grids with up to 9,241 buses, and MATPOWER's equations in 76 grids with up to 13,659. Single phases and calculations over time match both pandapower and power-grid-model, short circuits the published examples for their standard, and batteries and limits on feed-in a second calculation that was written separately.
- **AI models get it right.** Three of them gave [90 of 90](mcp/evals/results/final.md) right answers to questions about grids, [24 of 24](mcp/evals/results/files-2.md) about grid files, [24 of 24](mcp/evals/results/short-circuits.md) about short circuits, [23 of 24](mcp/evals/results/version-0.4.md) about faults to earth and tap changers, [22 of 24](mcp/evals/results/over-time.md) about a day or a year, [24 of 24](mcp/evals/results/single-phase.md) about single phases, [23 of 24](mcp/evals/results/batteries.md) about batteries, and [17 of 17](mcp/evals/results/feed-in.md) in the latest round, mostly about limits on feed-in.
- **It is small and fast.** It has no dependencies, runs in Node and in the browser, and takes milliseconds, or about a second for a whole year.

## Ask an AI about a grid

Tell your AI:

> Set up powerlib for me by following https://github.com/l-ajeti/powerlib/blob/main/mcp/README.md

This works in Claude Code, the Claude desktop app, ChatGPT, Codex, Cursor, VS Code and others. [That page](mcp/README.md) also has the steps for doing it yourself. Then ask, for example:

> A 400 kVA transformer supplies a village from the 20 kV grid. The homes draw 300 kW. How much more fits before the transformer is full, and what happens to the voltage?

Or about a grid that you have in a file:

> Take the grid in ~/Documents/oberrhein.json. Which lines are overloaded if one of the two transformers fails?

Or about a whole year:

> The grid of our village is in ~/Documents/village.json. How many hours a year is the transformer overloaded if every second home gets a heat pump, and how high does the voltage rise on sunny days? Every roof will have 10 kW of solar.

Or about what only uses one of the three phases:

> The grid of our village is in ~/Documents/village.json. Every second home gets a 3.7 kW charger on a single phase, and every roof has 4.6 kW of solar. Does the voltage at the end of the street stay within 10%, and how loaded is the transformer on its busiest phase?

Or about batteries:

> The grid of our village is in ~/Documents/village.json. Every roof has 4.6 kW of solar, and every second home gets a 10 kWh battery. How much does that lower the highest voltage and the load on the transformer over a year, and how much less power flows back?

Or about a limit on what the roofs feed in:

> The grid of our village is in ~/Documents/village.json. Every home gets 10 kW of solar. What changes over a year if each roof may feed in at most 60% of its size, or 50%? And what if every second home also has a 10 kWh battery?

Or about short circuits:

> The grid in ~/Documents/oberrhein.json gets its power from a 110 kV grid with a short-circuit power of 5,000 MVA. How high is the short-circuit current at each bus, and can 20 kV switchgear for 16 kA and a peak of 40 kA take it?

## Use it in code

```bash
npm install powerlib
```

It needs Node 22 or a current browser. Save this as `grid.mjs`, and run it with `node grid.mjs`:

```ts
import { Network, runPowerFlow } from "powerlib";

const net = new Network();
net.addBus({ name: "Substation", vnKv: 20 });
net.addBus({ name: "Station", vnKv: 20 });
net.addBus({ name: "Village", vnKv: 0.4 });

net.addExternalGrid({ bus: "Substation", vmPu: 1.02 });
net.addLine({
  name: "Cable", fromBus: "Substation", toBus: "Station", lengthKm: 5,
  stdType: "NA2XS2Y 1x150 RM/25 12/20 kV",
});
net.addTransformer({
  name: "Transformer", hvBus: "Station", lvBus: "Village", snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4,
  vkPercent: 6, vkrPercent: 1.425, pfeKw: 1.35, i0Percent: 0.3375,
});
net.addLoad({ name: "Homes", bus: "Village", pMw: 0.3, qMvar: 0.1 });

const result = runPowerFlow(net);
for (const warning of result.warnings) console.log("Check this first:", warning);
if (result.converged) {
  console.log("Voltage:", result.bus("Village").vmPu.toFixed(3), "pu");
  console.log("Transformer:", result.transformer("Transformer").loadingPercent.toFixed(1), "%");
  console.log("Losses:", (result.totals.lossesMw * 1000).toFixed(1), "kW");
} else {
  console.log(result.reason);
}
```

```text
Voltage: 0.993 pu
Transformer: 79.9 %
Losses: 5.2 kW
```

Change something and solve again:

```ts
for (const pMw of [0.35, 0.4, 0.45]) {
  net.loads.update("Homes", { pMw });
  const next = runPowerFlow(net);
  if (next.converged) console.log(pMw, "MW:", next.transformer("Transformer").loadingPercent.toFixed(1), "%");
}
```

```text
0.35 MW: 92.2 %
0.4 MW: 104.6 %
0.45 MW: 117.2 %
```

In a web page without a build step, import it from a CDN, inside `<script type="module">`:

```js
import { Network, runPowerFlow } from "https://cdn.jsdelivr.net/npm/powerlib@0.8/dist/index.js";
```

## Read a grid file

`readGridFile` takes the text of a file that pandapower has saved with `to_json`, of a MATPOWER case file (`.m`), or of a grid in powerlib's own JSON. This example reads [oberrhein.json](mcp/evals/files/oberrhein.json), a 20 kV grid from pandapower:

```ts
import { readFileSync } from "node:fs";
import { Network, readGridFile, runOutages, runPowerFlow } from "powerlib";

const { grid, notes } = readGridFile(readFileSync("oberrhein.json", "utf8"));
for (const note of notes) console.log(note);

const net = Network.fromJSON(grid);
const result = runPowerFlow(net);
if (result.converged) console.log(net.buses.size, "buses,", result.totals.loadMw.toFixed(1), "MW of load");
```

```text
179 buses, 37.1 MW of load
```

`notes` says what was converted or left out. If the file has equipment that powerlib cannot calculate, you get an error that names it, because the results would be wrong without it. [Grids from files](docs/modelling.md#grids-from-files) lists what happens with each kind of equipment.

`runOutages` takes out every line, transformer or generator in turn, starting with what carries the most power:

```ts
for (const { name, result } of runOutages(net, ["lines", "transformers"])) {
  if (!result.converged || result.totals.unsuppliedLoadMw < 15) continue;
  console.log("Without", name, "there is no supply for", result.totals.unsuppliedLoadMw.toFixed(1), "MW");
}
```

```text
Without HV/MV Transformer 1 there is no supply for 20.3 MW
Without HV/MV Transformer 0 there is no supply for 16.8 MW
```

## Describe a grid

The unit is part of each field's name: `vnKv` is in kV, `pMw` in MW, `rOhmPerKm` in ohm per km, and `maxIKa` in kA, so 319 A is 0.319. Voltages in `vmPu` are a share of the nominal one, so 1.02 is 2% above it.

| Add it with | Required | Optional, with its default |
|---|---|---|
| `addBus` | `vnKv` | |
| `addExternalGrid`: the wider grid. Every grid needs one, or a generator with `slack` | `bus` | `vmPu` 1, `vaDegree` 0 |
| `addLine`: an overhead line or cable | `fromBus`, `toBus`, `lengthKm`, and either `stdType` or `rOhmPerKm`, `xOhmPerKm`, `cNfPerKm` | `maxIKa`, `gUsPerKm` 0, `df` 1, `parallel` 1 |
| `addTransformer` | `hvBus`, `lvBus`, and either `stdType` or `snMva`, `vnHvKv`, `vnLvKv`, `vkPercent`, `vkrPercent` | `pfeKw` 0, `i0Percent` 0, `shiftDegree` 0, `tapSide`, `tapNeutral` 0, `tapPos` as `tapNeutral`, `tapMin`, `tapMax`, `tapStepPercent` 0, `tapStepDegree` 0, `tapChangerType` "Ratio", `controlSide`, `vmLowerPu`, `vmUpperPu`, `df` 1, `parallel` 1 |
| `addThreeWindingTransformer` | `hvBus`, `mvBus`, `lvBus`, and either `stdType` or `snHvMva`, `snMvMva`, `snLvMva`, `vnHvKv`, `vnMvKv`, `vnLvKv`, `vkHvPercent`, `vkMvPercent`, `vkLvPercent`, `vkrHvPercent`, `vkrMvPercent`, `vkrLvPercent` | `pfeKw` 0, `i0Percent` 0, `shiftMvDegree` 0, `shiftLvDegree` 0, `tapSide`, `tapNeutral` 0, `tapPos` as `tapNeutral`, `tapMin`, `tapMax`, `tapStepPercent` 0, `tapStepDegree` 0, `tapChangerType` "Ratio", `controlSide`, `vmLowerPu`, `vmUpperPu`, `tapAtStarPoint` false |
| `addLoad` | `bus`, and `pMw` or `mwhPerYear` | `qMvar` 0, `scaling` 1, `profile`, `phase`, `constZPPercent` 0, `constIPPercent` 0, `constZQPercent` 0, `constIQPercent` 0 |
| `addMotor`: a load that also feeds short circuits | `bus`, `pnMechMw`, `cosPhi` | `efficiencyPercent` 100, `loadingPercent` 100, `scaling` 1 |
| `addStaticGenerator`: solar, wind, or any other fixed power | `bus`, and `pMw` or `mwhPerYear` | `qMvar` 0, `maxFeedInPercent`, `qCurve`, `scaling` 1, `profile`, `phase` |
| `addBattery`: one in a home, or any other | `bus`, `capacityMwh` | `snMva` half of `capacityMwh`, `efficiencyPercent` 90, `charging` "own solar", `profile`, `phase` of the solar at its bus, `pMw` 0, `qMvar` 0 |
| `addGenerator`: holds the voltage at its bus | `bus`, `pMw` | `vmPu` 1, `minQMvar`, `maxQMvar`, `scaling` 1, `profile`, `slack` false |
| `addShunt`: a capacitor (negative `qMvar`) or reactor | `bus`, `qMvar` | `pMw` 0, `vnKv` of the bus, `step` 1 |
| `addEarthingTransformer`: only connects its bus to earth, often through a coil. It matters for faults to earth | `bus`, `x0Ohm` | `r0Ohm` 0, `rnOhm` 0, `xnOhm` 0 |
| `addSwitch`: at a line or transformer, or between two buses | `bus`, and one of `line`, `transformer`, `threeWindingTransformer`, `toBus` | `closed` true |

- Everything can have a `name`, and other equipment refers to it by that name or by the id that `add…` returns.
- `inService: false` takes a piece of equipment out, and `true` puts it back.
- With `controlSide: "lv"`, the taps of a transformer [move by themselves](docs/modelling.md#taps-that-move-by-themselves) to keep the voltage on that side between `vmLowerPu` and `vmUpperPu`.
- A load draws the same power at any voltage. `constZPPercent: 100` makes it a heater, which draws less when the voltage falls. [How loads depend on the voltage](docs/modelling.md#loads-that-depend-on-the-voltage) says what the other shares do.
- With `phase: "L1"`, a load or static generator is [on a single phase](#equipment-on-a-single-phase). Otherwise, its power is spread evenly over all three.
- Over a day or a year, a battery [charges and feeds in by itself](#batteries). At a single moment, it only does what `pMw` says, which is negative while it feeds in.
- With `maxFeedInPercent: 60`, at most 60% of `pMw` reaches the grid from its bus. What the loads and batteries there draw comes first, and only the rest [is held back](#limits-on-feed-in).
- With `qCurve: "Q(V)"`, a solar inverter [reacts to the voltage](docs/modelling.md#inverters-that-set-their-reactive-power): it draws reactive power when the voltage is high, which lowers it.
- `lineTypes`, `transformerTypes` and `threeWindingTransformerTypes` list the standard types with their data.
- Your editor shows what each field means. [How equipment is modelled](docs/modelling.md) has the equations.

A grid can also be plain JSON, with the same fields in the lists `buses`, `externalGrids`, `lines`, `transformers`, `threeWindingTransformers`, `loads`, `motors`, `staticGenerators`, `generators`, `shunts`, `switches`, `earthingTransformers` and `batteries`. `JSON.stringify(net)` writes one, and `gridSchema` describes it for an AI model.

```ts
import { Network, runPowerFlow, summarize } from "powerlib";

const net = Network.fromJSON({
  buses: [{ name: "Substation", vnKv: 20 }, { name: "Village", vnKv: 20 }],
  externalGrids: [{ bus: "Substation" }],
  lines: [{
    name: "Cable", fromBus: "Substation", toBus: "Village", lengthKm: 10,
    stdType: "NA2XS2Y 1x150 RM/25 12/20 kV",
  }],
  loads: [{ name: "Homes", bus: "Village", pMw: 6, qMvar: 2 }],
});
console.log(summarize(net, runPowerFlow(net)));
```

```text
Solved, no warnings.

Voltage: from 0.962 pu (19.25 kV) at Village to 1.000 pu (20 kV) at Substation. All are within 0.9 to 1.1 pu.
Loading: all below 100%, highest Line "Cable" 59.5%.
Losses: 0.219 MW, 3.53% of the power fed in. Loads draw 6 MW.
External grid 0 (at Substation) supplies 6.22 MW and 1.82 Mvar.

bus, voltage pu, angle degrees, net load MW, net load Mvar
Substation, 1.0000, 0.00, -6.219, -1.821
Village, 0.9623, -0.47, 6, 2

line, loading %, current kA, MW and Mvar into the from end, losses MW
Cable, 59.5, 0.1897, 6.219, 1.821, 0.2194
```

`summarize` puts a result into words for an AI model or a log.

## A day or a year

`runTimeSeries` calculates a grid over time, such as every quarter hour of a year. For a village, that takes about a second. Loads and generators follow the values that their `profile` names. Here, [village.json](mcp/evals/files/village.json) gets a heat pump in every second home and 10 kW of solar on every roof, and all of it follows a year that comes with powerlib:

```ts
import { readFileSync } from "node:fs";
import { changeGrid, Network, readGridFile, runTimeSeries } from "powerlib";
import { germany2019 } from "powerlib/profiles";

const village = readGridFile(readFileSync("village.json", "utf8")).grid;
const { grid } = changeGrid(village, {
  loads: [
    { name: "*", profile: "home", mwhPerYear: 3 },
    { name: "Heat pump *", every: 2, profile: "heat pump", mwhPerYear: 4.5 },
  ],
  staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.01, profile: "solar" }],
});
const year = runTimeSeries(Network.fromJSON(grid), { profiles: germany2019 });

console.log("Overloaded:", year.hoursOverloaded, "hours");
console.log("Highest loading:", year.highestLoading?.value.toFixed(1), "%, on", year.highestLoading?.time);
console.log("Highest voltage:", year.highestVoltage?.value.toFixed(3), "pu, on", year.highestVoltage?.time);
console.log("Losses:", year.energy.lossesMwh.toFixed(1), "MWh");
```

```text
Overloaded: 23 hours
Highest loading: 119.4 %, on 2019-05-29 13:30
Highest voltage: 1.058 pu, on 2019-05-29 13:30
Losses: 16.3 MWh
```

At 400 V, 1.058 pu are 423 V. `summarizeTimeSeries(year)` says the same in words, with the hours of each month and everything that was assumed. Without solar, the transformer never gets above 31%, so it is not the heat pumps that overload it.

The values can come from here:

| Source | How |
|---|---|
| A CSV file, from a meter or a spreadsheet | `readProfiles(text)`. The first column has the times, and the title of each other one is the name of its values, maybe with a unit: `"Shop (kWh)"` |
| A pandapower file that has some inside | `readGridFile(text)` returns them as `profiles` |
| Your own numbers | `{ values: { shop: [0.1, 0.1, 0.3] }, stepMinutes: 480 }`. Those of a single day count for every day |
| The built-in year | `germany2019` from `powerlib/profiles`: "home", "heat pump", "electric car", "solar", and wind, solar and load of all of Germany. [What these averages hide](docs/modelling.md#the-built-in-year) matters most for single homes. With "single car", each charger gets a car of its own |

- **Values without a unit** multiply `pMw`. With `mwhPerYear` instead, they are scaled so that a year adds up to that energy.
- **Values in kW, MW, kWh or MWh** take the place of `pMw`.
- **What follows no values** stays the same all the time, and the result says so.
- **With several sources,** such as `profiles: [own, germany2019]`, the first one that has the name counts.

[Over time](docs/modelling.md#over-time) has the details, such as what happens with gaps, and when the clock changes. Besides those [below](#options), `runTimeSeries` takes these options:

| Over time | Default | |
|---|---|---|
| `from`, `to` | all steps | Calculates only a part, such as from `"2025-07-01"` to `"2025-07-31"` |
| `limits` | a loading above 100%, voltages below 0.9 or above 1.1 pu, and phases over 2% uneven | What counts as too much: `loadingPercent`, `vmLowerPu`, `vmUpperPu`, `unbalancePercent` |
| `every` | 1 | Calculates only one step in this many, which stands for the ones after it |
| `longestMs` | no limit | If it would take longer than this, it goes on with one step in a few |
| `onMoment` | nothing | Gets every moment with all of its results. Only the most important ones are kept |

The result has `hoursOverloaded`, `hoursAbove`, `hoursBelow` and `energy`. `highestLoading`, `highestVoltage` and `lowestVoltage` have a `value` and a `time`, and are `undefined` if nothing could be calculated. `months` has the same for every month. `year.line(name)`, `year.bus(name)` and so on have it for one piece of equipment, and `year.resultAt("2019-05-29 13:30")` everything about one moment. If something is [on a single phase](#equipment-on-a-single-phase), `highestUnbalance` and `hoursUnbalanced` say how uneven the phases get.

## Batteries

Over a day or a year, powerlib works out by itself what a battery does. It only needs to know where the battery is and how much it holds. Here, every roof of the village gets 4.6 kW of solar, and every second home a battery with 10 kWh. For three ways to charge, this prints the highest loading of the transformer, the energy that flows back into the wider grid, and how much of their solar power the homes use themselves:

```ts
import { readFileSync } from "node:fs";
import { changeGrid, Network, readGridFile, runTimeSeries } from "powerlib";
import { germany2019 } from "powerlib/profiles";

const village = readGridFile(readFileSync("village.json", "utf8")).grid;
for (const charging of ["own solar", "solar peak", "00:00-05:00"]) {
  const { grid } = changeGrid(village, {
    loads: [{ name: "*", profile: "home", mwhPerYear: 3.5 }],
    staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.0046, profile: "solar" }],
    batteries: [{ name: "Battery *", every: 2, capacityMwh: 0.01, charging }],
  });
  const year = runTimeSeries(Network.fromJSON(grid), { profiles: germany2019 });
  const [loading, back] = [year.highestLoading?.value.toFixed(0), year.energy.toExternalGridsMwh.toFixed(0)];
  console.log(`${charging}: transformer ${loading}%, ${back} MWh back, ${year.ownUse()?.percent.toFixed(0)}% own use`);
}
```

```text
own solar: transformer 54%, 137 MWh back, 46% own use
solar peak: transformer 42%, 137 MWh back, 46% own use
00:00-05:00: transformer 54%, 164 MWh back, 36% own use
```

Without batteries, it is 54%, 172 MWh and 33%. So these batteries store a lot of solar power, but do nothing for the transformer: on the worst day, they have been full since 10:00, and the sun is strongest at 13:30. That changes if they wait for the sunniest hours.

| `charging` | What a battery does |
|---|---|
| `"own solar"`, the default | It takes what the solar at its bus makes beyond what the home uses, and gives it back when the sun is gone. Most home batteries do this |
| `"solar peak"` | The same, but it waits for the sunniest hours, so that it gets full just in time. This is the best case: powerlib knows how sunny each day will be, and a real battery only has a forecast |
| Hours, such as `"00:00-05:00"` | It fills up from the grid in these hours, because power is cheap then. At all other times, it does the same as with "own solar" |

- **Its home is everything at the same bus,** such as the home itself, its roof and a heat pump.
- **Only its size is needed.** Without more, 10 kWh charge with up to 5 kW, and 90% of the energy comes back out. `year.assumptions` names these values.
- **With `profile`** in place of `charging`, it follows values of your own: positive while it charges, and negative while it feeds in.
- **Many batteries can also do harm.** If every home here fills one up from midnight to 5:00, all of them start at once, and the transformer reaches 80%.

`year.battery(name)` says how much a battery takes in (`chargedMwh`) and gives back (`dischargedMwh`), on how many days it gets full (`daysFull`), what it holds at some time (`contentAt(time)`), and since when it has been full then (`fullSince(time)`). `year.ownUse()` is for all homes with solar, and `year.ownUse(["loadbus_1_1"])` for some of them. [How batteries are modelled](docs/modelling.md#batteries) has the details.

## Limits on feed-in

In many places, new solar roofs may not feed in all that they could make. With `maxFeedInPercent: 60`, it is at most 60% of `pMw`, which is the size of the solar panels. Over a day or a year, powerlib works out how much each roof is held back at every step. Here, every home in the village has 10 kW of solar. For three limits, this prints the highest loading of the transformer, how long it is overloaded, and how much solar energy gets lost:

```ts
import { readFileSync } from "node:fs";
import { changeGrid, Network, readGridFile, runTimeSeries } from "powerlib";
import { germany2019 } from "powerlib/profiles";

const village = readGridFile(readFileSync("village.json", "utf8")).grid;
for (const maxFeedInPercent of [100, 60, 50]) {
  const { grid } = changeGrid(village, {
    loads: [{ name: "*", profile: "home", mwhPerYear: 3.5 }],
    staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.01, profile: "solar", maxFeedInPercent }],
  });
  const year = runTimeSeries(Network.fromJSON(grid), { profiles: germany2019 });
  const [loading, lost] = [year.highestLoading?.value.toFixed(0), year.energy.heldBackMwh?.toFixed(1)];
  console.log(`${maxFeedInPercent}%: transformer ${loading}%, overloaded for ${year.hoursOverloaded} hours, ${lost} MWh lost`);
}
```

```text
100%: transformer 121%, overloaded for 28.25 hours, 0.0 MWh lost
60%: transformer 84%, overloaded for 0 hours, 9.6 MWh lost
50%: transformer 70%, overloaded for 0 hours, 32.3 MWh lost
```

All roofs together could make 568 MWh a year. So a limit of 60% costs 1.7% of that, and one of 50% costs 5.7%.

- **The home comes first.** The limit counts where the home meets the grid. What the home needs and what its battery takes is not part of it. So while a home here draws 1 kW, its roof can make up to 7 kW with a limit of 60%.
- **Real roofs lose more than the average of many.** "solar" is the mean of roofs that face south, east and west. That hides how some of them are above their limit while others are below it. `year.heldBackByDirection()` says what would get lost if each roof faced one way: 15.7 MWh with 60%, or 37 MWh if all of them faced south.
- **Batteries help if they wait for the sunniest hours.** If every second home has one with 10 kWh and `charging: "solar peak"`, 5.1 MWh get lost in place of 9.6. With "own solar", nothing changes, because they are full by then. The transformer still reaches 84% either way, [even with a battery at every home](docs/modelling.md#limits-on-feed-in).
- **It also works at a single moment,** for solar and wind parks, and with [phases that nobody knows](#equipment-on-a-single-phase).

`year.heldBack` has each of these roofs, with the energy that it loses (`mwh`), all that it could make (`couldMwh`), and for how many `hours` it is held back. `highestPercent` is the most that would reach the grid without the limit, so a limit above that does nothing. [How limits on feed-in are modelled](docs/modelling.md#limits-on-feed-in) has the details.

## Equipment on a single phase

A socket, a small solar roof, or a car that charges with up to 4.6 kW usually only uses one of the three phases. `phase` says which one. Here, a car charges at the end of 300 m of cable:

```ts
import { Network, runPowerFlow } from "powerlib";

const net = Network.fromJSON({
  buses: [{ name: "Station", vnKv: 0.4 }, { name: "Home", vnKv: 0.4 }],
  externalGrids: [{ bus: "Station" }],
  lines: [{ fromBus: "Station", toBus: "Home", lengthKm: 0.3, stdType: "NAYY 4x50 SE" }],
  loads: [{ name: "Charger", bus: "Home", pMw: 0.0037, phase: "L1" }],
});
const result = runPowerFlow(net);
if (result.converged) {
  const { phases } = result.bus("Home");
  console.log("L1:", phases?.L1.vmPu.toFixed(3), "pu");
  console.log("L2:", phases?.L2.vmPu.toFixed(3), "pu");
  console.log("L3:", phases?.L3.vmPu.toFixed(3), "pu");
}
```

```text
L1: 0.973 pu
L2: 1.008 pu
L3: 1.005 pu
```

These are the voltages between each phase and the neutral, where 1 pu is 230 V. Without `phase`, the same charger would only lower the voltage to 0.996 pu, on all three.

This cable has four equal wires. In some older ones, the neutral is thinner, and that makes the voltages worse. With `neutralPercent: 50` at the line, L1 would be at 0.958 pu. In pandapower files, `readGridFile` takes the thickness from the names of cables, such as 53 from "NAKBA 3x95/50". If nothing says it, powerlib assumes equal wires, and `result.assumptions` says so.

Mostly, nobody knows which phase the electrician has picked. Then it is `phase: "unknown"`. `runUnknownPhases` draws the phases by chance, 1,000 times for one moment or 100 times over a whole year. It also takes them in turn along each street, and puts everything on the same one:

```ts
import { readFileSync } from "node:fs";
import { changeGrid, Network, readGridFile, runUnknownPhases } from "powerlib";
import { germany2019 } from "powerlib/profiles";

const village = readGridFile(readFileSync("village.json", "utf8")).grid;
const { grid } = changeGrid(village, {
  loads: [
    { name: "*", profile: "home", mwhPerYear: 3.5 },
    { name: "Charger *", every: 2, pMw: 0.0037, profile: "single car", phase: "unknown" },
  ],
  staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.0046, profile: "solar", phase: "unknown" }],
});
const { in95Of100, worst, inTurn, allOnOne } = runUnknownPhases(Network.fromJSON(grid), { profiles: germany2019 });

const found = { "95 of 100 draws": in95Of100, "The worst draw": worst, "In turn": inTurn, "All on the same phase": allOnOne };
for (const [what, { highestVoltage, busiestTransformer }] of Object.entries(found)) {
  console.log(`${what}: ${highestVoltage?.value.toFixed(3)} pu, ${busiestTransformer?.value.toFixed(0)}%`);
}
```

```text
95 of 100 draws: 1.076 pu, 83%
The worst draw: 1.082 pu, 88%
In turn: 1.038 pu, 54%
All on the same phase: 1.138 pu, 163%
```

So in 95 of 100 draws, the voltage stays at 248 V or below for the whole year, and the busiest phase of the transformer at 83% or below. If everybody picked the same phase, both would be too high. This takes about 2 seconds.

Each of these also has the `lowestVoltage`, the `busiestLine` and the `highestUnbalance`, which says how uneven the phases get. `typical` is the draw in the middle, `evenly` has everything spread over all three phases, and `draws` holds all of them. Each draw has its grid as `network`, to take a closer look. [Batteries](#batteries) are on the phase of the roof at their bus, as if they shared an inverter, unless they have a `phase` of their own, or "all". `summarizeUnknownPhases` puts all of this into words. [Phases that nobody knows](docs/modelling.md#phases-that-nobody-knows) has the details.

Besides those [below](#options), `runUnknownPhases` takes these options. `from`, `to` and `limits` are the same as over time:

| With unknown phases | Default | |
|---|---|---|
| `draws` | 1000 for one moment, and 100 over time | How many times the phases are drawn. [More draws are more certain](docs/modelling.md#phases-that-nobody-knows) |
| `profiles` | none | Values over time, as for `runTimeSeries`. Without them, it calculates one moment |
| `longestMs` | no limit | If all draws would take longer than this, there are fewer of them, but at least 20 |
| `onDraw` | nothing | Called before each draw with how many are done, and in between if one can take long. An error from it stops the calculation |

## Short circuits

`runShortCircuit(net, options)` calculates the current of a short circuit at every bus, after the standard IEC 60909. `summarizeShortCircuit` puts the result into words, and checks whether switchgear can take the currents:

```ts
import { Network, runShortCircuit, summarizeShortCircuit } from "powerlib";

const net = Network.fromJSON({
  buses: [{ name: "Substation", vnKv: 20 }, { name: "Village", vnKv: 20 }],
  externalGrids: [{ bus: "Substation", sScMaxMva: 600 }],
  lines: [{
    name: "Cable", fromBus: "Substation", toBus: "Village", lengthKm: 10,
    stdType: "NA2XS2Y 1x150 RM/25 12/20 kV",
  }],
});
const switchgear = [{ vnKv: 20, ikKa: 16, tkS: 1, ipKa: 40 }];
console.log(summarizeShortCircuit(net, runShortCircuit(net), { switchgear }));
```

```text
The highest short-circuit currents after IEC 60909, for faults between three phases. No warnings.
Faults to earth are not included. Next to a transformer or grid with an earthed neutral point, they can have higher currents.

20 kV, 2 buses: from 4.457 kA at Village to 17.32 kA at Substation, with a peak of up to 42.77 kA at Substation.

Switchgear:
- 20 kV, 16 kA for 1 s and a peak of 40 kA: NOT enough at 1 of 2 buses: Substation (Ik'' 17.32, Ith 17.61, ip 42.77 kA). The other one reaches 27.9% of what it can take.

Assumed, because the grid does not say it:
- 0.1 as rxMax, the resistance divided by the reactance, which mostly matters for the peak, for External grid 0 (at Substation).

bus, voltage kV, Ik'' kA, peak ip kA, Ith for 1 s kA, Sk'' MVA
Substation, 20, 17.32, 42.77, 17.61, 600
Village, 20, 4.457, 6.639, 4.465, 154.4
```

In low voltage, the lowest current decides whether a fuse trips, and it usually flows from one phase to earth. This street gets its power through 320 m of cable:

```ts
const street = Network.fromJSON({
  buses: [{ name: "Station", vnKv: 20 }, { name: "Busbar", vnKv: 0.4 }, { name: "End of the street", vnKv: 0.4 }],
  externalGrids: [{ bus: "Station", sScMinMva: 200 }],
  transformers: [{ hvBus: "Station", lvBus: "Busbar", stdType: "0.4 MVA 20/0.4 kV" }],
  lines: [{ fromBus: "Busbar", toBus: "End of the street", lengthKm: 0.32, stdType: "NAYY 4x150 SE" }],
});
const twoPhases = runShortCircuit(street, { case: "min", fault: "2ph" });
const toEarth = runShortCircuit(street, { case: "min", fault: "1ph" });
console.log("Between two phases:", twoPhases.bus("End of the street").ikssKa.toFixed(3), "kA");
console.log("From one to earth:", toEarth.bus("End of the street").ikssKa.toFixed(3), "kA");
```

```text
Between two phases: 1.776 kA
From one to earth: 1.115 kA
```

`result.bus(name)` has the current right after the fault as `ikssKa`, its first peak as `ipKa`, the steady current that heats just as much as `ithKa`, the short-circuit power `skssMva`, and the impedance of the grid as `rkOhm` and `xkOhm`. `energised` is false if nothing feeds a fault at the bus. Faults to earth also have the impedance for currents that return through the earth as `rk0Ohm` and `xk0Ohm`, and with two lines, what flows into the earth as `ikEarthKa`. `isUnearthed` is true if no star point is earthed there, or only through a coil. Then so little flows that the grid can often stay in service.

`result.openEnds` has the same currents for lines that are open at one end, where the lowest one of a grid can be. `bus` is the id of the bus that they would lead to.

| For short circuits | Default | |
|---|---|---|
| `case` | `"max"` | The highest current, which switchgear has to survive. `"min"` gives the lowest, which protection has to notice |
| `fault` | `"3ph"` for `"max"`, `"2ph"` for `"min"` | Between three phases or two, or a fault to earth: `"1ph"` from one of them, `"2ph-earth"` from two. `summarizeShortCircuit` also takes a list of results, to show several kinds side by side |
| `tkS` | `1` | How many seconds the fault lasts, for `ithKa` |
| `lvTolPercent` | `10` | How far the voltage in low-voltage grids can be above the nominal one. `6` is the other choice |
| `checks` | `true` | `false` leaves out the warnings, and accepts unlikely input |

The grid needs some more data. Without a value that has no default here, there is no result, because the currents depend on it. `result.assumptions` names every default that was used.

| | For short circuits only, with the default |
|---|---|
| `addExternalGrid` | `sScMaxMva`, `sScMinMva`, `rxMax` 0.1, `rxMin` as `rxMax` |
| `addGenerator` | `snMva`, `xdssPu`, `vnKv` of the bus, `cosPhi` 0.8, `rdssOhm` as usual for `xdssPu`, `pgPercent` 0, `powerStationTrafo`. An inverter has `k` instead |
| `addMotor` | `lrcPu`, `vnKv` of the bus, `rx` 0.42 up to 1 kV and 0.1 above, `cosPhiN` as `cosPhi`, `efficiencyNPercent` as `efficiencyPercent` |
| `addStaticGenerator` | `snMva` as `pMw` and `qMvar`, `k` 1.2, `generatorType` "current_source", which is an inverter. Wind turbines without a full one are "async", with `lrcPu`, or "async_doubly_fed", with `maxIkKa` and `kappa` 1.7. Both have `rx` 0.1 |
| `addBattery` | `k` 1.2. It counts as an inverter with its `snMva` |
| `addLine` | `endtempDegree` 80 |
| `addTransformer` | `oltc` false, `ptPercent` 0 |

Faults to earth depend on how the transformers are connected, and that has no default. Other values are only needed where such a current gets to. If one is missing, `result.missing` says so, and the currents that depend on it are `NaN`.

| | For faults to earth only, with the default |
|---|---|
| `addTransformer` | `vectorGroup`, such as "Dyn5", `vk0Percent` a little below `vkPercent`, `vkr0Percent`, `mag0Percent`, `mag0Rx` 0, `si0HvPartial` 0.5, and between star point and earth `rnHvOhm` 0, `xnHvOhm` 0, `rnLvOhm` 0, `xnLvOhm` 0 |
| `addThreeWindingTransformer` | `vectorGroup`, such as "YNyn0d5", `vk0HvPercent`, `vk0MvPercent`, `vk0LvPercent`, `vkr0HvPercent`, `vkr0MvPercent`, `vkr0LvPercent`, `mag0Percent`, `mag0Rx` 0, and between star point and earth `rnHvOhm` 0, `xnHvOhm` 0, `rnMvOhm` 0, `xnMvOhm` 0, `rnLvOhm` 0, `xnLvOhm` 0 |
| `addLine` | Up to 1 kV `neutralPercent` 100, which is a neutral as thick as the phases, and `x0OhmPerKm` 4 times `xOhmPerKm`. `r0OhmPerKm` can take the place of `neutralPercent`. `c0NfPerKm` as `cNfPerKm` for cables and half of it for overhead lines |
| `addExternalGrid` | `x0xMax`, `x0xMin` as `x0xMax`, `r0x0Max` 0.1, `r0x0Min` as `r0x0Max`. In place of `x0xMax` and `x0xMin`, the known currents `ik1MaxKa` and `ik1MinKa` |

With [equipment on a single phase](#equipment-on-a-single-phase), these values also count without a fault. What is missing gets usual values there, and `result.assumptions` names them.

## Read the results

| | Fields |
|---|---|
| `result.bus(name)` | `vmPu`, `vaDegree`, `energised`, and what the bus draws: `pMw`, `qMvar` |
| `result.line(name)` | `loadingPercent`, `iFromKa`, `iToKa`, losses `plMw`, `qlMvar`, and the power that enters at each end: `pFromMw`, `qFromMvar`, `pToMw`, `qToMvar` |
| `result.transformer(name)` | `loadingPercent`, `iHvKa`, `iLvKa`, losses `plMw`, `qlMvar`, the power that enters on each side: `pHvMw`, `qHvMvar`, `pLvMw`, `qLvMvar`, and `tapPos`, where its taps have ended |
| `result.threeWindingTransformer(name)` | `loadingPercent`, which is the highest of `loadingHvPercent`, `loadingMvPercent` and `loadingLvPercent`, `iHvKa`, `iMvKa`, `iLvKa`, losses `plMw`, `qlMvar`, the power that enters on each side: `pHvMw`, `qHvMvar`, `pMvMw`, `qMvMvar`, `pLvMw`, `qLvMvar`, and `tapPos` |
| `result.externalGrid(name)` | What it supplies: `pMw`, `qMvar`. Negative means that it receives power |
| `result.generator(name)` | What it feeds in: `pMw`, `qMvar`, and `limitedBy` if it runs at a limit |
| `result.staticGenerator(name)` | What it feeds in: `pMw`, `qMvar`. With a curve, its reactive power goes by the voltage or by its active power. With a [limit on its feed-in](#limits-on-feed-in), also how much more it could make: `heldBackMw` |
| `result.load(name)` | What it draws at the voltage of its bus: `pMw`, `qMvar` |
| `result.battery(name)` | What it draws: `pMw`, `qMvar`. Negative while it feeds in |
| `result.shunt(name)` | What it draws: `pMw`, `qMvar` |
| `result.totals` | `generationMw`, `loadMw`, `unsuppliedLoadMw`, `shuntMw`, `lossesMw`, and `batteriesMw` if there are batteries |

`result.buses`, `result.lines` and so on hold the results of all equipment of a kind. An overload is not a warning, so look at `loadingPercent`. It is `undefined` for lines without `maxIKa`.

If something in service has a `phase`, the results of buses, lines and transformers also have `phases`, with the values of `L1`, `L2` and `L3`. `loadingPercent` is that of the busiest one. Buses have `unbalancePercent`, and lines the current in their neutral as `neutralKa`.

## When something is wrong

- **Input that cannot be right** throws a `NetworkError` with the equipment, the field and the closest existing name.
- **Unlikely input or results** end up in `result.warnings`. Read them before you trust the numbers.
- **A grid that cannot carry its load** is a result, not a crash. `result.converged` is `false`, `result.reason` says where the voltage collapses and what the probable cause is, and `result.carriesPercent` how much of the load the grid can carry.

Here somebody typed 300 kW as 300 MW:

```ts
import { Network, runPowerFlow } from "powerlib";

const net = new Network();
net.addBus({ name: "Station", vnKv: 20 });
net.addBus({ name: "Village", vnKv: 0.4 });
net.addExternalGrid({ bus: "Station" });
net.addTransformer({ hvBus: "Station", lvBus: "Village", stdType: "0.4 MVA 20/0.4 kV" });
net.addLoad({ name: "Homes", bus: "Village", pMw: 300 });

const result = runPowerFlow(net);
if (!result.converged) console.log(result.reason);
```

> The grid can carry only about 0.89% of this load (300 MW). Above that the voltage collapses, first at bus "Village", where it is 0.678 pu by then. The largest voltage difference is across Transformer 0 (Station to Village). Probable cause: Load "Homes": pMw is 300, 750 times what the lines and transformers at Village can carry. pMw is in MW, so 300 kW is 0.3.

## Options

`runPowerFlow(net, options)` takes these:

| Option | Default | |
|---|---|---|
| `enforceReactiveLimits` | `false` | Stops generators at `minQMvar` and `maxQMvar`. Without it, a warning names those beyond their limits |
| `moveTaps` | `true` | `false` keeps all taps where they are, also those of transformers with a `controlSide` |
| `transformerModel` | `"t"` | The circuit for transformers. `"pi"` is what power-grid-model uses. A grid can also hold its own choice |
| `toleranceMva` | `1e-8` | The largest power error accepted at any bus |
| `maxIterations` | `30` | |
| `checks` | `true` | `false` leaves out the warnings, and accepts unlikely input |
| `engine` | powerlib's own | Another solver that implements `PowerFlowEngine` |

`new Network({ frequencyHz: 60 })` is for grids at 60 Hz. The default is 50.

## Build your own AI tool

Start from the [MCP server](mcp/src/run-power-flow.ts). What it uses is part of the library:

- `gridSchema` describes a grid for an AI model.
- `readGridFile` reads a file, and `changeGrid(grid, changes)` changes a grid by name. `{ loads: [{ name: "*", pMw: "+20%" }] }` raises the active power of all loads by 20%. Its `notes` say what changed, and `realChanges(notes)` leaves out what was like that before. `isSameGrid` compares two grids.
- `runPowerFlow`, `runOutages`, `runTimeSeries`, `runUnknownPhases` and `runShortCircuit` calculate.
- `summarize`, `summarizeVariants`, `summarizeOutages`, `summarizeTimeSeries`, `summarizeVariantsOverTime`, `summarizeUnknownPhases`, `summarizeVariantsOnPhases` and `summarizeShortCircuit` put the results into words, with the worst first.

## What it leaves out

Equipment between two phases, optimisation, and batteries that plan ahead for prices that change every hour. [Equipment on a single phase](docs/modelling.md#equipment-on-a-single-phase) and [calculations over time](docs/modelling.md#what-a-calculation-over-time-leaves-out) leave out a few more things.

## More

- [Set it up in an AI app](mcp/README.md)
- [How equipment is modelled](docs/modelling.md): equations, grids from files, and differences from pandapower
- [How powerlib is checked](docs/validation.md): accuracy, speed, and what can still go wrong
- [What changed](CHANGELOG.md) in each version

To work on powerlib itself, use Node 24, then `npm ci`, `npm test` and `npm run build`. `npm run reference` recreates the reference data, for which you need the Python packages in [tools/reference](tools/reference).

## Licence

[MIT](LICENSE). The standard lines and transformers come from pandapower, and the built-in year from measurements, a simulation and SMARD, all under [their own licences](THIRD-PARTY-NOTICES).
