# Reference data

What other tools calculate, so that the tests need no Python. `npm run reference` recreates everything except `ieee/` and `germany-2019.json`.

| | What it holds | Written by |
|---|---|---|
| `grids/` | Input and results of 40 grids from pandapower 3.5.6 | `generate.py` |
| `outages.json` | pandapower's results with one line or transformer out, for each of them in turn | `outages.py` |
| `limits.json` | pandapower's voltages and reactive power in five grids whose generators stop at their limits | `limits.py` |
| `random.json` | Input and pandapower's results of 200 random grids | `random_grids.py` |
| `tap-changers.json` | Tap changers that move by themselves for 200 of these random grids, and where they stop in pandapower | `tap_changers.py` |
| `random-inverters.json` | Inverters that set their reactive power by themselves in 191 of these random grids, and what pandapower finds | `inverters.py` |
| `random-loads.json`, `random-voltage-control.json`, `random-wind-turbines.json` | Loads that depend on the voltage, SVCs and STATCOMs, and wind turbines without a full inverter in these random grids, and pandapower's results | `more_equipment.py` |
| `power-grid-model.json` | What power-grid-model 1.13.264 calculates for 34 of the grids in `grids/` | `independent.py` |
| `power-grid-model-loads.json` | The same for these grids if their loads depend on the voltage | `independent.py` |
| `short-circuits.json`, `random-short-circuits.json` | What these grids need for a short circuit, with motors and power stations, and pandapower's currents | `short_circuits.py` |
| `power-grid-model-short-circuits.json` | The current right after the fault from power-grid-model, for 36 of the grids in `grids/` | `independent_short_circuits.py` |
| `earth-faults.json`, `random-earth-faults.json` | What these grids, and 200 random ones, need for faults to earth on top of that, and pandapower's currents from one line to earth | `earth_faults.py` |
| `power-grid-model-earth-faults.json` | The currents of one and of two lines to earth from power-grid-model, for 33 of these grids | `independent_earth_faults.py` |
| `power-grid-model-solar-plants.json` | One phase at earth in a power flow of power-grid-model, in a 20 kV grid with and without its 153 solar plants | `independent_earth_faults.py` |
| `single-phase.json` | A village and the IEEE's test grid for low voltage in Europe with equipment on a single phase, and what pandapower and power-grid-model find for each phase | `single_phase.py` |
| `random-single-phase.json` | The same for 200 random grids. power-grid-model solves all of them, and pandapower 102 | `single_phase.py` |
| `time-series.json` | 15 of these grids over time from pandapower and power-grid-model, up to a whole year. Two are the village with equipment on a single phase | `time_series.py` |
| `batteries.json` | What the batteries of nine made-up homes do over a year, and the village above with 38 batteries in pandapower and power-grid-model | `batteries.py` |
| `feed-in.json` | What limits hold back at 13 made-up homes over a year, and the same village with limits at 49 of its 57 roofs in pandapower and power-grid-model | `feed_in.py` |
| `germany-2019.json` | Samples and averages of the built-in year, before it is rounded, and when its single cars charge. This needs 510 MB of downloads, which the script names | `profiles.py` |
| `published-short-circuits.test.ts` | Three example grids with the currents that IEC TR 60909-4 publishes for them, also to earth | Numbers from pandapower's tests |
| `vector-groups.test.ts` | 96 currents to earth from PowerFactory, a commercial program, for 21 ways to connect a transformer | Numbers from pandapower's tests |
| `published-single-phase.test.ts` | Four grids with another load on each phase, and 264 voltages, currents and powers that PowerFactory finds for them | Numbers from pandapower's tests |
| `ieee/` | The IEEE test cases with 14, 30, 57 and 118 buses, with their published solutions | Unchanged from the [University of Washington](https://labs.ece.uw.edu/pstca/) |

The scripts are in `tools/reference`. The data from pandapower is covered by its licence, in `PANDAPOWER-LICENSE`. Nothing here is part of the npm package.

## Differences from the original data

- **Tap changers on the wrong side.** pandapower has 16 of them in case300 and all 17 in case57. We leave them that way, since the point is to compare with pandapower. In case57 it lowers the voltage at bus 30 from 0.936 to 0.720 pu.
- **Some equipment is not compared with pandapower:**
  - several loads that depend on the voltage at one bus, because pandapower takes the average of their shares. power-grid-model covers them.
  - an SVC beyond the limits of its firing angle, which pandapower does not check.
  - what a STATCOM loses in its own resistance, which powerlib leaves out.
  - an inverter with a curve that feeds in no active power. It is off in powerlib, while pandapower's still feeds in or draws reactive power.
  - wind turbines without a full inverter next to other sources at the same bus, because pandapower forgets those. The same goes for the peak at the bus of a doubly fed generator, and for the lowest currents, where pandapower counts them.
- **For inverters with a curve, pandapower has to be more precise than usual.** Its controller stops when the reactive power changes by less than 0.001% from one round to the next. Here it goes on to 0.0000000001 Mvar, in weak grids with small steps.
- **With an SVC or a STATCOM, pandapower starts from the solution without it.** At a line to a bus out of service, it would still start with an angle of 0, and could end at a solution without any voltage there. So the open end starts at the voltage of the other one.
- **Short circuits are corrected in five places.**
  - pandapower 3.5.6 calculates the thermal current with 50 Hz in every grid, and leaves out the part that fades if it fades slowly. Its users have [reported both](https://github.com/e2nIEE/pandapower/issues/3337).
  - The first peak would get many times too high next to a negative resistance, which some grids from MATPOWER have. It cannot be more than twice as high as those of the steady current.
  - Currents of inverters are added up by size, as in the published wind farm. pandapower adds them up with their angles, and is off by about 1 A there.
  - In a fault between two phases, they count with the same factor of 0.87 as all other currents. pandapower leaves it out.
  - Many grids from MATPOWER give a transformer 9,900 MVA if its rating is unknown. The standard's correction depends on the rating, and would make currents in case300 up to 24 times too high. So these transformers get none.
- **Each bus has only one kind of source in the grids for short circuits.** pandapower [mixes them up](https://github.com/e2nIEE/pandapower/issues/3369) if a generator shares its bus with an external grid or a motor. `tests/unit/short-circuit.test.ts` covers such buses in another way.
- **Faults to earth are corrected in three more places.** pandapower makes other currents up to 97% too low if a part of the grid has no way to earth, so each such part gets a tiny one. It also gives every generator a made-up way to earth, which is taken out. And transformers of power stations get the same correction as in other short circuits.
- **Some faults to earth are not compared with pandapower:**
  - with the connection Yzn, where it has a wrong factor. This is in the [same report](https://github.com/e2nIEE/pandapower/issues/3337) as the currents that are too low. PowerFactory and power-grid-model cover it.
  - with an impedance at a star point if both sides of the transformer are earthed, because pandapower [splits it up](https://github.com/e2nIEE/pandapower/issues/3206).
  - with three windings and no delta winding among them, because that depends on the core, which pandapower leaves out.
  - right at the generator of a power station, where the standard has other corrections.
  - with inverters, because pandapower adds their current as in a fault between three phases. They are out of service there. Where no star point is earthed, powerlib has the same currents with them in service.
- **For power-grid-model, every source has a bus of its own.** It gets faults to earth [right at a source](https://github.com/PowerGridModel/power-grid-model/issues/1753) wrong. In grids with loops, all transformers have the same number in their connection, such as the 5 in Dyn5. Otherwise it lets currents flow in circles.
- **With single phases, a few things are switched off.** In pandapower, the voltage of an external grid and the core of a transformer give way a little if the phases differ. powerlib leaves both out, so the grids here have a huge short-circuit power and no current through the core.
- **In front of the grids from PowerFactory is one more line.** Its external grid gives way as well, so this line has the impedance of the wider grid.
- **Some grids with single phases are not compared with pandapower**, or not in every way:
  - with the connection Yzn and with three windings, which it cannot do here, and with shunts, where it lets a current of all three phases into the earth.
  - static generators on all three phases need the type "wye" in pandapower. Without it, they feed in nothing there.
  - the loading of a line, because pandapower only looks at the phases. In powerlib, the neutral counts as well.
- **Without a neutral, loads on three phases are left out**, such as at 20 kV. If the phases differ, the other programs let them send a small current through the earth, which powerlib rules out.
- **Transformers with three windings are three simpler ones for power-grid-model**, if anything is on a single phase. It leaves out the impedance of a delta winding at high voltage there, so the neutral would only see a part of the short-circuit voltage.
- **Transformers with a negative `i0_percent`** are treated as capacitive, unlike in pandapower 3.5.6. It ignores the sign, which makes case118 differ from the original IEEE data by up to 0.014 pu. Its develop branch has [fixed this](https://github.com/e2nIEE/pandapower/issues/3110).

## Misprints in the IEEE files

Two published voltages cannot be right. Neither bus has a load or a generator, so its voltage follows from the published ones next to it.

| | Published | Follows from its neighbours |
|---|--:|--:|
| 57 buses, bus 46 | 1.050 pu | 1.060 pu |
| 118 buses, bus 30 | 0.968 pu | 0.986 pu |
