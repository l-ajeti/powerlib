# Reference data

What other tools calculate, so that the tests need no Python. `npm run reference` recreates everything except `ieee/`.

| | What it holds | Written by |
|---|---|---|
| `grids/` | Input and results of 40 grids from pandapower 3.5.6 | `generate.py` |
| `outages.json` | pandapower's results with one line or transformer out, for each of them in turn | `outages.py` |
| `limits.json` | pandapower's voltages and reactive power in five grids whose generators stop at their limits | `limits.py` |
| `random.json` | Input and pandapower's results of 200 random grids | `random_grids.py` |
| `power-grid-model.json` | What power-grid-model 1.13.264 calculates for 34 of the grids in `grids/` | `independent.py` |
| `short-circuits.json`, `random-short-circuits.json` | What these grids need for a short circuit, and pandapower's currents | `short_circuits.py` |
| `power-grid-model-short-circuits.json` | The current right after the fault from power-grid-model, for 36 of the grids in `grids/` | `independent_short_circuits.py` |
| `ieee/` | The IEEE test cases with 14, 30, 57 and 118 buses, with their published solutions | Unchanged from the [University of Washington](https://labs.ece.uw.edu/pstca/) |

The scripts are in `tools/reference`. The data from pandapower is covered by its licence, in `PANDAPOWER-LICENSE`. Nothing here is part of the npm package.

## Differences from the original data

- **Tap changers on the wrong side.** pandapower has 16 of them in case300 and all 17 in case57. We leave them that way, since the point is to compare with pandapower. In case57 it lowers the voltage at bus 30 from 0.936 to 0.720 pu.
- **Short circuits are corrected in three places.** pandapower 3.5.6 calculates the thermal current with 50 Hz in every grid, and leaves out the part that fades if it fades slowly. Its users have [reported both](https://github.com/e2nIEE/pandapower/issues/3337). The first peak would also get many times too high next to a negative resistance, which some grids from MATPOWER have. It cannot be more than twice as high as those of the steady current.
- **Transformers with a negative `i0_percent`** are treated as capacitive, unlike in pandapower 3.5.6. It ignores the sign, which makes case118 differ from the original IEEE data by up to 0.014 pu. Its develop branch has [fixed this](https://github.com/e2nIEE/pandapower/issues/3110).

## Misprints in the IEEE files

Two published voltages cannot be right. Neither bus has a load or a generator, so its voltage follows from the published ones next to it.

| | Published | Follows from its neighbours |
|---|--:|--:|
| 57 buses, bus 46 | 1.050 pu | 1.060 pu |
| 118 buses, bus 30 | 0.968 pu | 0.986 pu |
