# Changes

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
