# How powerlib is checked

powerlib should give the results that people already trust from other tools, and say so when a grid has no solution. This page shows how that is checked, how close the results are, how long they take, and what can still go wrong.

## How results are checked

Every run of the tests compares powerlib with four other sources:

- **pandapower 3.5.6:** 40 grids with 2 to 1,354 buses and 200 random ones with every kind of equipment, in every voltage, angle, power, current and loading. A voltage may differ by 1e-6 pu and an angle by 1e-4 degrees. Everything else may differ by 1e-6 or by a millionth of its value, whichever is larger. The admittance matrix has to match too. So do 145 outages, grids whose generators can no longer hold their voltage, and 17 small files with everything that powerlib converts. In 200 more random grids, taps move by themselves. Every one of them ends at the same position. Another 193 have loads that depend on the voltage, and 184 an SVC or a STATCOM. One mistake in pandapower is corrected for this, see [below](#accuracy-and-time).
- **power-grid-model 1.13:** 34 of these grids, with the circuits for transformers that it supports. This is a separate program with its own equations, so it would show a mistake that powerlib shares with pandapower. The same grids are compared once more with loads that depend on the voltage. No voltage differs by more than 4e-9 pu.
- **MATPOWER's own equations:** six small case files with everything that such a file can hold, and the power at both ends of each line and transformer.
- **The published solutions of the IEEE test cases** with 14, 30, 57 and 118 buses, built straight from the original files. They were calculated decades ago and have only three digits, so this is a coarse check. All voltages are within 0.0014 pu and 0.44 degrees, apart from [two misprints](../tests/reference/README.md#misprints-in-the-ieee-files), and the same generators reach their limits.

[Short circuits](modelling.md#short-circuits) are compared with three sources, also in every run:

- **The published example** of the standard, in IEC TR 60909-4. It has generators, motors, and transformers with three windings. All 48 currents come out right. So do the 42 of its wind farm, with three kinds of turbines.
- **pandapower 3.5.6:** 38 grids with four kinds of fault each, and 200 random ones, with made-up data for everything that feeds a fault. In 182 more, wind turbines without a full inverter do that too. No current may differ by more than a billionth of its value. Four points in pandapower are corrected for this, see [below](#short-circuits).
- **power-grid-model 1.13:** the current right after the fault in 36 of these grids. The corrections of the standard are worked in beforehand, because it leaves them out.

The tests also check what has to be true in any grid, without a reference:

- The power balance at every bus, generation equal to load plus losses, and the solver's derivatives against numerical ones.
- That the voltages are the ones a real grid would reach. The equations can have other solutions too. So almost 500 random feeders are compared with the voltages that follow when their load grows from zero in small steps.

Some checks take longer, or need data that is too large for this repository. They last ran on 29 and 30 December 2026:

| Check | Result |
|---|---|
| 20 more pandapower grids with up to 9,241 buses | All match, see the table below |
| 92 files from pandapower, saved by version 2.0 or newer | All give pandapower's results, with voltages within 7e-8 pu |
| 76 MATPOWER files with up to 13,659 buses | All give the results of MATPOWER's equations, with voltages within 3e-9 pu |
| 18 known grids with 24 to 9,241 buses and reactive limits | pandapower confirms all 16 solutions. The other two grids have none, in pandapower either |
| 5,057 random grids with every kind of equipment, with up to eight times their usual load | No wrong result. powerlib solves every grid that pandapower solves, and 158 more. In 873 the results differ, always for one of [the known reasons](modelling.md#where-powerlib-differs-from-pandapower) |
| Every combination of generator limits in these random grids, at several loads each | All 19,606 solutions found, none of them wrong |
| 4,000 calculations of random grids in power-grid-model, without what it does not support | The voltages agree in 3,940. In 5, power-grid-model ends at a solution that a real grid would not reach, and in 55 it finds none |
| 109,482 outages in these random grids, together and one by one | Same results |
| 3.4 million cases of random feeders from 0.4 to 380 kV, at 50 to 130% of the highest load they can carry. Half of them have loads that depend on the voltage | Two wrong solutions, see [below](#what-can-still-go-wrong). In 921 cases powerlib found no solution although there is one. In all but one of them, a voltage would have to go below 0.8 or above 1.5 pu |
| 800,000 random systems of linear equations, 320,000 of them against exact arithmetic | No wrong answer |
| 90 attempts of AI models at tasks with known answers | [All right](../mcp/evals/results/final.md) |
| 24 attempts of AI models at questions about grid files | [All right](../mcp/evals/results/files-2.md), after [21 of 22](../mcp/evals/results/files.md) in the first round |
| Short circuits in 58 of pandapower's example grids with up to 9,241 buses | All currents match, see [the table below](#short-circuits). In two more, buses with exactly 1 kV count [differently](modelling.md#in-short-circuits) |
| 2,000 more random grids with taps that move, with loads that depend on the voltage, and with SVCs or STATCOMs | Same results as in pandapower, apart from three grids. In two, pandapower ends at a solution that a real grid would not reach. In the third, a voltage is exactly at the edge of its band, and rounding decides whether the taps move |
| Short circuits in these grids, between phases, to earth and with wind turbines | All currents match pandapower's, within 1.1e-9 of their value. In six of the grids, pandapower finds none |
| 113 grid files, most of them without all data for short circuits | powerlib names exactly what is missing, compared with a separate script |
| 24 attempts of AI models at questions about short circuits | [All right](../mcp/evals/results/short-circuits.md) |

## Accuracy and time

The table shows the largest difference from pandapower in each grid, and how long powerlib and pandapower take.

| Grid | Buses | Voltage (pu) | Angle (degrees) | Power (MW, Mvar) | First (ms) | Repeated (ms) | pandapower (ms) |
|---|--:|--:|--:|--:|--:|--:|--:|
| dickert_lv | 3 | 6e-12 | 3e-10 | 3e-11 | 2.1 | 0.01 | 5.1 |
| case4gs | 4 | 1e-12 | 2e-11 | 3e-9 | 10 | 0.02 | 5.6 |
| case5 | 5 | 5e-13 | 2e-11 | 2e-9 | 8.2 | 0.02 | 5.6 |
| case6ww | 6 | 2e-13 | 2e-11 | 3e-10 | 2.2 | 0.02 | 5.5 |
| example_simple | 7 | 1e-12 | 8e-10 | 3e-9 | 9.5 | 0.03 | 7.3 |
| case9 | 9 | 4e-11 | 1e-9 | 3e-8 | 2.3 | 0.03 | 6.0 |
| cigre_hv | 13 | 1e-13 | 2e-11 | 1e-7 | 4.0 | 0.05 | 7.6 |
| case14 | 14 | 5e-10 | 5e-8 | 4e-7 | 2.8 | 0.05 | 7.0 |
| cigre_mv | 15 | 1e-14 | 4e-13 | 9e-13 | 3.0 | 0.05 | 7.0 |
| kerber_landnetz_freileitung_1 | 15 | 2e-11 | 2e-9 | 4e-11 | 2.9 | 0.04 | 5.8 |
| kerber_landnetz_kabel_1 | 18 | 1e-12 | 8e-11 | 2e-12 | 2.9 | 0.05 | 5.7 |
| case24_ieee_rts | 24 | 6e-11 | 3e-9 | 6e-8 | 10 | 0.15 | 7.3 |
| GBreducednetwork | 29 | 5e-15 | 9e-13 | 1e-9 | 11 | 0.30 | 6.9 |
| case30 | 30 | 9e-12 | 6e-10 | 8e-9 | 3.8 | 0.10 | 6.1 |
| case_ieee30 | 30 | 3e-10 | 2e-8 | 3e-7 | 10 | 0.14 | 7.0 |
| case33bw | 33 | 3e-9 | 1e-7 | 1e-7 | 3.0 | 0.09 | 5.0 |
| case39 | 39 | 6e-13 | 1e-10 | 3e-9 | 11 | 0.14 | 7.2 |
| cigre_lv | 44 | 8e-10 | 5e-8 | 2e-9 | 12 | 0.49 | 6.1 |
| case57 | 57 | 3e-9 | 2e-7 | 1e-7 | 12 | 0.26 | 7.9 |
| case89pegase | 89 | 5e-14 | 6e-13 | 2e-10 | 7.1 | 0.55 | 9.0 |
| kerber_dorfnetz | 116 | 2e-11 | 2e-9 | 7e-11 | 5.0 | 0.25 | 7.0 |
| case118 | 118 | 1e-10 | 2e-8 | 5e-7 | 14 | 0.42 | 8.0 |
| case145 | 145 | 9e-15 | 4e-13 | 1e-10 | 17 | 1.1 | 10 |
| mv_oberrhein | 179 | 2e-13 | 9e-12 | 2e-11 | 7.9 | 0.52 | 8.1 |
| iceland | 189 | 1e-12 | 1e-11 | 3e-10 | 14 | 0.79 | 9.7 |
| case_illinois200 | 200 | 1e-11 | 1e-9 | 1e-7 | 16 | 1.0 | 9.2 |
| kerber_vorstadtnetz_kabel_1 | 294 | 5e-14 | 5e-12 | 2e-13 | 7.4 | 0.63 | 7.4 |
| case300 | 300 | 1e-11 | 2e-9 | 2e-8 | 20 | 1.4 | 11 |
| case1354pegase | 1,354 | 4e-14 | 4e-12 | 5e-10 | 32 | 6.3 | 25 |
| case1888rte | 1,888 | 4e-13 | 2e-11 | 8e-10 | 69 | 22 | 35 |
| GBnetwork | 2,224 | 4e-12 | 9e-11 | 5e-9 | 45 | 11 | 37 |
| case2848rte | 2,848 | 7e-13 | 2e-11 | 2e-9 | 49 | 19 | 50 |
| case2869pegase | 2,869 | 4e-13 | 3e-11 | 3e-9 | 47 | 17 | 48 |
| case3120sp | 3,120 | 6e-13 | 2e-11 | 1e-9 | 58 | 23 | 54 |
| case6470rte | 6,470 | 3e-12 | 6e-11 | 4e-8 | 169 | 106 | 111 |
| case6495rte | 6,495 | 9e-13 | 3e-11 | 1e-9 | 195 | 124 | 126 |
| case6515rte | 6,515 | 8e-13 | 3e-11 | 2e-9 | 193 | 110 | 142 |
| case9241pegase | 9,241 | 5e-13 | 3e-11 | 6e-10 | 125 | 74 | 176 |

- **First** is the first calculation in a new process. **Repeated** is the middle one of at least 15 after that, and for pandapower the middle one of ten.
- The times include checking the input and calculating all results, but not reading a file.
- Measured one grid at a time on an Apple M5 Pro, with Node 24.10 and Python 3.12. pandapower ran without numba, an optional package that makes it faster on large grids.
- The three grids with 6,470 to 6,515 buses take longer than their size suggests, because the usual starting point leads nowhere there. powerlib then raises the load step by step from zero.
- pandapower 3.5.6 ignores the sign of a negative `i0_percent`, which its next version [fixes](https://github.com/e2nIEE/pandapower/issues/3110). The comparison uses pandapower with this one point corrected. It matters in 11 of these grids: case118, case145, case300, case1888rte, case2848rte, case3120sp, case6470rte, case6495rte, case6515rte, GBnetwork and GBreducednetwork. With unchanged pandapower, their voltages differ by up to 0.021 pu, in case300.
- With reactive limits, powerlib solves a grid several times over: 26 ms for case1354pegase, 0.6 s for case9241pegase, and 0.9 s for case3120sp, where 231 of 247 generators end up at a limit.

### Outages

`runOutages` starts each outage from the solved grid. This table compares that with calculating the same outage on its own, for every line and transformer and with reactive limits.

| Grid | Buses | Outages | Together (ms each) | Alone (ms each) | Compared | Largest difference (pu) |
|---|--:|--:|--:|--:|--:|--:|
| case118 | 118 | 186 | 0.5 | 1.1 | 10 | 1e-12 |
| case1354pegase | 1,354 | 1,991 | 4.1 | 22.2 | 77 | 3e-12 |
| case2869pegase | 2,869 | 4,582 | 13.0 | 83.0 | 24 | 9e-13 |
| case3120sp | 3,120 | 3,693 | 24.1 | 170.7 | 13 | 6e-12 |
| GBnetwork | 2,224 | 3,207 | 8.0 | 78.8 | 34 | 7e-12 |
| lv_schutterwald | 2,940 | 3,014 | 5.0 | 5.6 | 76 | 7e-9 |

- **Together** is the average time of an outage in `runOutages`, and **alone** that of `runPowerFlow` for the same grid.
- Each grid had 8 seconds, which is not enough for all outages in the larger ones. One in 20 was calculated both ways.

### Short circuits

This table compares `runShortCircuit` with pandapower in its example grids, with made-up data for everything that feeds a fault. The differences are shares of each current, and the largest ones of two calculations: the highest currents between three phases, and the lowest ones between two.

| Grid | Buses | Ik'' | ip | Ith | First (ms) | Repeated (ms) | pandapower (ms) |
|---|--:|--:|--:|--:|--:|--:|--:|
| 31 small grids | 3 to 89 | 1e-13 | 1e-13 | 1e-13 | 9.7 | 0.43 | 7.7 |
| kerber_dorfnetz | 116 | 1e-14 | 1e-14 | 1e-14 | 3.2 | 0.13 | 4.6 |
| case118 | 118 | 7e-15 | 8e-15 | 8e-15 | 3.6 | 0.17 | 8.2 |
| kb_extrem_dorfnetz | 118 | 7e-15 | 7e-15 | 7e-15 | 3.2 | 0.14 | 4.6 |
| case145 | 145 | 3e-14 | 3e-14 | 3e-14 | 13 | 0.51 | 20 |
| mv_oberrhein | 179 | 1e-13 | 1e-13 | 1e-13 | 5.4 | 0.65 | 9.6 |
| iceland | 189 | 4e-13 | 5e-13 | 4e-13 | 4.7 | 0.32 | 81 |
| case_illinois200 | 200 | 5e-14 | 5e-14 | 5e-14 | 5.8 | 0.34 | 94 |
| kb_extrem_dorfnetz_trafo | 236 | 3e-14 | 3e-14 | 3e-14 | 4.1 | 0.27 | 15 |
| kerber_vorstadtnetz_kabel_2 | 290 | 4e-14 | 4e-14 | 4e-14 | 5.2 | 0.33 | 24 |
| kb_extrem_vorstadtnetz_1 | 292 | 1e-13 | 1e-13 | 1e-13 | 5.0 | 0.33 | 25 |
| kb_extrem_vorstadtnetz_2 | 292 | 3e-14 | 3e-14 | 3e-14 | 5.1 | 0.34 | 24 |
| kerber_vorstadtnetz_kabel_1 | 294 | 3e-14 | 3e-14 | 3e-14 | 5.3 | 0.34 | 25 |
| case300 | 300 | 8e-14 | 9e-14 | 8e-14 | 13 | 0.63 | 259 |
| kb_extrem_vorstadtnetz_trafo_1 | 384 | 1e-13 | 1e-13 | 1e-13 | 5.0 | 0.45 | 49 |
| kb_extrem_vorstadtnetz_trafo_2 | 386 | 3e-14 | 3e-14 | 3e-14 | 5.0 | 0.46 | 49 |
| ieee_european_lv_asymmetric | 907 | 2e-12 | 2e-12 | 2e-12 | 20 | 6.5 | 481 |
| case1354pegase | 1,354 | 9e-14 | 8e-14 | 1e-13 | 15 | 3.6 | 16,464 |
| case1888rte | 1,888 | 3e-13 | 3e-13 | 3e-13 | 27 | 6.3 | 4,396 |
| GBnetwork | 2,224 | 2e-12 | 2e-12 | 2e-12 | 21 | 6.2 | 7,328 |
| case2848rte | 2,848 | 3e-13 | 3e-13 | 3e-13 | 40 | 17 | 11,234 |
| case2869pegase | 2,869 | 6e-14 | 8e-14 | 6e-14 | 34 | 16 | 12,936 |
| lv_schutterwald | 2,940 | 1e-13 | 1e-13 | 1e-13 | 17 | 4.4 | 791 |
| case3120sp | 3,120 | 4e-13 | 4e-13 | 4e-13 | 28 | 10 | 14,340 |
| case6470rte | 6,470 | 5e-13 | 4e-13 | 4e-13 | 103 | 72 | 60,422 |
| case6495rte | 6,495 | 7e-13 | 6e-13 | 6e-13 | 98 | 64 | 62,020 |
| case6515rte | 6,515 | 7e-13 | 7e-13 | 7e-13 | 99 | 60 | 63,711 |
| case9241pegase | 9,241 | 3e-13 | 3e-13 | 3e-13 | 148 | 111 | 121,364 |

- The times are for the highest currents at all buses, measured as above. In larger grids, pandapower ran fewer than ten times, and only once where it takes more than ten seconds. The first row has the longest times of its grids.
- pandapower starts over for each generator with a transformer of its own. The made-up data has ten of them in most of the larger grids. Without them, pandapower takes about a tenth of the time: 11 s for case9241pegase in place of 121 s.
- With its option `inverse_y=False`, which it calls an experiment, pandapower takes 77 s for case9241pegase, and 1.5 s for case1354pegase. That grid takes so long otherwise because pandapower makes no use of the zeros in its equations there.
- The comparison uses pandapower with four points corrected: the rating of transformers that have none, the peak next to negative resistances, the heat, and currents of inverters. [The list of differences](modelling.md#in-short-circuits) explains them. With unchanged pandapower, 28 of the 58 grids match. The other 30 have at least one of these points, and some of their currents are many times too high.

To repeat these tables and the comparison of files, run `npm run bench`. For all grids, first run `.venv/bin/python more_grids.py`, `files.py more` and `files.py times` in `tools/reference`. [Another page](../tests/files/README.md) says where the other files come from.

## What can still go wrong

- **Close to voltage collapse,** powerlib may not find a solution that just about exists. How much of the load a grid can carry is right to about one percentage point. In 1 of 17,000 random feeders it is further off, and with loads that depend on the voltage in 1 of 1,000. It was always too low then. The grid could carry more, but nearly always only with voltages below 0.7 or above 1.5 pu.
- **With very long, heavily loaded lines,** such as hundreds of kilometres at 380 kV, the equations have more than one solution. powerlib checks for signs of a wrong one and then takes a closer look. In grids made to provoke this, it noticed all 3,312 wrong solutions.
- **Just above the highest load,** there can be another solution that no real grid reaches. In 3.4 million random cases, powerlib returned such a solution twice: on 0.4 kV cables that carry 8 to 38 times the current they are made for. It warned that these loads and voltages are unlikely.
- **Some things are only compared with pandapower,** because power-grid-model does not support them: transformers that turn the voltage by other angles than multiples of 30 degrees, and three windings with the T circuit or a tap changer at the star point. The same goes for generators at their reactive limits, because power-grid-model leaves some at a limit that no longer applies.
- **Short circuits depend on data that many grids do not have.** powerlib asks for what matters most, and assumes usual values for the rest. The answer lists them, and some matter: with cables at 160 °C in place of 80 °C, the lowest current is up to 20% lower.
- **Faults to earth depend on data that is often missing.** For low-voltage cables, powerlib then assumes a fourth conductor as thick as the others. In a published 400 V example, this gives 2% to 22% less current than the real values, which is on the safe side for fuses. Behind older cables with a thinner fourth conductor, the current can be lower than powerlib says, so they need their own values.
- **Some parts of short circuits have fewer checks.** power-grid-model has no peak and no heat, and leaves out inverters. If several kinds of sources share a bus, pandapower mixes them up, so only examples worked out by hand check that.
- **The equations leave things out,** see [how equipment is modelled](modelling.md).
