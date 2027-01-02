# Changes

## 0.8.0

New:

- **Limits on feed-in.** With `maxFeedInPercent: 60`, at most 60% of a roof's size reaches the grid. What its home needs and what its battery takes comes first. Over a day or a year, powerlib works out how much each roof is held back, how much solar energy gets lost, and what that does to voltages and loadings. It also works at a single moment, for solar and wind parks, and with phases that nobody knows. In an AI app, just ask, also about several limits at once.
- **What single roofs lose.** The built-in "solar" is the average of roofs that face south, east and west, and a limit costs less there than on real roofs. So the answer also says what would get lost if each roof faced one way. In code, that is `heldBackByDirection()`.
- **It notices mistakes here too,** such as 0.6 in place of 60, or a limit for several homes at one bus.

Corrected:

- **Inverters that react to the voltage, on phases that nobody knows.** Over a year, powerlib could miss the worst moments of a weak grid, because it did not estimate well what such inverters do. In a long street with 907 buses, 1 of 12 values was off, such as 1.34% instead of 1.49% for the highest unevenness. Now all of them are right there. This goes for `runUnknownPhases` with `qCurve: "Q(V)"` or a curve of your own, since version 0.6. It takes longer in return: for a village, 100 draws of a year take 8 seconds instead of 5, or 19 instead of 13 with batteries.

Better:

- **Working out when batteries charge** takes half the time. With 753 different ones, that is 0.2 to 0.5 seconds for a year instead of 0.5 to 1.
- **Unknown phases with batteries** take less time if no inverter reacts to the voltage. For a village, 100 draws of a year take 4 seconds instead of 7.
- **If a town is too large** for unknown phases with inverters that react to the voltage, an AI app hears so after 23 seconds instead of 83. It also hears that it can ask for the worst hours if a whole day still takes too long.
- **Claude Code hears at the start what powerlib can do.** Until a model opens a tool, it only sees a short introduction. That did not say that powerlib can calculate a whole year, so two of three conversations did not even try. Now it does, and all of the next three used it.
- In an AI app, all roofs can get another direction at once, such as "solar south" in place of "solar".
- If an AI app sends a CSV file in place of a grid, powerlib says where it belongs. If a name of values does not exist, the error lists all names in the file.

Different, if you use powerlib in code:

- `energy.heldBackMwh`, `heldBack`, and `heldBackMw` of a static generator are only there if something has a limit.
- An engine of your own gets the power that is left under the limits, so nothing changes for it.

## 0.7.0

New:

- **Home batteries.** `addBattery` only needs the bus and the size. Over a day or a year, powerlib works out by itself when each battery charges: from its own roof as soon as there is solar power to spare, only in the sunniest hours, or at cheap hours that you name. In an AI app, just ask, also about several ways to charge at once, and if nobody knows the phases.
- **What that changes.** The results say how often a battery gets full, since when it has been full at the worst moment, and how much of their solar power the homes use themselves, with `ownUse()`. This also works without batteries.
- **It notices mistakes here too,** such as 10 MWh instead of 10 kWh. If a battery never charges, it says why.

Better:

- **Unknown phases take less time.** For a village, 100 draws of a whole year now take 2 seconds instead of 4.
- **AI apps can ask more about large grids with unknown phases.** In a town with 2,940 buses, three options at once ended with an empty error. Now powerlib says how to split the question. If only some of the options have unknown phases, it also skips fewer quarter hours.
- powerlib warns if somebody has converted kWh to MWh twice, such as for a home that uses 0.0035 MWh a year.

Different, if you use powerlib in code:

- In grids from pandapower files, a storage with a size becomes a battery. Before, it became a load. At a single moment, all voltages and currents stay the same. Over time, it charges by itself, unless the file has values for it.
- Results have `battery(name)`. `batteries`, `totals.batteriesMw` and the energy to and from batteries are only there if the grid has any.
- An engine of your own also has to return `battery()`. It gets grids with batteries too, and has to return `batteries` and `totals.batteriesMw` for them.
- `runUnknownPhases` has the option `onDraw`, to follow its progress or to stop it.

## 0.6.0

New:

- **Equipment on a single phase.** With `phase: "L1"`, a load or static generator only uses that phase, like sockets, small solar roofs and slow car chargers. Each phase then has its own voltage and current. The results also say how uneven the phases are, and how much flows in the neutral. This works for one moment and over time.
- **Phases that nobody knows.** With `phase: "unknown"`, `runUnknownPhases` draws the phases by chance many times, for one moment or a whole year. It says what 95 of 100 draws stay within, and what happens if the phases are taken in turn, or if everything is on the same one. In an AI app, just ask, also about several options at once.
- **How thick the neutral is** matters for all of this, and `neutralPercent` of a line says it. In a cable with 3x95/50 mm², it is 53. powerlib reads that from the names of cables in pandapower files. Faults to earth behind such a cable also have less current than 0.5 says, which matters for fuses. If nothing says how thick the neutral is, powerlib still assumes four equal wires, and tells you.
- **50 single cars** in the built-in year, as `profile: "single car"`. Each charges with full power until it has what it needs. "electric car" is still the mean of 200, which suits many of them together.
- **It notices mistakes here too,** such as 11 kW or more on a single phase, or a single phase at 20 kV, where there is no neutral. It also warns if the phases are more than 2% uneven, which is the limit in the standard EN 50160.

Corrected:

- **Currents to earth near solar plants** were too high where no star point is earthed, or only through a coil. Inverters do not notice when one phase touches the earth there, so they add nothing now. In a 20 kV grid with 153 solar plants, 125 to 222 A flow. Before, powerlib said 131 to 243 A. This goes for the highest currents with `fault: "1ph"` since version 0.4.

Better:

- If a grid has 20 homes or more, powerlib advises AI apps to calculate a whole year. So many homes never need their full power all at once, and a transformer easily looks too small if they do.
- Most grid files only have the highest power of each home. If nothing says how it changes over a year, powerlib now says how much energy that would be, such as 53 MWh where 3 are usual, and how to give the homes the built-in values.
- If an AI app compares a few options over a year, powerlib goes through every quarter hour if there is time for that. Before, it sometimes only took one in a few.
- If two options turn out to be the same grid, the answer in the AI app says so. And if one of them is the grid as it is, that only gets one row.
- A warning about many lines or buses no longer sounds as if all of them had the values of the first one.

Different, if you use powerlib in code:

- In grids from pandapower files, a load with another power on each phase becomes one load for each, such as "Shop L1". The same goes for static generators. Before, powerlib spread them evenly.
- `changeGrid` no longer gives everything in a list a `profile` if some of it would lose another one, such as the chargers among homes. It says which name only changes the others.
- `limits` of `runTimeSeries` also has `unbalancePercent`. `hoursUnbalanced` counts the hours above it.
- An engine of your own also gets grids with a `phase`. Results have `phases`, `unbalancePercent` and `neutralKa` then.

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
