# How powerlib is checked

powerlib should give the results that people already trust from other tools, and say so when a grid has no solution. This page shows how that is checked, how close the results are, how long they take, and what can still go wrong.

## How results are checked

Every run of the tests compares powerlib with four other sources:

- **pandapower 3.5.6:** 40 grids with 2 to 1,354 buses and 200 random ones with every kind of equipment, in every voltage, angle, power, current and loading. A voltage may differ by 1e-6 pu and an angle by 1e-4 degrees. Everything else may differ by 1e-6 or by a millionth of its value, whichever is larger. The admittance matrix has to match too. So do 145 outages, grids whose generators can no longer hold their voltage, and 18 small files with everything that powerlib converts. In 200 more random grids, taps move by themselves. Every one of them ends at the same position. Another 193 have loads that depend on the voltage, 191 have inverters that react to the voltage or to their own power, and 184 an SVC or a STATCOM. One mistake in pandapower is corrected for this, see [below](#accuracy-and-time).
- **power-grid-model 1.13:** 34 of these grids, with the circuits for transformers that it supports. This is a separate program with its own equations, so it would show a mistake that powerlib shares with pandapower. The same grids are compared once more with loads that depend on the voltage. No voltage differs by more than 4e-9 pu.
- **MATPOWER's own equations:** six small case files with everything that such a file can hold, and the power at both ends of each line and transformer.
- **The published solutions of the IEEE test cases** with 14, 30, 57 and 118 buses, built straight from the original files. They were calculated decades ago and have only three digits, so this is a coarse check. All voltages are within 0.0014 pu and 0.44 degrees, apart from [two misprints](../tests/reference/README.md#misprints-in-the-ieee-files), and the same generators reach their limits.

[Equipment on a single phase](modelling.md#equipment-on-a-single-phase) is compared in every run too. The voltage, the power and the current of each phase have to match, and how uneven they are:

- **power-grid-model 1.13:** a village with 116 buses, the IEEE's test grid for low voltage in Europe with 907 buses, and 200 random grids with every kind of equipment. No voltage differs by more than 1e-9 pu.
- **pandapower 3.5.6:** the same two grids, and the 102 random ones whose equipment it supports here. It is set to be more precise than usual, and no voltage differs by more than 5e-8 pu. It also confirms the current in the neutral, and a file with another power on each phase.
- **PowerFactory,** a commercial program: 264 voltages, currents and powers in four small grids with another load on each phase. No voltage differs by more than 4e-6 pu, and pandapower comes no closer. The numbers are those in pandapower's own tests.
- **All four wires on their own:** a street with another neutral in every cable. The other programs only know r0 and x0, and not how thick a neutral is.
- **Unknown phases:** in 40 of the random grids, two draws each are compared with a calculation of every moment. So are the draws of a weak street over four weeks, with inverters that go by the voltage.

[Calculations over time](modelling.md#over-time) also have such comparisons:

- **pandapower 3.5.6:** 1,500 quarter hours in each of ten cases, among them taps that move by themselves, generators at their limits, and heaters. Another 1,000 are in the village with equipment on a single phase.
- **power-grid-model 1.13:** this village and three more grids with all 35,040 quarter hours of a year.
- **What pandapower itself calculates over time,** for two files that have the values inside.
- **powerlib without time:** in 40 grids, six of them also with reactive limits, every moment has the same results as when it is calculated alone.
- **The sources of the built-in year:** samples of all its values, and the energy of each month.

Hours above and below a limit, the highest and lowest values and when they come up, energy, losses, and every move of a tap have to match.

So does what [batteries](modelling.md#batteries) do over a year:

- **A second calculation in Python,** written separately and in another way. Nine made-up homes have 13 batteries, with every way to charge. Each has to take in and give back the same energy on every day, and have the same power at every 97th quarter hour.
- **pandapower 3.5.6 and power-grid-model 1.13:** the village with batteries at two thirds of its homes, once spread evenly and once on single phases. pandapower calculates every 97th quarter hour of the year, and power-grid-model all of them. No voltage differs by more than 1e-9 pu.

And so does what [limits on feed-in](modelling.md#limits-on-feed-in) hold back over a year:

- **A second calculation in Python,** which starts at the meter of each home and takes off the roofs what is too much there. 13 made-up homes have 15 roofs with a limit, some of them several, and 5 batteries. Each roof has to lose the same energy on every day, for the same number of hours, and have the same power at every 97th quarter hour.
- **pandapower 3.5.6 and power-grid-model 1.13:** the same village with batteries, and limits from 0 to 70% at 49 of its 57 roofs, once spread evenly and once on single phases. pandapower knows no such limit. So a rule there turns each roof down until pandapower's own results say that the home feeds in no more than it may. No voltage differs by more than 6e-10 pu.

[Short circuits](modelling.md#short-circuits) are compared with four sources, also in every run:

- **The published examples** of the standard, in IEC TR 60909-4. The largest has generators, motors, and transformers with three windings. All of its 68 currents come out right, 20 of them to earth. So do the 6 to earth in the 400 V grid, and the 42 in the wind farm, with three kinds of turbines.
- **pandapower 3.5.6:** the highest and lowest currents in 38 grids, between three phases, between two, and from one to earth, and some of these in 200 random grids. All data that only short circuits need is made up. In 182 more, wind turbines without a full inverter feed the fault too. No current may differ by more than a billionth of its value. Some points in pandapower are corrected for this, see [below](#short-circuits).
- **power-grid-model 1.13:** the current right after the fault in 36 of these grids, and in 33 of them also for one and two phases to earth. The corrections of the standard are worked in beforehand, because it leaves them out. It leaves out inverters as well. So in a 20 kV grid with 153 solar plants and no earthed star point, one phase is connected to earth in an ordinary power flow, at each of 177 buses. With the same voltage before the fault, the plants change this current by less than 0.02%. powerlib's currents are within 0.1% of these.
- **PowerFactory,** a commercial program: 96 currents from one phase to earth, for 21 ways to connect the windings of a transformer. The numbers are those in pandapower's own tests.

The tests also check what has to be true in any grid, without a reference:

- The power balance at every bus, generation equal to load plus losses, and the solver's derivatives against numerical ones.
- That the voltages are the ones a real grid would reach. The equations can have other solutions too. So almost 500 random feeders are compared with the voltages that follow when their load grows from zero in small steps.

Some checks take longer, or need data that is too large for this repository. They last ran between 29 December 2026 and 2 January 2027:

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
| Short circuits in 58 of pandapower's example grids with up to 9,241 buses, between phases and to earth | All currents match, see [the tables below](#short-circuits). In two more, buses with exactly 1 kV count [differently](modelling.md#in-short-circuits) |
| 2,000 more random grids with taps that move, with loads that depend on the voltage, and with SVCs or STATCOMs | Same results as in pandapower, apart from three grids. In two, pandapower ends at a solution that a real grid would not reach. In the third, a voltage is exactly at the edge of its band, and rounding decides whether the taps move |
| Short circuits in these grids, between phases, to earth and with wind turbines | All currents match pandapower's, within 1.1e-9 of their value. In six of the grids, pandapower finds none |
| 113 grid files, most of them without all data for short circuits | powerlib names exactly what is missing, compared with a separate script |
| 24 attempts of AI models at questions about short circuits | [All right](../mcp/evals/results/short-circuits.md) |
| A year of a village with solar inverters that react to the voltage or to their own power, 1,236 moments of it in pandapower | Same results, with voltages within 1.1e-8 pu, and always on the same side of 100% loading |
| 5,694 calculations of grids without limits on feed-in, once with version 0.7.0 and once with this one: power flows, outages, short circuits, single phases, and grids over time | In 5,693 of them, not one digit has changed. The other one is a village on unknown phases with inverters that react to the voltage, which powerlib [calculates in another way](#unknown-phases) now. No value there differs by more than 0.000003 percentage points |
| 759 calls that AI models made in earlier tests, sent to version 0.7.0 and to this one | 757 answers are the same letter by letter. Version 0.7.0 refused the other two, because they wanted to turn all roofs in another direction at once. This one answers them |
| Batteries at 26 measured homes, in 3.6 million quarter hours | Same power as in the second calculation, see [below](#batteries). On 18,980 days with "solar peak", a linear program looked for a better way to charge, and found none |
| The energy of the built-in year | Load, solar and wind of Germany are within 1.5% of what its grid regulator [published](https://www.bundesnetzagentur.de/SharedDocs/Pressemitteilungen/DE/2021/20210102_smard.html), before it revised its data. The three solar plants feed in 3 to 11% less than the [sunshine of their place](https://power.larc.nasa.gov) would give without any losses |
| 24 attempts of AI models at questions about version 0.4 | [23 right](../mcp/evals/results/version-0.4.md). In the other one, the question was not clear, and a part of the answer stayed open |
| 24 attempts of AI models, most of them at questions about a day or a year | [22 right](../mcp/evals/results/over-time.md). One model used the solar power of all of Germany for a single roof, which powerlib warns about now. Another one calculated with a hotter cable, because the question was not clear |
| 24 attempts of AI models, most of them at questions about equipment on a single phase | [All right](../mcp/evals/results/single-phase.md) |
| 24 attempts of AI models, most of them at questions about batteries | [23 right](../mcp/evals/results/batteries.md). One model gave homes a thousandth of the energy they need, which powerlib warns about now |
| 17 attempts of AI models, most of them at questions about limits on feed-in | [All right](../mcp/evals/results/feed-in.md). In Claude Code, only one of three conversations used powerlib at first, because its introduction did not say that it can calculate a whole year. Now it does, and all of the next three used it |

## Accuracy and time

The table shows the largest difference from pandapower in each grid, and how long powerlib and pandapower take.

| Grid | Buses | Voltage (pu) | Angle (degrees) | Power (MW, Mvar) | First (ms) | Repeated (ms) | pandapower (ms) |
|---|--:|--:|--:|--:|--:|--:|--:|
| dickert_lv | 3 | 6e-12 | 3e-10 | 3e-11 | 2.8 | 0.01 | 5.1 |
| case4gs | 4 | 1e-12 | 2e-11 | 3e-9 | 9.1 | 0.03 | 5.6 |
| case5 | 5 | 5e-13 | 2e-11 | 2e-9 | 9.4 | 0.03 | 5.6 |
| case6ww | 6 | 2e-13 | 2e-11 | 3e-10 | 2.8 | 0.03 | 5.5 |
| example_simple | 7 | 1e-12 | 8e-10 | 3e-9 | 9.6 | 0.03 | 7.3 |
| case9 | 9 | 4e-11 | 1e-9 | 3e-8 | 2.8 | 0.04 | 6.0 |
| cigre_hv | 13 | 1e-13 | 2e-11 | 1e-7 | 3.6 | 0.06 | 7.6 |
| case14 | 14 | 5e-10 | 5e-8 | 4e-7 | 3.6 | 0.06 | 7.0 |
| cigre_mv | 15 | 1e-14 | 4e-13 | 9e-13 | 3.5 | 0.06 | 7.0 |
| kerber_landnetz_freileitung_1 | 15 | 2e-11 | 2e-9 | 4e-11 | 3.4 | 0.05 | 5.8 |
| kerber_landnetz_kabel_1 | 18 | 1e-12 | 8e-11 | 2e-12 | 3.6 | 0.06 | 5.7 |
| case24_ieee_rts | 24 | 6e-11 | 3e-9 | 6e-8 | 11 | 0.17 | 7.3 |
| GBreducednetwork | 29 | 5e-15 | 9e-13 | 1e-9 | 13 | 0.32 | 6.9 |
| case30 | 30 | 9e-12 | 6e-10 | 8e-9 | 4.0 | 0.11 | 6.1 |
| case_ieee30 | 30 | 3e-10 | 2e-8 | 3e-7 | 12 | 0.16 | 7.0 |
| case33bw | 33 | 3e-9 | 1e-7 | 1e-7 | 3.6 | 0.10 | 5.0 |
| case39 | 39 | 6e-13 | 1e-10 | 3e-9 | 11 | 0.16 | 7.2 |
| cigre_lv | 44 | 8e-10 | 5e-8 | 2e-9 | 11 | 0.49 | 6.1 |
| case57 | 57 | 3e-9 | 2e-7 | 1e-7 | 13 | 0.30 | 7.9 |
| case89pegase | 89 | 5e-14 | 6e-13 | 2e-10 | 8.5 | 0.59 | 9.0 |
| kerber_dorfnetz | 116 | 2e-11 | 2e-9 | 7e-11 | 7.2 | 0.29 | 7.0 |
| case118 | 118 | 1e-10 | 2e-8 | 5e-7 | 14 | 0.49 | 8.0 |
| case145 | 145 | 9e-15 | 4e-13 | 1e-10 | 18 | 1.1 | 10 |
| mv_oberrhein | 179 | 2e-13 | 9e-12 | 2e-11 | 7.7 | 0.60 | 8.1 |
| iceland | 189 | 1e-12 | 1e-11 | 3e-10 | 16 | 0.88 | 9.7 |
| case_illinois200 | 200 | 1e-11 | 1e-9 | 1e-7 | 16 | 1.2 | 9.2 |
| kerber_vorstadtnetz_kabel_1 | 294 | 5e-14 | 5e-12 | 2e-13 | 9.7 | 0.73 | 7.4 |
| case300 | 300 | 1e-11 | 2e-9 | 2e-8 | 23 | 1.6 | 11 |
| case1354pegase | 1,354 | 4e-14 | 4e-12 | 5e-10 | 35 | 6.9 | 25 |
| case1888rte | 1,888 | 4e-13 | 2e-11 | 8e-10 | 63 | 22 | 35 |
| GBnetwork | 2,224 | 4e-12 | 9e-11 | 5e-9 | 45 | 14 | 37 |
| case2848rte | 2,848 | 7e-13 | 2e-11 | 2e-9 | 54 | 20 | 50 |
| case2869pegase | 2,869 | 4e-13 | 3e-11 | 3e-9 | 50 | 19 | 48 |
| case3120sp | 3,120 | 6e-13 | 2e-11 | 1e-9 | 64 | 24 | 54 |
| case6470rte | 6,470 | 3e-12 | 6e-11 | 4e-8 | 600 | 510 | 111 |
| case6495rte | 6,495 | 8e-13 | 1e-11 | 1e-9 | 602 | 512 | 126 |
| case6515rte | 6,515 | 5e-13 | 1e-11 | 8e-10 | 644 | 576 | 142 |
| case9241pegase | 9,241 | 5e-13 | 3e-11 | 6e-10 | 137 | 78 | 176 |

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
| case118 | 118 | 186 | 0.6 | 1.3 | 10 | 1e-12 |
| case1354pegase | 1,354 | 1,991 | 4.6 | 23.6 | 70 | 3e-12 |
| case2869pegase | 2,869 | 4,582 | 13.8 | 84.3 | 23 | 3e-13 |
| case3120sp | 3,120 | 3,693 | 25.9 | 182.2 | 12 | 6e-12 |
| GBnetwork | 2,224 | 3,207 | 8.2 | 82.1 | 33 | 7e-12 |
| lv_schutterwald | 2,940 | 3,014 | 5.4 | 6.1 | 70 | 7e-9 |

- **Together** is the average time of an outage in `runOutages`, and **alone** that of `runPowerFlow` for the same grid.
- Each grid had 8 seconds, which is not enough for all outages in the larger ones. One in 20 was calculated both ways.

### Over time

`runTimeSeries` starts each moment from the one before. This table compares that with calculating the same moments on their own, for a year in steps of 15 minutes. All loads and generators follow made-up values, and generators stop at their reactive limits.

| Grid | Buses | Moments | Year (s) | Each (ms) | Alone (ms) | Compared | Largest difference (pu) |
|---|--:|--:|--:|--:|--:|--:|--:|
| cigre_mv | 15 | 35,040 | 0.2 | 0.006 | 0.1 | 40 | 4e-10 |
| cigre_lv | 44 | 35,040 | 0.5 | 0.013 | 0.2 | 40 | 1e-8 |
| mv_oberrhein | 179 | 35,040 | 2.0 | 0.056 | 0.6 | 40 | 2e-10 |
| case118 | 118 | 35,040 | 1.8 | 0.051 | 1.3 | 40 | 5e-12 |
| case1354pegase | 1,354 | 7,303 | 12.8 | 1.759 | 20.8 | 40 | 6e-12 |
| lv_schutterwald | 2,940 | 35,040 | 26.2 | 0.749 | 7.0 | 40 | 2e-8 |

- Each grid had 30 seconds, as in AI apps. A whole year of case1354pegase would take about a minute, so powerlib went on with one quarter hour in five, and said so.
- **Other programs:** for a year of a grid with 44 to 179 buses, pandapower would take about 6 minutes, or 1.4 to 2 minutes in its fast mode without losses. That is worked out from 1,500 quarter hours. power-grid-model took 0.2 to 2.2 seconds for grids with 15 to 179 buses on one core of the processor, and about a tenth of that on all of them.

### Equipment on a single phase

This table compares the voltages of each phase with pandapower and power-grid-model. In the village, homes use all three phases, and each charger and solar roof a single one. In ieee_european_lv, every load is on the phase that the IEEE gives it. In the other grids, chance has picked the phase of each load.

| Grid | Buses | pandapower (pu) | power-grid-model (pu) | Neutral (A) | First (ms) | Repeated (ms) | pandapower (ms) | power-grid-model (ms) |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| 10 small grids | 3 to 56 | 9e-10 | 2e-11 | 1e-6 | 21 | 1.3 | 38 | 0.13 |
| village | 116 | 3e-12 | 5e-12 | 6e-9 | 18 | 1.8 | 25 | 0.19 |
| kb_extrem_dorfnetz | 118 | 2e-10 | 2e-13 | 1e-7 | 17 | 1.8 | 28 | 0.22 |
| kb_extrem_dorfnetz_trafo | 236 | 5e-11 | 2e-13 | 7e-8 | 22 | 3.4 | 31 | 0.43 |
| kerber_vorstadtnetz_kabel_2 | 290 | 1e-12 | 1e-13 | 2e-9 | 24 | 4.2 | 26 | 0.36 |
| kb_extrem_vorstadtnetz_1 | 292 | 2e-11 | 2e-11 | 3e-8 | 24 | 4.3 | 29 | 0.41 |
| kb_extrem_vorstadtnetz_2 | 292 | 1e-10 | 2e-12 | 2e-7 | 23 | 4.3 | 26 | 0.39 |
| kerber_vorstadtnetz_kabel_1 | 294 | 4e-12 | 3e-13 | 9e-9 | 24 | 4.3 | 26 | 0.39 |
| kb_extrem_vorstadtnetz_trafo_1 | 384 | 3e-11 | 5e-13 | 6e-8 | 26 | 5.8 | 29 | 0.49 |
| kb_extrem_vorstadtnetz_trafo_2 | 386 | 1e-10 | 1e-12 | 1e-7 | 27 | 5.9 | 32 | 0.50 |
| ieee_european_lv | 907 | 3e-10 | 3e-10 | 1e-7 | 53 | 21 | 33 | 1.1 |
| lv_schutterwald | 2,940 | 5e-12 | 1e-12 | 6e-9 | 100 | 55 | 204 | 3.6 |

- **The columns in pu** have the largest difference of any voltage from that program. **Neutral** has the largest one of any current in a neutral, from pandapower. All angles are within 3e-8 degrees of pandapower's, and power is within 2e-10 MW or Mvar.
- The times are measured as above. power-grid-model is written in C++ and made for speed, so it is 8 to 20 times as fast.
- pandapower's external grids hold their voltage here, and its transformers have no core, as in powerlib. [Without that](modelling.md#where-powerlib-differs-from-pandapower), voltages differ by up to 0.0006 pu.
- The grids with loads picked by chance have half of their usual load, because some of them would collapse with more.

### Unknown phases

`runUnknownPhases` estimates every quarter hour of a year, and only calculates those that can be the worst ones. This table compares 40 draws with calculating every quarter hour. Each load of the grid is a home with 4.6 kW of solar, and every second home has a charger with 3.7 kW. With batteries, each of these also has one with 6 to 14 kWh, and every third battery is on a phase of its own. With 60%, no roof may feed in more than that share of its size, and all homes and roofs are different, from 70 to 130% of these sizes.

| Grid | Buses | 100 draws of a year (s) | Compared | Different | Voltage (pu) | Percent |
|---|--:|--:|--:|--:|--:|--:|
| cigre_lv | 44 | 0.7 | 200 | 0 | 2e-9 | 3e-7 |
| village | 116 | 1.5 | 200 | 0 | 3e-9 | 9e-7 |
| village, Q(V) | 116 | 8.1 | 200 | 0 | 2e-9 | 1e-6 |
| ieee_european_lv | 907 | 6.3 | 200 | 0 | 7e-9 | 2e-6 |
| ieee_european_lv, Q(V) | 907 | 30.8 | 200 | 0 | 3e-9 | 1e-6 |
| cigre_lv, batteries | 44 | 1.4 | 200 | 0 | 2e-9 | 2e-7 |
| village, batteries | 116 | 4.1 | 200 | 0 | 2e-9 | 5e-7 |
| village, Q(V), batteries | 116 | 18.8 | 200 | 0 | 1e-9 | 6e-7 |
| ieee_european_lv, batteries | 907 | 8.3 | 200 | 0 | 4e-9 | 5e-7 |
| ieee_european_lv, Q(V), batteries | 907 | 44.7 | 200 | 0 | 3e-9 | 9e-7 |
| cigre_lv, 60% | 44 | 1.9 | 200 | 0 | 3e-9 | 3e-7 |
| village, 60% | 116 | 4.1 | 200 | 0 | 3e-9 | 6e-7 |
| village, Q(V), 60% | 116 | 11.8 | 200 | 0 | 3e-9 | 7e-7 |
| ieee_european_lv, 60% | 907 | 12.4 | 200 | 0 | 4e-9 | 2e-6 |
| ieee_european_lv, Q(V), 60% | 907 | 52.1 | 200 | 0 | 1e-9 | 5e-7 |
| cigre_lv, 60%, batteries | 44 | 3.5 | 200 | 0 | 2e-9 | 3e-7 |
| village, 60%, batteries | 116 | 10.9 | 200 | 0 | 2e-9 | 9e-7 |
| village, Q(V), 60%, batteries | 116 | 27.3 | 200 | 0 | 1e-9 | 8e-7 |
| ieee_european_lv, 60%, batteries | 907 | 16.6 | 200 | 0 | 3e-9 | 1e-6 |
| ieee_european_lv, Q(V), 60%, batteries | 907 | 84.6 | 200 | 0 | 1e-9 | 5e-7 |

- **Compared** are the lowest and highest voltage, the busiest line and transformer, and the highest unevenness of each draw. The last two columns have the largest differences, for voltages and for the others. In ieee_european_lv, one week was compared.
- With Q(V), all solar inverters react to the voltage. Each draw then also calculates a few [typical moments](modelling.md#phases-that-nobody-knows), and that takes longer.
- **In 200 random grids** with random values, once without and once with batteries, 15 of 59,400 values differ, by at most 0.0002 pu or 0.09 percentage points.
- **In 2,550 random weak streets** with inverters that react to the voltage, 3 of 88,620 values differ, by at most 0.005 pu or 0.03 percentage points. In 620 more, these inverters are up to three times as large as their panels, or only react in one direction, and homes draw reactive power. There, 1 of 8,795 values differs, by 0.003 pu.
- **In 650 random weak streets without such inverters,** 103 of 31,545 values differ. Nearly all of them are where a voltage is far too low or too high anyway, and there they can be off by 0.14 pu. Where voltages and loadings are fine, 2 values differ, by at most 0.001 pu. powerlib named everything that is beyond its limit in all but 4 of the 6,500 draws. In two of these, it missed that the phases are also more than 2% uneven, and in the other two that the voltage collapses for a few hours, next to voltages of 0.5 and 1.8 pu.

### Batteries

This table compares what batteries do with a second calculation in Python, in every quarter hour of a year. The homes are the 26 measured ones behind the [built-in year](modelling.md#the-built-in-year), each with a measured roof.

| Battery | Homes | Quarter hours | Largest difference (W) |
|---|--:|--:|--:|
| 10 kWh, 5 kW, 90%, own solar | 26 | 911,040 | 9e-11 |
| 10 kWh, 5 kW, 90%, solar peak | 26 | 911,040 | 6e-11 |
| 10 kWh, 5 kW, 90%, 00:00-05:00 | 26 | 911,040 | 9e-11 |
| 7.7 kWh, 3.7 kW, 85%, solar peak | 26 | 911,040 | 3e-11 |

With "solar peak", no other way to charge lowers the highest power that a home feeds into the grid on any of these days, or only by less than 0.00001 W.

### Limits on feed-in

This table compares what limits hold back with a second calculation in Python, in every quarter hour of a year. The homes are the same 26, with roofs of 4.6, 7.3 and 10 kW that face south.

| Limit | Battery | Homes | Quarter hours | Lost by each (kWh) | Largest difference of energy (Wh) | Of power (W) |
|--:|---|--:|--:|--:|--:|--:|
| 60% | none | 26 | 911,040 | 105 to 835 | 4e-9 | 4e-12 |
| 50% | none | 26 | 911,040 | 291 to 1,596 | 4e-9 | 3e-12 |
| 60% | 10 kWh, own solar | 26 | 911,040 | 66 to 834 | 4e-9 | 5e-11 |
| 60% | 10 kWh, solar peak | 26 | 911,040 | 0 to 635 | 3e-9 | 4e-11 |

### Short circuits

This table compares `runShortCircuit` with pandapower in its example grids, with made-up data for everything that feeds a fault. The differences are shares of each current, and the largest ones of two calculations: the highest currents between three phases, and the lowest ones between two.

| Grid | Buses | Ik'' | ip | Ith | First (ms) | Repeated (ms) | pandapower (ms) |
|---|--:|--:|--:|--:|--:|--:|--:|
| 31 small grids | 3 to 89 | 1e-13 | 1e-13 | 1e-13 | 10 | 0.44 | 7.7 |
| kerber_dorfnetz | 116 | 9e-15 | 1e-14 | 1e-14 | 3.1 | 0.15 | 4.6 |
| case118 | 118 | 7e-15 | 8e-15 | 8e-15 | 3.9 | 0.19 | 8.2 |
| kb_extrem_dorfnetz | 118 | 7e-15 | 8e-15 | 7e-15 | 3.2 | 0.15 | 4.6 |
| case145 | 145 | 3e-14 | 3e-14 | 3e-14 | 13 | 0.57 | 20 |
| mv_oberrhein | 179 | 1e-13 | 1e-13 | 1e-13 | 5.5 | 0.61 | 9.6 |
| iceland | 189 | 4e-13 | 5e-13 | 4e-13 | 4.8 | 0.35 | 81 |
| case_illinois200 | 200 | 5e-14 | 5e-14 | 5e-14 | 5.4 | 0.37 | 94 |
| kb_extrem_dorfnetz_trafo | 236 | 3e-14 | 3e-14 | 3e-14 | 4.2 | 0.29 | 15 |
| kerber_vorstadtnetz_kabel_2 | 290 | 4e-14 | 4e-14 | 4e-14 | 4.9 | 0.35 | 24 |
| kb_extrem_vorstadtnetz_1 | 292 | 1e-13 | 1e-13 | 1e-13 | 4.8 | 0.35 | 25 |
| kb_extrem_vorstadtnetz_2 | 292 | 3e-14 | 3e-14 | 3e-14 | 4.7 | 0.36 | 24 |
| kerber_vorstadtnetz_kabel_1 | 294 | 3e-14 | 3e-14 | 3e-14 | 4.8 | 0.36 | 25 |
| case300 | 300 | 8e-14 | 9e-14 | 8e-14 | 13 | 0.64 | 259 |
| kb_extrem_vorstadtnetz_trafo_1 | 384 | 1e-13 | 1e-13 | 1e-13 | 4.9 | 0.47 | 49 |
| kb_extrem_vorstadtnetz_trafo_2 | 386 | 3e-14 | 3e-14 | 3e-14 | 4.9 | 0.49 | 49 |
| ieee_european_lv_asymmetric | 907 | 2e-12 | 2e-12 | 2e-12 | 20 | 6.8 | 481 |
| case1354pegase | 1,354 | 9e-14 | 8e-14 | 1e-13 | 16 | 4.2 | 16,464 |
| case1888rte | 1,888 | 3e-13 | 3e-13 | 3e-13 | 30 | 7.2 | 4,396 |
| GBnetwork | 2,224 | 2e-12 | 2e-12 | 2e-12 | 24 | 7.0 | 7,328 |
| case2848rte | 2,848 | 3e-13 | 3e-13 | 3e-13 | 47 | 17 | 11,234 |
| case2869pegase | 2,869 | 6e-14 | 8e-14 | 6e-14 | 34 | 16 | 12,936 |
| lv_schutterwald | 2,940 | 1e-13 | 1e-13 | 1e-13 | 19 | 4.4 | 791 |
| case3120sp | 3,120 | 4e-13 | 4e-13 | 4e-13 | 30 | 10 | 14,340 |
| case6470rte | 6,470 | 5e-13 | 4e-13 | 4e-13 | 105 | 72 | 60,422 |
| case6495rte | 6,495 | 7e-13 | 6e-13 | 6e-13 | 100 | 64 | 62,020 |
| case6515rte | 6,515 | 7e-13 | 7e-13 | 7e-13 | 97 | 62 | 63,711 |
| case9241pegase | 9,241 | 3e-13 | 3e-13 | 3e-13 | 143 | 113 | 121,364 |

- The times are for the highest currents at all buses, measured as above. In larger grids, pandapower ran fewer than ten times, and only once where it takes more than ten seconds. The first row has the longest times of its grids.
- pandapower starts over for each generator with a transformer of its own. The made-up data has ten of them in most of the larger grids. Without them, pandapower takes about a tenth of the time: 11 s for case9241pegase in place of 121 s.
- With its option `inverse_y=False`, which it calls an experiment, pandapower takes 77 s for case9241pegase, and 1.5 s for case1354pegase. That grid takes so long otherwise because pandapower makes no use of the zeros in its equations there.
- The comparison uses pandapower with four points corrected: the rating of transformers that have none, the peak next to negative resistances, the heat, and currents of inverters. [The list of differences](modelling.md#in-short-circuits) explains them. With unchanged pandapower, 28 of the 58 grids match. The other 30 have at least one of these points, and some of their currents are many times too high.

The next table is for faults from one phase to earth in the same grids, with made-up data for everything that such a current meets, and transformers that are connected in many ways. The differences are the largest ones of the highest and of the lowest currents.

| Grid | Buses | Highest | Lowest | First (ms) | Repeated (ms) | pandapower (ms) |
|---|--:|--:|--:|--:|--:|--:|
| 31 small grids | 3 to 89 | 2e-10 | 2e-11 | 12 | 0.50 | 7.1 |
| kerber_dorfnetz | 116 | 7e-15 | 7e-15 | 4.8 | 0.26 | 5.8 |
| case118 | 118 | 5e-15 | 1e-14 | 6.3 | 0.39 | 8.1 |
| kb_extrem_dorfnetz | 118 | 2e-14 | 8e-15 | 5.3 | 0.26 | 5.7 |
| case145 | 145 | 2e-14 | 3e-14 | 15 | 1.1 | 10 |
| mv_oberrhein | 179 | 7e-12 | 5e-13 | 5.8 | 0.43 | 11 |
| iceland | 189 | 1e-11 | 2e-11 | 7.6 | 0.81 | 13 |
| case_illinois200 | 200 | 3e-14 | 2e-14 | 7.6 | 0.74 | 14 |
| kb_extrem_dorfnetz_trafo | 236 | 0 | 7e-16 | 5.7 | 0.43 | 17 |
| kerber_vorstadtnetz_kabel_2 | 290 | 5e-14 | 1e-14 | 7.0 | 0.63 | 26 |
| kb_extrem_vorstadtnetz_1 | 292 | 4e-14 | 2e-14 | 7.0 | 0.64 | 27 |
| kb_extrem_vorstadtnetz_2 | 292 | 1e-13 | 6e-14 | 6.9 | 0.63 | 27 |
| kerber_vorstadtnetz_kabel_1 | 294 | 2e-14 | 4e-14 | 7.1 | 0.62 | 27 |
| case300 | 300 | 2e-11 | 9e-12 | 16 | 1.2 | 30 |
| kb_extrem_vorstadtnetz_trafo_1 | 384 | 2e-14 | 2e-14 | 7.1 | 0.84 | 50 |
| kb_extrem_vorstadtnetz_trafo_2 | 386 | 6e-10 | 2e-10 | 7.5 | 0.83 | 51 |
| ieee_european_lv_asymmetric | 907 | 2e-12 | 4e-12 | 24 | 7.5 | 475 |
| case1354pegase | 1,354 | 3e-13 | 3e-13 | 18 | 5.2 | 1,491 |
| case1888rte | 1,888 | 2e-13 | 6e-13 | 32 | 8.9 | 402 |
| GBnetwork | 2,224 | 2e-11 | 4e-11 | 36 | 12 | 691 |
| case2848rte | 2,848 | 8e-11 | 1e-10 | 39 | 13 | 1,091 |
| case2869pegase | 2,869 | 4e-13 | 4e-13 | 32 | 14 | 1,146 |
| lv_schutterwald | 2,940 | 1e-13 | 6e-14 | 24 | 7.0 | 753 |
| case3120sp | 3,120 | 5e-13 | 5e-13 | 30 | 13 | 1,256 |
| case6470rte | 6,470 | 9e-11 | 7e-11 | 72 | 30 | 5,079 |
| case6495rte | 6,495 | 2e-11 | 4e-11 | 71 | 30 | 5,270 |
| case6515rte | 6,515 | 2e-11 | 2e-11 | 70 | 29 | 5,423 |
| case9241pegase | 9,241 | 1e-12 | 2e-12 | 90 | 54 | 10,241 |

- 96,898 of the 102,362 currents are above 0. The others are in parts of a grid that nothing connects to earth.
- The times are for the highest currents, as above.
- These grids have no inverters, because pandapower [adds too much of their current](modelling.md#in-short-circuits) here, and no generators with a transformer of their own, where it leaves out a correction.
- Two more points in pandapower are corrected here: parts of a grid without any way to earth, which make other currents too low, and a way to earth at generators that is not in the data. With unchanged pandapower, 29 of the 58 grids match.

To repeat these tables and the comparison of files, run `npm run bench`. For all grids, first run `.venv/bin/python more_grids.py`, `files.py more`, `files.py times`, `single_phase.py more`, `single_phase.py times`, `batteries.py more` and `feed_in.py more` in `tools/reference`. [Another page](../tests/files/README.md) says where the other files come from.

## What can still go wrong

- **Close to voltage collapse,** powerlib may not find a solution that just about exists. How much of the load a grid can carry is right to about one percentage point. In 1 of 17,000 random feeders it is further off, and with loads that depend on the voltage in 1 of 1,000. It was always too low then. The grid could carry more, but nearly always only with voltages below 0.7 or above 1.5 pu.
- **With very long, heavily loaded lines,** such as hundreds of kilometres at 380 kV, the equations have more than one solution. powerlib checks for signs of a wrong one and then takes a closer look. In grids made to provoke this, it noticed all 3,312 wrong solutions.
- **Just above the highest load,** there can be another solution that no real grid reaches. In 3.4 million random cases, powerlib returned such a solution twice: on 0.4 kV cables that carry 8 to 38 times the current they are made for. It warned that these loads and voltages are unlikely.
- **Some things are only compared with pandapower,** because power-grid-model does not support them: transformers that turn the voltage by other angles than multiples of 30 degrees, and three windings with the T circuit or a tap changer at the star point. The same goes for generators at their reactive limits, because power-grid-model leaves some at a limit that no longer applies.
- **Short circuits depend on data that many grids do not have.** powerlib asks for what matters most, and assumes usual values for the rest. The answer lists them, and some matter: with cables at 160 °C in place of 80 °C, the lowest current is up to 20% lower. If the wider grid has less resistance than assumed, the first peak is up to 15% higher.
- **Faults to earth depend on data that is often missing.** For low-voltage cables, powerlib then assumes a neutral as thick as the phases. In a published 400 V example, this gives 2% to 22% less current than the real values, which is on the safe side for fuses. Behind older cables with a thinner neutral, the current can be lower than powerlib says, so they need their `neutralPercent`.
- **Some parts of short circuits have fewer checks.** power-grid-model has no peak and no heat, and leaves out inverters. For faults to earth, pandapower has neither of the two, and the published example only has the peak. If several kinds of sources share a bus, pandapower mixes them up, so only examples worked out by hand check that. The same goes for what inverters add to a fault to earth near an earthed star point.
- **Results over time are only as good as the values.** The built-in ones are averages from one region of Germany, or from all of it, and from a single year. A few homes have higher peaks together, and a sunnier year has more hours with too much solar power.
- **Without `phase`, voltages at the end of a street look better than they are,** because powerlib spreads the power evenly over the three phases. In a village with solar panels and cars, the highest voltage of a year was 236 V that way, and 242 V in a typical draw of their phases. What homes use is always spread evenly in the built-in year. Measured homes lowered the lowest voltage by another 4 to 8 V, or [by 1 to 2 V](modelling.md#what-a-calculation-over-time-leaves-out) in a village with chargers.
- **Single phases depend on how thick the neutral is.** The names of many cables say it, and powerlib [reads them](modelling.md#files-from-pandapower) in pandapower files. In the same village, they are "NAYY 4x150" and "NAYY 4x50", with four equal wires, and 95 of 100 draws stay at 248 V or below. With a neutral half as thick, it would be 254 V, which is above the limit of 253 V. If nothing says it, powerlib assumes equal wires, and the answer says so.
- **Batteries do exactly what their rule says.** Real ones charge more slowly when they are nearly full, use some power themselves, and may keep a reserve. With "solar peak", they also need a good forecast to do as well as in powerlib.
- **What limits on feed-in cost depends on single roofs and homes.** The built-in ones are averages, and a limit costs less there. In a trial with measured homes and roofs that face three ways, a limit of 60% cost each 10 kW roof 303 kWh a year instead of 168. The answer also has the loss if each roof faced one way, which is most of this difference. The highest power that flows back into the grid was the same.
- **With unknown phases, powerlib can miss the worst moment of a year,** because it estimates which ones to calculate. This is rare, and mostly happens in [streets that are too weak anyway](#unknown-phases). If a single draw matters, `runTimeSeries` with its `network` leaves nothing out.
- **Nothing is compared with voltages that someone has measured in a real grid,** or with a battery that someone has measured, only with other programs and published examples.
- **The equations leave things out,** see [how equipment is modelled](modelling.md).
