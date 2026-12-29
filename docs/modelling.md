# How equipment is modelled

This page gives the equations behind the results, so that you can check them or compare them with another tool. The names are those of the input fields. They follow [pandapower](https://pandapower.readthedocs.io), so `vnKv` is `vn_kv` there. [Where the two differ](#where-powerlib-differs-from-pandapower) is listed below.

## What is calculated

powerlib calculates the steady state of a balanced three-phase grid. All three phases carry the same, so one circuit stands for all of them. It also calculates [short circuits](#short-circuits) between two or three phases.

It leaves out short circuits to earth, unbalanced grids, loads that depend on the voltage, HVDC, and anything that changes with time. [Grids from files](#grids-from-files) can have some of that, and are converted where that is possible.

## Units and signs

- Voltages in kV are phase to phase. `vmPu` is the voltage as a share of the bus's `vnKv`.
- Loads and shunts draw power. Generators, static generators and external grids feed it in. All of these are positive numbers.
- A load with a positive `qMvar` is inductive. A capacitor is a shunt with a negative `qMvar`.
- For lines and transformers, power counts as positive where it enters. Both ends together give the loss.
- `pMw` and `qMvar` in a bus result are what the bus draws: loads and shunts minus generation.

## Lines

A line is a pi circuit: its impedance in the middle, and half of its capacitance and leakage at each end.

```text
r + jx  = (rOhmPerKm + j xOhmPerKm) · lengthKm / parallel
g + jb  = (gUsPerKm · 1e-6 + j 2π · frequencyHz · cNfPerKm · 1e-9) · lengthKm · parallel

loadingPercent = 100 · larger of iFromKa and iToKa / (maxIKa · df · parallel)
```

One pi circuit is accurate for all usual lengths. Its reactance is 1% too high for 230 km of overhead line or 90 km of high-voltage cable at 50 Hz. Split longer ones into several lines.

## Transformers

The nameplate gives the circuit, in per unit of `snMva`:

```text
z = vkrPercent / 100 + j √(vkPercent² - vkrPercent²) / 100
g = pfeKw / 1000 / snMva
b = -√((i0Percent / 100)² - g²)
```

- `z` is the impedance between the two sides, and `g + jb` the magnetising branch to earth.
- `transformerModel: "t"`, the default, puts the magnetising branch in the middle, with half of `z` on each side. `"pi"` puts half of the magnetising branch at each end. The two differ by less than 0.0004 pu in all grids of the tests.
- If the iron losses alone explain the no-load current, `b` is 0. With a negative `i0Percent`, `b` is positive.
- A negative `vkPercent` gives a negative reactance.
- `parallel` identical units carry `parallel` times the power.

```text
loadingPercent = 100 · √3 · larger of iHvKa · vnHvKv and iLvKa · vnLvKv / (snMva · df · parallel)
```

### Tap changers and phase shift

`shiftDegree` says how far the low-voltage side lags behind the high-voltage side, such as 150 for Dyn5. It is always taken into account.

A tap changer changes the rated voltage of its side, `tapSide`. It is `tapPos - tapNeutral` steps away from its neutral position.

```text
"Ratio"  rated voltage · (1 + steps · tapStepPercent / 100, added at the angle tapStepDegree)
"Ideal"  rated voltage, turned by steps · tapStepDegree
```

The impedance applies to the rated voltages at the present tap position. A turn on the high-voltage side adds to `shiftDegree`, and one on the low-voltage side reduces it.

### Three windings

A transformer with three windings is a star: each winding has an impedance of its own, and all three meet at one point. The nameplate gives the impedance between every two windings instead, each in per unit of the smaller rating of the two:

```text
z between high and medium voltage  from vkHvPercent and vkrHvPercent
z between medium and low voltage   from vkMvPercent and vkrMvPercent
z between high and low voltage     from vkLvPercent and vkrLvPercent
```

Nameplates often list them in another order. Brought to the rating of the high-voltage winding, they give the impedance of each winding:

```text
z of the high-voltage winding    = (z high-medium + z high-low - z medium-low) / 2
z of the medium-voltage winding  = (z high-medium + z medium-low - z high-low) / 2
z of the low-voltage winding     = (z high-low + z medium-low - z high-medium) / 2
```

- One of the three is often slightly negative. That is normal, since the windings share their magnetic field.
- Iron losses and no-load current belong to the high-voltage winding. `i0Percent` is on its rating.
- `shiftMvDegree` and `shiftLvDegree` say how far each side lags behind the high-voltage side.
- The tap changer can be at any winding. With `tapAtStarPoint`, it is behind the impedance of its winding, so that this stays the same in every position.
- Each winding has a loading of its own, from its current and its own rating. `loadingPercent` is the highest of them.

## Loads, static generators and shunts

- **Loads and static generators** have constant power, whatever the voltage is: `pMw` and `qMvar` times `scaling`.
- **Shunts** have a constant impedance. They draw `(pMw + j qMvar) · step · (U / vnKv)²`, where `U` is the voltage of the bus in kV. Without `vnKv`, that of the bus applies.

## External grids and generators

- **An external grid** holds the voltage `vmPu` and the angle `vaDegree`, and supplies whatever power is missing. Several at one bus share it equally.
- **A generator** feeds in `pMw` times `scaling` and holds the voltage `vmPu`. Its reactive power follows from that. Several at one bus share it by the size of their range from `minQMvar` to `maxQMvar`.
- **A generator with `slack`** supplies whatever power is missing, like an external grid with `vaDegree` 0. Its `pMw` does not count.
- **At the bus of an external grid or a generator with `slack`,** other generators stop at their limits, and it supplies the rest.

### Reactive limits

Generators only stop at `minQMvar` and `maxQMvar` if `enforceReactiveLimits` is on. Without it, a warning names those beyond their limits.

A generator at its upper limit can no longer keep the voltage up, so the voltage has to be below `vmPu`. At its lower limit it has to be above. powerlib checks both, and lets a generator hold its voltage again where that is possible. `limitedBy` in the results names the limit.

powerlib first solves the grid without limits, and then stops the generators that are beyond theirs. If that leads nowhere, it tries again with the limits in place from the first step. That result only counts if all voltages stay below 1.2 pu. With many generators at their lower limits, there can be another solution far above that, where no real grid runs.

## Switches and parts without supply

- **A closed switch between two buses** joins them into one, without any impedance.
- **An open switch at a line or transformer** disconnects that end. The other end stays connected, so a line still draws its charging current.
- **A line to a bus that is out of service** is open at that end. A transformer goes out of service with its bus, unless an open switch separates them. With three windings, only the one at that bus is open, and the other two stay connected.
- **Buses that no external grid reaches** have no voltage. Their `energised` is false, their `vmPu` is 0, and their loads count as `unsuppliedLoadMw`. A generator alone only supplies them if it has `slack`.

## How a solution is found

powerlib uses the Newton-Raphson method. It starts at 1 pu, or at the voltage that a generator or external grid holds, and with the angles that transformers cause without load. It stops when no bus is off by more than `toleranceMva`, by default 1e-8 MVA.

### Grids with a second solution

The equations usually have more than one solution, but a real grid only reaches one of them: the one that follows when its load grows from zero. At the others, the voltage would rise with more load.

Take 140 km of overhead line at 110 kV that feeds 70 km of cable, with a capacitor of 20 Mvar in between and 100 MW of load. A calculation that starts at 1 pu ends at 0.70 pu at the end of the cable. All equations are satisfied, and pandapower reports it without a warning. But as the load grows from zero, the voltage there ends up at 1.47 pu, since the cable's capacitance lifts it. powerlib reports that, and warns that no real grid runs at such a voltage.

It recognises a wrong solution by the sign of the determinant in each part of the grid, by a voltage below 0.5 pu, or by an angle across a line that is more than a quarter turn off. Then it raises the load from zero step by step.

A few grids have no solution with only a part of their load, for example because a large shunt draws active power that a power plant next to it has to supply. If raising the load leads nowhere, powerlib starts once more, from the angles of a DC power flow and in small steps.

### Grids without a solution

A grid can only carry so much. Beyond that its voltage collapses, and there is no solution. powerlib then raises the load from zero to find out how much the grid can carry. It reports that as `carriesPercent`, right to about one percentage point, and says in `reason` where the voltage gives out first.

## Outages

`runOutages` calculates the grid once for every line, transformer or generator, each time without it.

- **Of several circuits or units in parallel,** only one fails.
- **What carries the most power comes first.** So if you stop early, or give it a time limit with `longestMs`, the most important outages are done. `size` says how many there are in all.
- **Each calculation starts from the solved grid,** with its voltages and with the same generators at their limits. If that does not lead to a usable solution, the whole search described above follows. The results are the same as when each outage is calculated on its own, except in rare cases [close to voltage collapse](validation.md#what-can-still-go-wrong). It is several times faster in large grids.
- **A part of the grid that loses its supply** has no voltage. Its load counts as `unsuppliedLoadMw`.
- **Unlikely input** is only looked for once, in the whole grid, so the results of outages have no warnings.

`summarizeOutages` puts all of them into words, with the worst first. It counts voltages outside 0.9 to 1.1 pu and loadings above 100%. What is beyond a limit even without an outage only counts where it gets worse by 0.01 pu or by 5 percentage points.

## Short circuits

`runShortCircuit` follows the standard IEC 60909-0 in its edition of 2016. It replaces everything that feeds a fault with one voltage at the fault itself, behind the impedance of the whole grid. Fixed factors stand for how the grid is loaded, so loads, shunts and the charging of lines do not count.

| Result | What it is | In the standard |
|---|---|---|
| `ikssKa` | The current right after the fault | Ik'' |
| `ipKa` | Its first peak | ip |
| `ithKa` | The steady current that heats equipment just as much in `tkS` seconds | Ith |
| `skssMva` | The short-circuit power, √3 · `vnKv` · `ikssKa`, only for `"3ph"` | Sk'' |
| `rkOhm`, `xkOhm` | The impedance from the fault to all sources together | Zk |

Every bus has these results. So has the open end of a line, in `openEnds`, because it still has voltage. The lowest current of a grid can be there.

Left out are faults to earth, the current at the moment when a breaker opens, and the currents in single lines and transformers. Without the part that fades, a breaker never has to interrupt more than `ikssKa`, so checking it with that is on the safe side.

### The current

```text
ikssKa = share · c · vnKv / (√3 · |rkOhm + j xkOhm|) + share · what inverters add

share   1 for "3ph", √3 / 2 for "2ph"
c       "max": 1.1, or 1.05 up to 1 kV with lvTolPercent 6
        "min": 1, but up to 1 kV 0.9, or 0.95 with lvTolPercent 6
```

### What counts as impedance

- **Lines** have no capacitance and no leakage. For `"min"`, their resistance is that of the hot conductor, `rOhmPerKm · (1 + 0.004 · (endtempDegree - 20))`.
- **Transformers** have no iron losses and no no-load current, and their taps are at `tapNeutral`. For `"max"`, the impedance is multiplied by K_T. With three windings, each pair has its own K_T. If the rated power is unknown, as with the 9,999 MVA of some files, K_T is 1.
- **An external grid** has `c · vnKv² / sScMaxMva` as the size of its impedance, or the same with `sScMinMva`. `rxMax` and `rxMin` are its resistance divided by its reactance.
- **A generator** has the reactance `xdssPu · vnKv² / snMva` and the resistance `rdssOhm`, both with its own `vnKv` and multiplied by K_G.
- **A motor** has `vnKv² / (lrcPu · rated MVA)`, where the rated MVA are `pnMechMw / (cosPhiN · efficiencyNPercent / 100)`. It only counts for `"max"`, because it may be off.

```text
K_T = 0.95 · c / (1 + 0.6 · x)            x: reactance of the transformer in per unit
K_G = U / U_G · c / (1 + xdssPu · sin φ)  U: vnKv of the bus, U_G: vnKv of the generator · (1 + pgPercent / 100)
```

`c` is that of `"max"` here in any case, for a transformer at its low-voltage side. φ belongs to the rated `cosPhi`.

**A generator with a transformer of its own,** `powerStationTrafo`, has one factor for both instead. `U` is the `vnKv` of the bus on the high-voltage side then, `U_T` are the rated voltages of the transformer, and `x` is its reactance in per unit:

```text
with oltc     K_S  = (U / vnKv · U_T low / U_T high)² · c / (1 + |xdssPu - x| · sin φ)
without oltc  K_SO = U / U_G · U_T low / U_T high · (1 - ptPercent / 100) · c / (1 + xdssPu · sin φ)
```

For a fault between the two, right at the generator, each has its own factor again, and the rated voltage of the generator drives the fault.

**Inverters** limit their current themselves, so they have no impedance. Each one adds `k · snMva / (√3 · vnKv)` at its own bus. At another bus it is less, by the impedance between the two buses divided by the one at the fault. The sizes of all currents are added up, whatever their angles are. Inverters do not count for `"min"`.

### Peak and heat

```text
kappa = 1.02 + 0.98 · e^(-3 · R / X), at most 2
ipKa  = √2 · (kappa · current from the voltage + current from inverters)
ithKa = ikssKa · √(1 + (e^(2 F) - 1) / F),  F = 2 · frequencyHz · tkS · ln(kappa - 1)
```

R and X are those at the fault for 0.4 times the frequency of the grid, with X converted back. The standard calls this method C. For this ratio only, generators have a resistance of 0.05 times their reactance from 100 MVA on, 0.07 below, and 0.15 up to 1 kV.

The current of generators and motors gets smaller after a few periods. powerlib leaves that out, so `ithKa` is on the safe side.

### Switchgear

`summarizeShortCircuit` compares the currents at each bus with what the switchgear there can take: `ikssKa` with `ikKa`, `ipKa` with its `ipKa`, and `ithKa` with `ikKa` too. If the fault lasts longer than the `tkS` that the switchgear is rated for, `ikKa` is reduced by the root of the ratio of both times, because the heat stays the same then.

## Grids from files

`readGridFile` turns a file into a grid with powerlib's own fields. Its `notes` say what was converted or left out.

### Files from pandapower

It reads what pandapower 2.0 or newer has saved with `to_json`. Open older files in a newer version first, and save them again.

| In the file | In powerlib |
|---|---|
| Buses, lines, transformers, loads, motors, static generators, generators, external grids, shunts, switches | The same |
| Storage | Load |
| Single-phase load or generator | The same power, spread evenly over the three phases |
| Part of a load with a constant impedance | Shunt |
| Ward, which stands for the grid behind a bus | Load and shunt. An extended ward also has a generator behind a line, at a bus that is no real place |
| DC line | Generator at each end |
| Impedance between two buses, or closed switch with an impedance | Line. An impedance that joins two voltages is a transformer |
| Values that differ for each tap position or shunt step | Those of the present position, which cannot be changed then |
| Controllers | Left out. Taps and set points stay as they are in the file |
| Costs, measurements and coordinates | Left out without a note |

- **Short circuits** use what the file says about its equipment. Storage, wards and DC lines feed none. A value that cannot be right, such as a rated power of 0, counts as missing.
- **What powerlib cannot calculate,** such as a load with a constant current, an SVC or a DC grid, makes it refuse the file and say what it is. The results would be wrong without it. It only accepts such equipment if it is out of service.
- **Equipment without a name** is called by its table and number in the file, such as `line 12`. If a name is used twice, the number is added to it.
- **Options in the file:** `trafo_model`, `voltage_depend_loads` and `switch_rx_ratio` apply here too. `notes` names those that powerlib does not follow, such as `enforce_q_lims`.

### Files from MATPOWER

It reads case files (`.m`) of version 1 and 2. They give everything in per unit, and have no lengths and mostly no names.

- **Names** come from the numbers of the buses, such as `generator at bus 5` or `line 5-6`. A second line between the same buses is `line 5-6 (2)`.
- **A branch** between two buses with the same voltage, without a ratio or phase shift, is a line of 1 km with the values of the whole line. All others are transformers with the pi circuit.
- **The ratio** of a transformer becomes a tap position in steps of 1%, so 0.97 is `tapPos` -3. The tap changer is at the "from" end, as in MATPOWER, even if that is the side with the lower voltage.
- **The first generator at the reference bus** is an external grid, because it covers whatever power is missing. Generators at buses with a fixed power are static generators.
- **`rateA`** is the rating. Without one, a line has no `maxIKa`, and a transformer gets 9,999 MVA.
- **Buses without a nominal voltage,** as in case14, get 100 kV. Results in per unit and in MW are right then, but currents in kA mean nothing.
- **DC lines** are left out, as in MATPOWER unless `toggle_dcline` is on.
- **Code after the tables** that converts units, such as loads from kW to MW, is carried out. Any other code makes powerlib refuse the file and name the line, because the grid could be a different one without it.

The files do not give a frequency. powerlib takes 50 Hz, which makes no difference to the results.

## Grids given in per unit

Other test cases, such as those of the IEEE, also give impedances in per unit. This is how to convert them. For a bus with `kv` and a base of `mva`, 1 pu is `kv² / mva` ohm. If a file has no voltages, give every bus 100 kV and take 100 MVA. Then 1 pu is 100 ohm.

| | Fields |
|---|---|
| Line with r, x, b | `lengthKm: 1`, `rOhmPerKm: r * ohm`, `xOhmPerKm: x * ohm`, `cNfPerKm: b / ohm / (2 * Math.PI * frequencyHz) * 1e9` |
| Transformer with r, x, b, a ratio and a shift | `hvBus`: the bus with the ratio, `snMva: mva`, `vnHvKv: kv * ratio`, `vnLvKv`: the `vnKv` of the other bus, `vkPercent: 100 * Math.hypot(r, x)`, `vkrPercent: 100 * r`, `i0Percent: -100 * b`, `shiftDegree: shift` |
| Shunt with G and B in MW and Mvar at 1 pu | `pMw: G`, `qMvar: -B` |

[One of the tests](../tests/reference/ieee.test.ts) builds four IEEE grids this way.

powerlib takes a grid for one of these if all lines are 1 km long, and there are at least three of them or the grid has `transformerModel: "pi"`. What would be unlikely for a real cable is normal then, so it only mentions such values if there is no solution.

## Where powerlib differs from pandapower

The results match those of pandapower 3.5.6, apart from these cases. [Short circuits](#in-short-circuits) have a list of their own.

- **Transformers with a negative `i0_percent`.** pandapower drops the sign, which turns a capacitive branch into an inductive one. Its next version [fixes this](https://github.com/e2nIEE/pandapower/issues/3110). It affects 11 of the 38 grids in the [accuracy table](validation.md#accuracy-and-time), by up to 0.021 pu in case300.
- **Tap changers without a type.** pandapower ignores their position. powerlib treats them as `"Ratio"`, and refuses a `tapPos` that would have no effect. pandapower's `"Symmetrical"` does the same as its `"Ratio"`, so powerlib leaves it out, and also `"Tabular"`.
- **The cable NAYY 4x120 SE.** pandapower's resistance is 11% too low. powerlib has 0.253 ohm per km, as in cable catalogues.
- **Standard overhead lines for 220 and 380 kV.** pandapower mixes the reactance of a bundle with the resistance and current limit of a single conductor. powerlib has the data of the whole bundle, under names such as `490-AL1/64-ST1A 4-bundle 380.0`.
- **Reactive limits.** Once pandapower has stopped a generator at a limit, it never lets it hold its voltage again. That can leave generators at a limit that contradicts their voltage, or end without a solution where there is one.
- **Static generators.** With reactive limits on, pandapower limits these too. In powerlib their reactive power is always the given one.
- **Generators at the bus of an external grid.** pandapower lets them supply all of the reactive power there, unless limits are on. powerlib always stops them at their limits.
- **A transformer next to a bus that is out of service.** pandapower finds no solution for some grids where this cuts off supply. powerlib solves them.
- **Loads with a constant impedance.** pandapower takes the average share of all loads at a bus, and applies it to everything there, even to generation. In grids from files, powerlib applies the share of each load to that load only.
- **Transformers with a common table of tap positions.** pandapower uses the values of one position for all of them, even if their positions differ. powerlib takes the right ones for each.
- **Files from MATPOWER.** pandapower's converter puts the tap changer on the wrong side if the "from" end of a transformer has the lower voltage. powerlib follows MATPOWER's own equations.
- **Grids with a second solution.** pandapower can end at one that no real grid reaches, see [above](#grids-with-a-second-solution).
- **A grid in which only one bus is left.** pandapower gives it the angle 0, whatever `va_degree` the external grid has. powerlib gives it that angle.
- **Three windings with the high-voltage bus out of service.** pandapower leaves out the iron losses then, although the other two windings still have voltage. powerlib keeps them, as both do if a switch opens that winding.

Two of pandapower's own test cases differ from the original data: 16 tap changers in case300 and all 17 in case57 are on the wrong side. powerlib gives the same results as pandapower for these files, but neither matches the published solution of the IEEE grid.

### In short circuits

The currents match those of pandapower 3.5.6 as well, apart from the cases below. The percentages are the largest ones that came up in its example grids, with made-up data for their sources.

- **Transformers without a real rating.** Files from MATPOWER say 9,900 or 9,999 MVA if they do not know it. pandapower works out K_T with that. Because of this, one current in the grid iceland is 76 times as high as in powerlib. powerlib takes 1 as the factor, and lists it as an assumption.
- **The peak.** powerlib never takes a kappa above 2. pandapower does if a resistance is negative, as in some files from MATPOWER. In case9241pegase, that makes one peak 7 million times as high.
- **The heat.** pandapower always calculates `ith_ka` with 50 Hz, and [leaves out the part that fades](https://github.com/e2nIEE/pandapower/issues/3337) if it fades slowly. That makes it up to 42% too low.
- **Several sources at one bus.** powerlib gives each its own correction and its own ratio of resistance to reactance. pandapower [mixes them up](https://github.com/e2nIEE/pandapower/issues/3369).
- **Inverters.** powerlib adds up the sizes of all currents. That gives the published results for the wind farm in IEC TR 60909-4. pandapower uses their angles too, which makes up to 0.7% difference. For faults between two phases, it leaves out the factor √3 / 2.
- **Buses with exactly 1 kV** are low voltage in the standard. pandapower counts them as medium voltage, which makes 10% difference in the lowest current.
- **A generator with a transformer of its own.** `powerStationTrafo` is enough for powerlib. pandapower also needs `power_station_unit` at the transformer, and otherwise applies both corrections.
- **An empty `oltc` or a missing `pt_percent`.** powerlib takes "no" and 0. pandapower takes "yes", and the last tap position.
- **Transformers whose impedance depends on the tap position.** The standard wants the one in the middle position. A file only tells powerlib the present one, which made up to 3% difference in the tests. pandapower mixes both.
- **Impedances and extended wards.** powerlib only counts the impedance itself. pandapower also counts its shunt values, and takes an extended ward as a way for the current.
- **Single-phase generators** count like others in powerlib. pandapower leaves them out.
- **DC lines** feed nothing in powerlib. pandapower stops with an error.
