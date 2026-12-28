# powerlib

powerlib calculates voltages, loadings and losses in electricity grids. It is made for people who work with AI: an AI app can use it directly, and an AI that writes code gets a small TypeScript library with clear names and helpful errors.

- **Real equipment.** Cables have a type and a length, transformers a nameplate, and loads are in MW. 51 standard lines and 16 standard transformers are built in.
- **It notices mistakes,** such as kW in place of MW, or a transformer connected the wrong way round. It names the equipment and the probable cause.
- **It is checked.** Results match [pandapower](https://www.pandapower.org) in more than 250 grids with up to 9,241 buses. Three AI models answered 10 questions about grids with it, three times each, and [all 90 answers](mcp/evals/results/final.md) were right.
- **It is small and fast.** It has no dependencies, runs in Node and in the browser, and takes milliseconds.

## Ask an AI about a grid

Tell your AI:

> Set up powerlib for me by following https://github.com/l-ajeti/powerlib/blob/main/mcp/README.md

This works in Claude Code, the Claude desktop app, ChatGPT, Codex, Cursor, VS Code and others. [That page](mcp/README.md) also has the steps for doing it yourself. Then ask, for example:

> A 400 kVA transformer supplies a village from the 20 kV grid. The homes draw 300 kW. How much more fits before the transformer is full, and what happens to the voltage?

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
import { Network, runPowerFlow } from "https://cdn.jsdelivr.net/npm/powerlib@0.1/dist/index.js";
```

## Describe a grid

The unit is part of each field's name: `vnKv` is in kV, `pMw` in MW, `rOhmPerKm` in ohm per km, and `maxIKa` in kA, so 319 A is 0.319. Voltages in `vmPu` are a share of the nominal one, so 1.02 is 2% above it.

| Add it with | Required | Optional, with its default |
|---|---|---|
| `addBus` | `vnKv` | |
| `addExternalGrid`: the wider grid. Every grid needs one | `bus` | `vmPu` 1, `vaDegree` 0 |
| `addLine`: an overhead line or cable | `fromBus`, `toBus`, `lengthKm`, and either `stdType` or `rOhmPerKm`, `xOhmPerKm`, `cNfPerKm` | `maxIKa`, `gUsPerKm` 0, `df` 1, `parallel` 1 |
| `addTransformer` | `hvBus`, `lvBus`, and either `stdType` or `snMva`, `vnHvKv`, `vnLvKv`, `vkPercent`, `vkrPercent` | `pfeKw` 0, `i0Percent` 0, `shiftDegree` 0, `tapSide`, `tapNeutral` 0, `tapPos` as `tapNeutral`, `tapMin`, `tapMax`, `tapStepPercent` 0, `tapStepDegree` 0, `tapChangerType` "Ratio", `df` 1, `parallel` 1 |
| `addThreeWindingTransformer` | `hvBus`, `mvBus`, `lvBus`, and either `stdType` or `snHvMva`, `snMvMva`, `snLvMva`, `vnHvKv`, `vnMvKv`, `vnLvKv`, `vkHvPercent`, `vkMvPercent`, `vkLvPercent`, `vkrHvPercent`, `vkrMvPercent`, `vkrLvPercent` | `pfeKw` 0, `i0Percent` 0, `shiftMvDegree` 0, `shiftLvDegree` 0, `tapSide`, `tapNeutral` 0, `tapPos` as `tapNeutral`, `tapMin`, `tapMax`, `tapStepPercent` 0, `tapStepDegree` 0, `tapChangerType` "Ratio", `tapAtStarPoint` false |
| `addLoad` | `bus`, `pMw` | `qMvar` 0, `scaling` 1 |
| `addStaticGenerator`: solar, wind, or any other fixed power | `bus`, `pMw` | `qMvar` 0, `scaling` 1 |
| `addGenerator`: holds the voltage at its bus | `bus`, `pMw` | `vmPu` 1, `minQMvar`, `maxQMvar`, `scaling` 1 |
| `addShunt`: a capacitor (negative `qMvar`) or reactor | `bus`, `qMvar` | `pMw` 0, `vnKv` of the bus, `step` 1 |
| `addSwitch`: at a line or transformer, or between two buses | `bus`, and one of `line`, `transformer`, `threeWindingTransformer`, `toBus` | `closed` true |

- Everything can have a `name`, and other equipment refers to it by that name or by the id that `add…` returns.
- `inService: false` takes a piece of equipment out, and `true` puts it back.
- `lineTypes`, `transformerTypes` and `threeWindingTransformerTypes` list the standard types with their data.
- Your editor shows what each field means. [How equipment is modelled](docs/modelling.md) has the equations.

A grid can also be plain JSON, with the same fields in the lists `buses`, `externalGrids`, `lines`, `transformers`, `threeWindingTransformers`, `loads`, `staticGenerators`, `generators`, `shunts` and `switches`. `JSON.stringify(net)` writes one, and `gridSchema` describes it for an AI model.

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

## Read the results

| | Fields |
|---|---|
| `result.bus(name)` | `vmPu`, `vaDegree`, `energised`, and what the bus draws: `pMw`, `qMvar` |
| `result.line(name)` | `loadingPercent`, `iFromKa`, `iToKa`, losses `plMw`, `qlMvar`, and the power that enters at each end: `pFromMw`, `qFromMvar`, `pToMw`, `qToMvar` |
| `result.transformer(name)` | `loadingPercent`, `iHvKa`, `iLvKa`, losses `plMw`, `qlMvar`, and the power that enters on each side: `pHvMw`, `qHvMvar`, `pLvMw`, `qLvMvar` |
| `result.threeWindingTransformer(name)` | `loadingPercent`, which is the highest of `loadingHvPercent`, `loadingMvPercent` and `loadingLvPercent`, `iHvKa`, `iMvKa`, `iLvKa`, losses `plMw`, `qlMvar`, and the power that enters on each side: `pHvMw`, `qHvMvar`, `pMvMw`, `qMvMvar`, `pLvMw`, `qLvMvar` |
| `result.externalGrid(name)` | What it supplies: `pMw`, `qMvar`. Negative means that it receives power |
| `result.generator(name)` | What it feeds in: `pMw`, `qMvar`, and `limitedBy` if it runs at a limit |
| `result.shunt(name)` | What it draws: `pMw`, `qMvar` |
| `result.totals` | `generationMw`, `loadMw`, `unsuppliedLoadMw`, `shuntMw`, `lossesMw` |

`result.buses`, `result.lines` and so on hold the results of all equipment of a kind. An overload is not a warning, so look at `loadingPercent`. It is `undefined` for lines without `maxIKa`.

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
| `transformerModel` | `"t"` | The circuit for transformers. `"pi"` is what power-grid-model uses. A grid can also hold its own choice |
| `toleranceMva` | `1e-8` | The largest power error accepted at any bus |
| `maxIterations` | `30` | |
| `checks` | `true` | `false` leaves out the warnings, and accepts unlikely input |
| `engine` | powerlib's own | Another solver that implements `PowerFlowEngine` |

`new Network({ frequencyHz: 60 })` is for grids at 60 Hz. The default is 50.

To build your own AI tool, start from the [MCP server](mcp/src/run-power-flow.ts). It uses `changeGrid`, `runOutages`, `summarize`, `summarizeVariants` and `summarizeOutages`, which are part of the library.

## What it leaves out

Short circuits, unbalanced grids, loads that depend on the voltage, and optimisation. For a time series, change the loads and solve again for each step.

## More

- [Set it up in an AI app](mcp/README.md)
- [How equipment is modelled](docs/modelling.md): equations, grids given in per unit, and differences from pandapower
- [How powerlib is checked](docs/validation.md): accuracy, speed, and what can still go wrong

To work on powerlib itself, use Node 24, then `npm ci`, `npm test` and `npm run build`. `npm run reference` recreates the reference data, for which you need the Python packages in [tools/reference](tools/reference).

## Licence

[MIT](LICENSE). The standard lines and transformers come from pandapower, under [its own licence](THIRD-PARTY-NOTICES).
