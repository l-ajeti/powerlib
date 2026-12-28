# How powerlib is checked

powerlib should give the results that people already trust from other tools, and say so when a grid has no solution. This page shows how that is checked, how close the results are, how long they take, and what can still go wrong.

## How results are checked

Every run of the tests compares powerlib with three independent sources:

- **pandapower 3.5.6:** 35 grids with 2 to 1,354 buses and 200 random ones with every kind of equipment, in every voltage, angle, power, current and loading. A voltage may differ by 1e-6 pu and an angle by 1e-4 degrees. Everything else may differ by 1e-6 or by a millionth of its value, whichever is larger. The admittance matrix has to match too. So do 141 outages, and grids whose generators can no longer hold their voltage. One mistake in pandapower is corrected for this, see [below](#accuracy-and-time).
- **power-grid-model 1.13:** 31 of these grids, with both circuits for transformers. This is a separate program with its own equations, so it would show a mistake that powerlib shares with pandapower. No voltage differs by more than 4e-9 pu.
- **The published solutions of the IEEE test cases** with 14, 30, 57 and 118 buses, built straight from the original files. They were calculated decades ago and have only three digits, so this is a coarse check. All voltages are within 0.0014 pu and 0.44 degrees, apart from [two misprints](../tests/reference/README.md#misprints-in-the-ieee-files), and the same generators reach their limits.

The tests also check what has to be true in any grid, without a reference:

- The power balance at every bus, generation equal to load plus losses, and the solver's derivatives against numerical ones.
- That the voltages are the ones a real grid would reach. The equations can have other solutions too. So almost 500 random feeders are compared with the voltages that follow when their load grows from zero in small steps.

Some checks take longer, or need data that is too large for this repository. They last ran on 27 December 2026:

| Check | Result |
|---|---|
| 20 more pandapower grids with up to 9,241 buses | All match, see the table below |
| 18 known grids with 24 to 9,241 buses and reactive limits | pandapower confirms all 16 solutions. The other two grids have none, in pandapower either |
| 769 random grids with every kind of equipment | No wrong result. powerlib solves every grid that pandapower solves, and 21 more |
| Every combination of generator limits in these random grids, at ten loads each | 4,929 of the 4,935 solutions found, none of them wrong. The six missed ones are at 87 to 97% of the highest load that the grid can carry |
| 540 of these random grids in power-grid-model, with both circuits for transformers | 1,079 of 1,080 calculations agree. In the last one, power-grid-model ends at a solution that a real grid would not reach |
| 1.5 million cases of random feeders from 0.4 to 380 kV, at 50 to 130% of the highest load they can carry | No wrong voltages. In 56 cases powerlib found no solution although there is one, always with a voltage below 0.7 or above 2 pu |
| 800,000 random systems of linear equations, 320,000 of them against exact arithmetic | No wrong answer |
| 90 attempts of AI models at tasks with known answers | [All right](../mcp/evals/results/final.md) |

## Accuracy and time

The table shows the largest difference from pandapower in each grid, and how long powerlib and pandapower take.

| Grid | Buses | Voltage (pu) | Angle (degrees) | Power (MW, Mvar) | First (ms) | Repeated (ms) | pandapower (ms) |
|---|--:|--:|--:|--:|--:|--:|--:|
| dickert_lv | 3 | 6e-12 | 3e-10 | 3e-11 | 2.0 | 0.01 | 5.1 |
| case4gs | 4 | 1e-12 | 2e-11 | 3e-9 | 8.6 | 0.03 | 5.6 |
| case5 | 5 | 5e-13 | 2e-11 | 2e-9 | 8.7 | 0.03 | 5.6 |
| case6ww | 6 | 2e-13 | 2e-11 | 3e-10 | 2.2 | 0.02 | 5.5 |
| example_simple | 7 | 1e-12 | 8e-10 | 3e-9 | 9.0 | 0.03 | 7.3 |
| case9 | 9 | 4e-11 | 1e-9 | 3e-8 | 2.3 | 0.03 | 6.0 |
| cigre_hv | 13 | 1e-13 | 2e-11 | 1e-7 | 2.7 | 0.05 | 7.6 |
| case14 | 14 | 5e-10 | 5e-8 | 4e-7 | 3.0 | 0.05 | 7.0 |
| cigre_mv | 15 | 1e-14 | 4e-13 | 9e-13 | 2.7 | 0.05 | 7.0 |
| kerber_landnetz_freileitung_1 | 15 | 2e-11 | 2e-9 | 4e-11 | 2.6 | 0.04 | 5.8 |
| kerber_landnetz_kabel_1 | 18 | 1e-12 | 8e-11 | 2e-12 | 2.6 | 0.04 | 5.7 |
| case24_ieee_rts | 24 | 6e-11 | 3e-9 | 6e-8 | 11 | 0.15 | 7.3 |
| GBreducednetwork | 29 | 5e-15 | 9e-13 | 1e-9 | 11 | 0.30 | 6.9 |
| case30 | 30 | 9e-12 | 6e-10 | 8e-9 | 3.3 | 0.10 | 6.1 |
| case_ieee30 | 30 | 3e-10 | 2e-8 | 3e-7 | 10 | 0.15 | 7.0 |
| case33bw | 33 | 3e-9 | 1e-7 | 1e-7 | 3.0 | 0.09 | 5.0 |
| case39 | 39 | 6e-13 | 1e-10 | 3e-9 | 11 | 0.14 | 7.2 |
| cigre_lv | 44 | 8e-10 | 5e-8 | 2e-9 | 11 | 0.48 | 6.1 |
| case57 | 57 | 3e-9 | 2e-7 | 1e-7 | 12 | 0.26 | 7.9 |
| case89pegase | 89 | 5e-14 | 6e-13 | 2e-10 | 6.7 | 0.56 | 9.0 |
| kerber_dorfnetz | 116 | 2e-11 | 2e-9 | 7e-11 | 4.8 | 0.26 | 7.0 |
| case118 | 118 | 1e-10 | 2e-8 | 5e-7 | 12 | 0.45 | 8.0 |
| case145 | 145 | 9e-15 | 4e-13 | 1e-10 | 16 | 1.1 | 10 |
| mv_oberrhein | 179 | 2e-13 | 9e-12 | 2e-11 | 6.7 | 0.54 | 8.1 |
| iceland | 189 | 1e-12 | 1e-11 | 3e-10 | 14 | 0.80 | 9.7 |
| case_illinois200 | 200 | 1e-11 | 1e-9 | 1e-7 | 15 | 1.1 | 9.2 |
| kerber_vorstadtnetz_kabel_1 | 294 | 5e-14 | 5e-12 | 2e-13 | 8.1 | 0.70 | 7.4 |
| case300 | 300 | 1e-11 | 2e-9 | 2e-8 | 21 | 1.5 | 11 |
| case1354pegase | 1,354 | 4e-14 | 4e-12 | 5e-10 | 35 | 6.9 | 25 |
| case1888rte | 1,888 | 4e-13 | 1e-11 | 8e-10 | 70 | 25 | 35 |
| GBnetwork | 2,224 | 4e-12 | 9e-11 | 5e-9 | 44 | 12 | 37 |
| case2848rte | 2,848 | 7e-13 | 2e-11 | 2e-9 | 55 | 19 | 50 |
| case2869pegase | 2,869 | 4e-13 | 3e-11 | 3e-9 | 61 | 19 | 48 |
| case3120sp | 3,120 | 6e-13 | 2e-11 | 1e-9 | 65 | 24 | 54 |
| case6470rte | 6,470 | 3e-12 | 6e-11 | 4e-8 | 183 | 108 | 111 |
| case6495rte | 6,495 | 9e-13 | 3e-11 | 1e-9 | 206 | 124 | 126 |
| case6515rte | 6,515 | 8e-13 | 3e-11 | 2e-9 | 202 | 110 | 142 |
| case9241pegase | 9,241 | 5e-13 | 3e-11 | 6e-10 | 143 | 78 | 176 |

- **First** is the first calculation in a new process. **Repeated** is the middle one of at least 15 after that, and for pandapower the middle one of ten.
- The times include checking the input and calculating all results, but not reading a file.
- Measured one grid at a time on an Apple M5 Pro, with Node 24.10 and Python 3.12. pandapower ran without numba, an optional package that makes it faster on large grids.
- The three grids with 6,470 to 6,515 buses take longer than their size suggests, because the usual starting point leads nowhere there. powerlib then raises the load step by step from zero.
- pandapower 3.5.6 ignores the sign of a negative `i0_percent`, which its next version [fixes](https://github.com/e2nIEE/pandapower/issues/3110). The comparison uses pandapower with this one point corrected. It matters in 11 of these grids: case118, case145, case300, case1888rte, case2848rte, case3120sp, case6470rte, case6495rte, case6515rte, GBnetwork and GBreducednetwork. With unchanged pandapower, their voltages differ by up to 0.021 pu, in case300.
- With reactive limits, powerlib solves a grid several times over: 28 ms for case1354pegase, 0.6 s for case9241pegase, and 1 s for case3120sp, where 231 of 247 generators end up at a limit.

To repeat this, run `npm run bench`. For all grids, first run `.venv/bin/python more_grids.py` in `tools/reference`.

## What can still go wrong

- **Close to voltage collapse,** powerlib may not find a solution that just about exists. How much of the load a grid can carry is right to about one percentage point. In rare feeders, about 1 in 10,000 random ones, it is too low, because they could carry more with voltages below 0.7 pu.
- **With very long, heavily loaded lines,** such as hundreds of kilometres at 380 kV, the equations have more than one solution. powerlib checks for signs of a wrong one and then takes a closer look. In grids made to provoke this, it overlooked 1 wrong solution in 4,709.
- **Two things are only compared with pandapower:** transformers that turn the voltage by other angles than multiples of 30 degrees, and generators at their reactive limits. power-grid-model does not support the first, and in some grids leaves a generator at a limit that no longer applies.
- **The equations leave things out,** see [how equipment is modelled](modelling.md).
