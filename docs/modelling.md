# How equipment is modelled

This page gives the equations behind the results, so that you can check them or compare them with another tool. The names are those of the input fields. They follow [pandapower](https://pandapower.readthedocs.io), so `vnKv` is `vn_kv` there. [Where the two differ](#where-powerlib-differs-from-pandapower) is listed below.

## What is calculated

powerlib calculates the steady state of a balanced three-phase grid. All three phases carry the same, so one circuit stands for all of them.

It leaves out short circuits, unbalanced grids, loads that depend on the voltage, HVDC, and anything that changes with time.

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
- **At the bus of an external grid,** generators stop at their limits, and the external grid supplies the rest.

### Reactive limits

Generators only stop at `minQMvar` and `maxQMvar` if `enforceReactiveLimits` is on. Without it, a warning names those beyond their limits.

A generator at its upper limit can no longer keep the voltage up, so the voltage has to be below `vmPu`. At its lower limit it has to be above. powerlib checks both, and lets a generator hold its voltage again where that is possible. `limitedBy` in the results names the limit.

## Switches and parts without supply

- **A closed switch between two buses** joins them into one, without any impedance.
- **An open switch at a line or transformer** disconnects that end. The other end stays connected, so a line still draws its charging current.
- **A line to a bus that is out of service** is open at that end. A transformer goes out of service with its bus, unless an open switch separates them. With three windings, only the one at that bus is open, and the other two stay connected.
- **Buses that no external grid reaches** have no voltage. Their `energised` is false, their `vmPu` is 0, and their loads count as `unsuppliedLoadMw`. A generator alone does not supply them.

## How a solution is found

powerlib uses the Newton-Raphson method. It starts at 1 pu, or at the voltage that a generator or external grid holds, and with the angles that transformers cause without load. It stops when no bus is off by more than `toleranceMva`, by default 1e-8 MVA.

### Grids with a second solution

The equations usually have more than one solution, but a real grid only reaches one of them: the one that follows when its load grows from zero. At the others, the voltage would rise with more load.

Take 140 km of overhead line at 110 kV that feeds 70 km of cable, with a capacitor of 20 Mvar in between and 100 MW of load. A calculation that starts at 1 pu ends at 0.70 pu at the end of the cable. All equations are satisfied, and pandapower reports it without a warning. But as the load grows from zero, the voltage there ends up at 1.47 pu, since the cable's capacitance lifts it. powerlib reports that, and warns that no real grid runs at such a voltage.

It recognises a wrong solution by the sign of the determinant in each part of the grid, by a voltage below 0.5 pu, or by an angle across a line that is more than a quarter turn off. Then it raises the load from zero step by step.

A few grids have no solution with only a part of their load, for example because a large shunt draws active power that a power plant next to it has to supply. If raising the load leads nowhere, powerlib starts once more, from the angles of a DC power flow and in small steps.

### Grids without a solution

A grid can only carry so much. Beyond that its voltage collapses, and there is no solution. powerlib then raises the load from zero to find out how much the grid can carry. It reports that as `carriesPercent`, right to about one percentage point, and says in `reason` where the voltage gives out first.

## Grids given in per unit

Test cases from MATPOWER or IEEE files give impedances in per unit. For a bus with `kv` and a base of `mva`, 1 pu is `kv² / mva` ohm. If a file has no voltages, give every bus 100 kV and take 100 MVA. Then 1 pu is 100 ohm.

| | Fields |
|---|---|
| Line with r, x, b | `lengthKm: 1`, `rOhmPerKm: r * ohm`, `xOhmPerKm: x * ohm`, `cNfPerKm: b / ohm / (2 * Math.PI * frequencyHz) * 1e9` |
| Transformer with r, x, b, a ratio and a shift | `hvBus`: the bus with the ratio, `snMva: mva`, `vnHvKv: kv * ratio`, `vnLvKv`: the `vnKv` of the other bus, `vkPercent: 100 * Math.hypot(r, x)`, `vkrPercent: 100 * r`, `i0Percent: -100 * b`, `shiftDegree: shift` |
| Shunt with G and B in MW and Mvar at 1 pu | `pMw: G`, `qMvar: -B` |

[One of the tests](../tests/reference/ieee.test.ts) builds four IEEE grids this way.

## Where powerlib differs from pandapower

The results match those of pandapower 3.5.6, apart from these cases:

- **Transformers with a negative `i0_percent`.** pandapower drops the sign, which turns a capacitive branch into an inductive one. Its next version [fixes this](https://github.com/e2nIEE/pandapower/issues/3110). It affects 11 of the 38 grids in the [accuracy table](validation.md#accuracy-and-time), by up to 0.021 pu in case300.
- **Tap changers without a type.** pandapower ignores their position. powerlib treats them as `"Ratio"`, and refuses a `tapPos` that would have no effect. pandapower's `"Symmetrical"` does the same as its `"Ratio"`, so powerlib leaves it out, and also `"Tabular"`.
- **The cable NAYY 4x120 SE.** pandapower's resistance is 11% too low. powerlib has 0.253 ohm per km, as in cable catalogues.
- **Standard overhead lines for 220 and 380 kV.** pandapower mixes the reactance of a bundle with the resistance and current limit of a single conductor. powerlib has the data of the whole bundle, under names such as `490-AL1/64-ST1A 4-bundle 380.0`.
- **Reactive limits.** Once pandapower has stopped a generator at a limit, it never lets it hold its voltage again. That can leave generators at a limit that contradicts their voltage, or end without a solution where there is one.
- **Static generators.** With reactive limits on, pandapower limits these too. In powerlib their reactive power is always the given one.
- **Generators at the bus of an external grid.** pandapower lets them supply all of the reactive power there, unless limits are on. powerlib always stops them at their limits.
- **A transformer next to a bus that is out of service.** pandapower finds no solution for some grids where this cuts off supply. powerlib solves them.
- **Three windings with the high-voltage bus out of service.** pandapower leaves out the iron losses then, although the other two windings still have voltage. powerlib keeps them, as both do if a switch opens that winding.

Two of pandapower's own test cases differ from the original data: 16 tap changers in case300 and all 17 in case57 are on the wrong side. powerlib gives the same results as pandapower for these files, but neither matches the published solution of the IEEE grid.
