# Changes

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
