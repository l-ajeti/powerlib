# Changes

## 0.5.0

New:

- **A day or a year.** `runTimeSeries` calculates a grid over time, such as every quarter hour of a year. It says how many hours something is overloaded, when the worst moments are, and how much energy gets lost. For a village, a year takes about a second. In an AI app, just ask, also about several options at once.
- **Values over time** come from CSV files, with `readProfiles`, from pandapower files, or from your own numbers. Loads and generators follow them with `profile`, and `mwhPerYear` sets the size by the energy of a year.
- **A built-in year** for homes, heat pumps, electric cars, solar and wind, for when there are no measurements: `germany2019` from `powerlib/profiles`.
- **Solar inverters that react to the voltage,** or to their own power, with `qCurve`. This also works for a single moment. `result.staticGenerator(name)` says what they feed in.
- **Changes in many places at once.** In `changeGrid`, `{ name: "Heat pump *", every: 2, pMw: 0.003 }` adds one at every second bus with a load. A `*` in a name also changes everything whose name fits.

Different, if you use powerlib in code:

- In the types `LoadInput` and `StaticGeneratorInput`, `pMw` is optional, because `mwhPerYear` can take its place. One of the two still has to be there.
- `readGridFile` also returns `profiles`, the values over time in a file. Such a file no longer has a note that they are left out.
- An engine of your own also has to return `staticGenerators` and `staticGenerator()`. It gets grids with a `qCurve` too.

## 0.4.0

New:

- **Faults to earth.** `runShortCircuit` also takes `fault: "1ph"` and `"2ph-earth"`, whether star points are earthed directly, through a resistor or coil, or not at all. In an AI app, every answer about short circuits shows them next to the others. In low voltage, they usually decide whether a fuse trips.
- **Taps that move by themselves.** With `controlSide`, `vmLowerPu` and `vmUpperPu`, a transformer keeps the voltage on one side in a band. The results say where the taps end.
- **Loads that depend on the voltage,** such as heaters, with `constZPPercent` and three more fields.
- **Wind turbines without a full inverter** feed short circuits, with `generatorType` "async" or "async_doubly_fed".
- **Earthing transformers:** `addEarthingTransformer`.
- **Files from pandapower** also bring their tap changers, SVCs, STATCOMs, and what they say about faults to earth.

Better:

- With reactive limits, `carriesPercent` was sometimes far too low. Now it goes on where generators stop at their limits.
- If the resistance of an external grid is not known, the check of switchgear says so where it can decide the result.
- With names of buses in `show`, `summarizeShortCircuit` only lists those. In an AI app, names of other equipment bring its data.
- powerlib takes a closer look at every solution with a voltage below 0.7 pu, because the equations can have others that no real grid reaches. Before, it did so below 0.5 pu.

Different, if you use powerlib in code:

- In grids from pandapower files, taps with a `DiscreteTapControl` move now. `moveTaps: false` keeps all taps where they are.
- In such grids, the part of a load with a constant impedance stays in `loads`, and is no longer a shunt.
- An engine of your own also has to return `loads`, and `tapPos` for each transformer.

## 0.3.0

New:

- **Short circuits.** `runShortCircuit` calculates the highest or lowest current of a short circuit at every bus, after the standard IEC 60909. `summarizeShortCircuit` also checks whether switchgear can take it. In an AI app, just ask. If data is missing that the result depends on, powerlib names it instead of making it up.
- **Motors:** `addMotor`. In a power flow they are loads, and in a short circuit they feed the fault.
- **Generators with `slack`** supply whatever power is missing. A grid that has one needs no external grid.
- **Files from pandapower** also bring what they say about short circuits.

Better:

- Warnings say the same thing only once, and name all equipment that it goes for.

Different, if you use powerlib in code:

- In grids from pandapower files, motors are in the list `motors` and no longer in `loads`. Generators with `slack` stay in `generators`, and no longer become external grids. The bus that powerlib adds inside an extended ward has "(inside)" after its name.
- An engine of your own also gets grids with motors and with `slack`.

## 0.2.0

New:

- **Grid files.** `readGridFile` opens grids from pandapower and MATPOWER. In an AI app, give the path of the file in your question.
- **Transformers with three windings:** `addThreeWindingTransformer`, with two standard types.
- **Outages.** `runOutages` takes out every line, transformer or generator in turn. In large grids, that is several times faster than calculating each one on its own.
- **Changes to many things at once.** In `changeGrid`, the name `"*"` stands for everything in a list, and `"+20%"` changes a number relative to what it is.
- **The circuit for transformers** can be part of a grid, as `transformerModel`.

Better:

- With reactive limits, powerlib finds solutions that it missed before, and takes the one with normal voltages where there are two.
- In grids converted from per unit, unusual values are only mentioned if there is no solution.

Different, if you use powerlib in code:

- `summarizeOutages` now takes the outages from `runOutages`, and the grid without an outage: `summarizeOutages(runOutages(net, ["lines"]), { network: net, result })`.
- `worstFirst` is gone, because `summarizeOutages` lists the worst outages first.
- An engine of your own also has to return `threeWindingTransformers`. If it has none, that is an empty list.

## 0.1.0

The first version.
