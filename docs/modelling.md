# How equipment is modelled

This page gives the equations behind the results, so that you can check them or compare them with another tool. The names are those of the input fields. They follow [pandapower](https://pandapower.readthedocs.io), so `vnKv` is `vn_kv` there. [Where the two differ](#where-powerlib-differs-from-pandapower) is listed below.

## What is calculated

powerlib calculates the steady state of a three-phase grid, at one moment or at many [over time](#over-time). Usually, all three phases carry the same, so one circuit stands for all of them. [Equipment on a single phase](#equipment-on-a-single-phase) gives each phase a voltage of its own. powerlib also calculates [short circuits](#short-circuits) between phases and to earth.

It leaves out HVDC, and what happens from one steady state to the next, such as the start of a motor. [Grids from files](#grids-from-files) can have some of that, and are converted where that is possible.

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
- A negative `vkPercent` gives a negative reactance. Files can have such transformers as stand-ins for others.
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

### Taps that move by themselves

With a `controlSide`, the taps move like those of a real transformer with an automatic tap changer. They keep the voltage on that side between `vmLowerPu` and `vmUpperPu`:

1. powerlib calculates the grid with all taps at their `tapPos`.
2. Every tap changer with a voltage outside of its band moves by one step, all at the same time.
3. This goes on until every voltage is in its band, or the tap changer is at `tapMin` or `tapMax`.

The results say in `tapPos` where the taps have ended. The network itself keeps its positions.

- **The band has to be wider than one step.** Otherwise the taps can go back and forth forever. They stop at the position with the voltage closest to the band then, and a warning says so.
- **Several positions can be right.** The taps stop at the first one in the band, so it can depend on `tapPos` which one that is.
- **Taps stay where they are** if their transformer is open at one end, or if an external grid or a generator with `slack` holds the voltage at that side.
- **After an outage,** they stay where they were before it. Real ones need a while to react, so this shows the grid right after the failure.
- **Short circuits** do not depend on the present position, because the standard takes the impedance at the middle one.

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

- **Static generators** feed in constant power, whatever the voltage is: `pMw` and `qMvar` times `scaling`. With a `qCurve`, they [set their reactive power by themselves](#inverters-that-set-their-reactive-power).
- **Loads** draw constant power in the same way, unless they [depend on the voltage](#loads-that-depend-on-the-voltage).
- **Shunts** have a constant impedance. They draw `(pMw + j qMvar) · step · (U / vnKv)²`, where `U` is the voltage of the bus in kV. Without `vnKv`, that of the bus applies.

### Loads that depend on the voltage

What a device draws often depends on the voltage at its bus. A heater has a constant impedance, so it draws 10% less at 0.95 pu. Three shares, which add up to 100%, say what a load does:

| | Draws | Share of `pMw` | Share of `qMvar` |
|---|---|---|---|
| Constant impedance (Z) | In proportion to the square of the voltage | `constZPPercent` | `constZQPercent` |
| Constant current (I) | In proportion to the voltage | `constIPPercent` | `constIQPercent` |
| Constant power | The same at any voltage | What is left | What is left |

```text
active power = pMw · scaling · (constZPPercent · vmPu² + constIPPercent · vmPu + what is left) / 100
```

- `pMw` and `qMvar` are what the load draws at 1 pu. `result.load(name)` says what it draws at the voltage of its bus.
- **Measured shares** can be below 0 or above 100, because together they only have to fit the measurements. powerlib calculates with them, and a warning names them.
- **A grid can carry more of these loads,** since they draw less when the voltage falls.
- **Without supply,** they count in `unsuppliedLoadMw` with what they draw at 1 pu.
- **With constant current,** the equations always have a solution at 0 pu too, where nothing flows. It means nothing, so powerlib never returns it.

### Inverters that set their reactive power

Solar power raises the voltage at the end of a street. An inverter can lower it again by drawing reactive power, and raise a low voltage by feeding it in. `qCurve` says how it does that, and takes the place of `qMvar`:

| `qCurve` | What the inverter does |
|---|---|
| `"Q(V)"` | It goes by the voltage at its bus. From 0.97 to 1.03 pu, it does nothing. Above that, it draws more and more, and from 1.07 pu on all it can. Below, it feeds in just the same, down to 0.93 pu |
| `"cosPhi(P)"` | It goes by the power that it feeds in. Up to half of its rated power, it does nothing. Above that, the power factor falls evenly down to its lowest at the rated power, and it draws reactive power |
| Points of your own | Straight lines between pairs of a voltage in per unit and a share of `snMva`, such as `[[0.92, 0.44], [0.98, 0], [1.02, 0], [1.08, -0.44]]`. A positive share feeds in. Before the first point and after the last one, it stays the same |

Both named curves are those of VDE-AR-N 4105, the German rule for low voltage, as others describe them ([Q(V)](https://www.mdpi.com/2071-1050/13/8/4459), [cos φ(P)](https://solarliebhaber.de/ratgeber/pv-blindleistung-cos-phi-vorgaben)). The lowest power factor is 0.9, so at most 0.436 of `snMva` is reactive power with `"Q(V)"`. Up to 4.6 kVA, it is 0.95, which makes 0.312. The grid operator can ask for something else, and other countries have rules of their own.

```text
"cosPhi(P)"  cos φ = 1 - (1 - lowest cos φ) · (2 · pMw · scaling / snMva - 1)
             reactive power drawn = pMw · scaling · tan φ
```

- **`snMva`** is the rated power. Without it, the power that the inverter feeds in stands for it, and over time the highest one.
- **An inverter that feeds in nothing is off,** as solar plants are at night.
- **The active power stays the same,** even if both together are more than `snMva`. A real inverter that is too small for both feeds in less then.
- **`result.staticGenerator(name)`** says what it feeds in. A negative `qMvar` is drawn.
- **More reactive power means more current.** So the losses and the loading of the transformer are often higher with a curve.

## Equipment on a single phase

Most things in a home only use one of the three phases. So do small solar roofs, and cars that charge with up to 4.6 kW. `phase` of a load or static generator says which one: `"L1"`, `"L2"` or `"L3"`. `pMw` is still its whole power. Without `phase`, the power is spread evenly over all three. If nothing in service has a `phase`, all phases are the same, and the results are those of one circuit.

Otherwise, powerlib works out the currents of all three phases. They are the sum of three simpler sets (symmetrical components):

| Set | In a line | In a transformer |
|---|---|---|
| The usual one, in which each phase lags a third of a turn behind the one before | r + jx | As usual |
| The same in the opposite order | The same | The same, but it turns the phases the other way |
| The same current in all three phases. It comes back through the neutral | r0 + jx0 | As for [faults to earth](#faults-to-earth), without K_T |

Together, they are a grid with three nodes at each bus. powerlib [solves](#how-a-solution-is-found) it like any other, so taps, limits and inverters work as usual.

- **Voltages are those between a phase and the neutral at the same bus,** as a device gets them. 1 pu is 230 V in a grid with 400 V.
- **The neutral has a voltage drop too,** and that moves the other two phases. A car on L1 lowers the voltage of L1, and raises that of L2 or L3 a little. Solar does the opposite. So solar on L1 and a car on L2 can be worse than both on L1, and the lowest voltage of a year can come up on a sunny day.
- **External grids and generators** hold all three phases at the same voltage.
- **Three-phase inverters with `"Q(V)"`** go by the voltage of each phase on its own.

Two things about the grid decide how much the phases differ:

| | Where it is | If it is missing |
|---|---|---|
| How thick the neutral is | In `neutralPercent` of the line: its cross-section in percent of that of a phase, so 53 for a cable with 3x95/50 mm². r0 is then r · (1 + 300 / neutralPercent), and x0 is 4 · x. If you know these two, give them as `r0OhmPerKm` and `x0OhmPerKm` in its place | 100, which is as thick as the phases. With a thinner one, the voltages are worse |
| How the transformer is connected | In `vectorGroup`, such as "Dyn5" | "Dyn" if the low side has 1 kV or less, as is usual in Europe. With "Yyn", the phases drift further apart, and `mag0Percent` says how far |

`assumptions` lists what powerlib took for missing values. Where there is no neutral, such as at 20 kV, `phase` is refused, and the message says why.

| Result | What it says |
|---|---|
| `phases` | Voltage, current and power of L1, L2 and L3. Also at lines and transformers, at each end |
| `vmPu` of a bus | The usual set alone, which is close to the mean of the three |
| `unbalancePercent` of a bus | How uneven the phases are: the second set of the voltage divided by the first. Europe's standard for voltage quality, EN 50160, allows 2% |
| `neutralKa` of a line | The current in the neutral |
| `loadingPercent` | That of the busiest phase. In a line, also that of the neutral, if it is higher. A thinner neutral can carry less: maxIKa · (neutralPercent / 100)^0.6, so two thirds if it is half as thick. That fits the limits of cables in the standard DIN VDE 0276-603, and `assumptions` says so. Without `neutralPercent`, its limit is that of a phase |

**What this leaves out:** equipment between two phases, such as some welding machines. The split transformers of homes in North America. And a neutral that is also earthed along the street: some of its current then comes back through the earth, so real voltages are a little better.

### Phases that nobody knows

Hardly anyone knows which phase the electrician picked. With `phase: "unknown"`, `runUnknownPhases` finds out what that can lead to, for one moment or with `profiles` over time:

| | What it is |
|---|---|
| `draws` | The phases by chance, 1,000 times for one moment and 100 times over time |
| `typical` | The draw in the middle |
| `in95Of100` | 95 of 100 draws are no worse than this |
| `worst` | The worst draw. It gets worse the more often you draw |
| `inTurn` | The phases in turn along each street. The next one always goes where there is the least so far |
| `allOnOne` | All loads on the same phase, and all generation on one, be it the same or another |
| `evenly` | Everything spread over all three phases |

Each has the lowest and highest voltage of the grid, the busiest line and transformer, and the highest unevenness. Over time, it also says when each of them comes up. In `in95Of100`, `worst` and `allOnOne`, each of these is for itself, so they can come from different draws.

- **The same grid always gets the same draws.** Each phase only depends on the name of the equipment and the number of the draw. So if a thicker cable gives a better result, that is the cable and not luck.
- **More draws are more certain,** most of all for loadings. In sets of 100 draws for a village with 57 homes, the highest voltage in `in95Of100` was between 246 and 249 V, and the busiest transformer between 71 and 83%. In sets of 1,000, it was 247 to 248 V and 75 to 78%. So if a value is close to a limit, take more `draws`.
- **What has a known phase keeps it.** Only the rest is drawn. A battery without a `phase` goes with the solar at its bus.
- **Over time,** powerlib first estimates every step: near a solution, each voltage and current changes in proportion to each power. Then it calculates those that look worst, until no other looks any worse. [Compared with a calculation of every step](validation.md#unknown-phases), this finds the same values, with very few exceptions.
- **Inverters that go by the voltage** do not follow that rule. They start at one voltage, are at their limit at another, and are off at night. So each draw first calculates a few typical moments, from the highest demand to the most solar power. The estimate of a step then starts from the two that are closest to it.
- **Taps that move by themselves** go by what all three phases have in common. The estimate takes their positions from an even spread, and the calculation then moves them as usual.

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

It recognises a wrong solution by the sign of the determinant in each part of the grid, by a voltage below 0.7 pu, or by an angle across a line that is more than a quarter turn off. Then it raises the load from zero step by step.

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

## Over time

`runTimeSeries` calculates the grid for every step of some values over time, such as the 35,040 quarter hours of a year. Each moment is a steady state of its own, with the same results as from `runPowerFlow`. Only taps that [move by themselves](#taps-that-move-by-themselves) depend on the moment before, because they start where it has left them.

### How values become power

A load or generator follows the values that its `profile` names. Without a `profile`, it follows those that have its own name. Everything else stays the same all the time.

powerlib warns if that is most of the load. This easily happens with the homes in a file, because it usually only has their highest power. A home that draws 6 kW all year would use 53 MWh, and a real one needs about 3. So the warning compares loads at up to 1 kV with that, and says how to give them the values of "home".

| The values are | Power at each step |
|---|---|
| Without a unit | `pMw` · `scaling` · value |
| In percent, such as `"Shop (%)"` | `pMw` · `scaling` · value / 100 |
| A power, such as `"Shop (kW)"` | `scaling` · value |
| The energy in each step, such as `"Shop (kWh)"` | `scaling` · value / length of the step, so 5 kWh in a quarter hour are 20 kW |
| Any of these, for equipment that names them as its `profile` and has `mwhPerYear` | `scaling` · `mwhPerYear` / 8,760 h · value / mean of all values |

- **Reactive power** keeps the ratio of `qMvar` to `pMw`, unless it has values of its own, such as `"Shop (kvar)"`.
- **Steps of different lengths** fit together. An hourly value counts for four quarter hours.
- **Values for one day** count for every day, and those for a week for every week. Values from another year go by the date.
- **Missing values:** gaps of up to an hour are filled evenly between the values around them. Longer ones are left out. `hoursWithoutValues` counts them, and `gaps` says when they are and which values are missing.
- **When the clock changes,** nothing is moved. The day in March has 23 hours and the one in October 25, if the file has them that way.
- **In a CSV file,** `readProfiles` finds out by itself how dates and numbers are written. `notes` says what was not clear, such as whether 1.200 means 1.2 or 1,200. It turns the readings of a meter, which only ever go up, into the energy of each step.

### Batteries

Over time, powerlib works out what a battery does before it calculates the grid. That is possible because it only depends on the battery's own home: everything else at the same bus, added up over all three phases, as one meter does.

| `charging` | What the battery takes |
|---|---|
| `"own solar"`, the default | All the solar power that the home does not use, as soon as there is any |
| `"solar peak"` | Only the part of it that is above a certain power. For each day, powerlib looks for the lowest one with which everything above it still fits in. Once the battery is full, it looks for a new one for the rest of the day |
| Hours, such as `"00:00-05:00"` | As much as it can from the grid in these hours, until it is full. At all other times, the same as with "own solar" |

With all of them, it covers what the home needs beyond its solar power, and never feeds into the grid.

```text
content = content + power · hours · √(efficiencyPercent / 100)    while it charges
content = content - power · hours / √(efficiencyPercent / 100)    while it feeds in
```

| If you do not say it | powerlib takes |
|---|---|
| `snMva`, its highest power in and out | Enough to fill it up in two hours, so 5 kW for 10 kWh |
| `efficiencyPercent`, how much of the energy comes back out | 90 |
| `phase` | That of the static generators at its bus, as if they shared an inverter. All three if there are none, or if they are on different ones. `"all"` is always all three |

`assumptions` names these values. Others hardly change the results: with them, a home with 4.6 kW of solar and a 10 kWh battery uses 59% of its solar power itself. With 80 or 95% and with 2.5 or 10 kW, it is 58 to 61%.

- **It ends with as much as it has started with,** as if the same time came again and again. So nobody has to say how full it is at the start.
- **Several batteries at one bus:** equal ones share what is there, as if each had a home of its own. Different ones take turns, and the next one gets what is left.
- **Several homes at one bus:** the battery covers all of them together, and `assumptions` says so.
- **Values of your own,** in its `profile`, take the place of `charging`. They are positive while it charges. Values without a unit multiply `pMw`, or `snMva` without one. powerlib follows them even if the battery could not hold that much.
- **Where a value of its home is missing,** it does nothing and keeps what it has.
- **If powerlib skips steps,** it still works out every one for the batteries.
- **At a single moment,** it does nothing unless it has a `pMw`.

`ownUse()` counts the solar power that homes use at once or put into their battery, and divides it by all that their roofs make. So what a battery loses counts as used.

**"solar peak" is the best case,** because it knows how sunny each day will be. In a trial with the simplest forecast, which says that today will be like yesterday, about half of the effect was left on sunny days, and nothing at the worst moment of the year.

### Limits on feed-in

A static generator with `maxFeedInPercent` may only feed in that share of its size. This counts where its home meets the grid, as in the German law: what the loads and batteries at the same bus draw comes first, added up over all three phases.

```text
room  = maxFeedInPercent / 100 · size + what loads and batteries there draw      at least 0
share = room / what the limited static generators there could make               at most 1
```

Each of those static generators then makes this share of what it could. None of that depends on the voltage, so powerlib works it out before it calculates the grid, and after it has worked out the batteries. They charge as if there was no limit.

| The limit is a share of | When |
|---|---|
| `pMw` | Nearly always. It is the size of the solar panels |
| What 1 stands for in the built-in values | There is only `mwhPerYear`, or a `pMw` that does not fit it. With "solar" and 10 MWh a year, the size is 10 kW |
| `snMva`, or else the highest power over time | Values of your own are in kW or kWh, or there is an `mwhPerYear` with them, and their highest one is not between 10 and 130% of `pMw`. `assumptions` names the size if it had to be the highest power |

- **Several at one bus** share their limits, and each gives up the same share of its power. What a static generator without a limit makes there does not count.
- **Several homes at one bus** count as one building. That is right if all of them have the same roof. If only some have one, the others use up what would be held back, so less gets lost than in reality. powerlib warns about that.
- **Without a load or battery at its bus,** the limit counts for all that it makes. That is how it works for a solar or wind park, and `assumptions` says so.
- **Homes can reach their limit even with a battery that waits for the sunniest hours.** It only has room for what it gave its home since it was last full. With 3.5 MWh a year, that is mostly about 3 kWh a day in summer, whether the battery has 5 or 40 kWh. So in a village with 10 kW of solar on each home and a limit of 60%, the transformer reaches 84% both without batteries and with 10 kWh at every home. If the homes use 8 MWh a year, it is 73% with the batteries.
- **Its inverter stays as large as it is.** So a `qCurve` goes by the rating of the whole roof, and not by what is left of it.
- **If powerlib skips steps,** it still works out every one for `heldBack`. `energy.heldBackMwh` and the months are estimates then, like all other energies.
- **At a single moment,** `pMw` is both the size and what the roof could make. `heldBackMw` in its results says how much of that is held back.
- **Short circuits** stay the same.

**Roofs that follow "solar" lose less than real ones.** While one of the three plants behind it is above a limit, another one is often below it, and the mean hides that: of all quarter hours in which at least one of them makes more than 60% of its size, the mean makes less in 46%. `heldBackByDirection()` works out the same limits once more with "solar south", "solar east" and "solar west" in place of it. `directions` has the loss if all of them faced that way, and `evenly` the mean of the three, which is the loss if the same number faced each way. The grid itself hardly notices the difference: in a village with 57 homes, the transformer reached the same loading either way.

In a trial with the 26 measured homes behind the built-in year, each with a south roof of 5 kW, a battery with 5 kWh and a limit of 50%, 7.3% of the solar energy got lost. A [study of 74 homes](https://solar.htw-berlin.de/wp-content/uploads/WENIGER-2016-Klug-gespeichert-statt-abgeregelt.pdf) by HTW Berlin has about 8%.

### What gets counted

- **Every step counts with its full length,** so with quarter hours, `hoursOverloaded` goes in steps of 0.25.
- **`hoursOverloaded`** counts a moment once, however many lines and transformers are above the limit then. The same goes for buses in `hoursAbove` and `hoursBelow`.
- **A moment without a solution** counts in `hoursWithoutSolution` and nowhere else. `firstFailure` says when the first one was, and why.
- **With `longestMs` or `every`,** one step stands for the ones after it. With one in five, the hours above a limit were off by up to 7% in a trial, the highest loading by 0.7 percentage points, and the losses by 0.4%.

### The built-in year

`germany2019` from `powerlib/profiles` has the quarter hours of a real year, for when there are no measurements. All of it is from Germany in 2019, so sun, cold and wind fit together.

| Name | What it is | Usual size |
|---|---|---|
| "home" | The mean of 26 measured homes near Hamelin | `mwhPerYear: 3` |
| "heat pump" | The mean of 7 measured heat pumps in the same place. They take heat from water with 10 to 12 °C. Those that use the air outside need more on cold days | `mwhPerYear: 4.5` |
| "electric car" | The mean of 200 simulated cars that charge at home with 3.7 kW as soon as they arrive | `mwhPerYear: 2` |
| "single car" | 50 of these cars, another one for each load. They charge with full power until they have what they need | `pMw`: the power of the charger, such as 0.0037. Without `mwhPerYear`, each needs 2 MWh |
| "solar" | The mean of the next three, which suits many roofs together. 1 MW of panels feeds in 997 MWh | `pMw`: the power of the panels |
| "solar south" | A measured plant with a slope of 30°. It is a very good one, with 1,153 MWh | The same |
| "solar east", "solar west" | Two measured plants with a slope of 10°, with 908 and 930 MWh | The same |
| "German load" | The load of all of Germany | `pMw`: the highest of the year |
| "German solar", "German onshore wind", "German offshore wind" | What all of Germany feeds in for each installed MW. A single plant has higher peaks, so a grid with less than 60 kV that follows "German solar" gets a warning | `pMw`: the installed power |

**Averages hide peaks.** Homes do not all draw their highest power at the same moment. So the mean of many suits a transformer with 50 homes, but not the last cable to three of them. In the same measurements, the highest quarter hour was this many times the mean of the year:

| | One | 3 | 5 | 10 | 20 | Built in |
|---|--:|--:|--:|--:|--:|--:|
| Homes | 15.9 | 7.9 | 6.0 | 4.3 | 3.4 | 3.2 |
| Heat pumps | 19.6 | 9.9 | 7.1 | | | 5.8 |

For a few homes, calculate one moment with the power that can come together, or use measurements of your own. From about 20 homes on, the built-in year comes close, and a moment in which all of them have their full power says little.

**Single cars show when several charge at once.** With 3.7 kW and 2 MWh a year, this many do in the highest quarter hour of the year, on average of 100 random groups:

| Chargers | 3 | 5 | 10 | 20 | 50 |
|---|--:|--:|--:|--:|--:|
| With "single car", so many charge at once | 3 | 4 | 6 | 9 | 17 |
| With "electric car", they draw as much as | 0.9 | 1.5 | 2.9 | 5.8 | 14 |

Equipment on a single phase is usually a single charger, so powerlib warns if it follows "electric car".

The 50 cars charge at the same times as the 200 they come from: the share of each hour of the day, weekday and month is the same within 0.4 percentage points. With more energy, a car takes longer, and what it needs at the end of the year, it gets in January. From the 51st load on, the same cars come again, a week later each time.

[The notices](../THIRD-PARTY-NOTICES) name the sources, and [profiles.py](../tools/reference/profiles.py) has every step.

### What a calculation over time leaves out

- **How the things in a home spread over the three phases.** With "home", each phase gets a third. In the same measurements, the busiest phase of a home has 45% of its energy. In a trial with 57 homes, measured ones instead of "home" lowered the lowest voltage by another 4 to 8 V. Where every second home also had a charger, it was 1 to 2 V, because the chargers matter more.
- **What batteries can do beyond this,** such as plan ahead for prices that change every hour, react to the voltage, or serve a whole street. They can follow values of your own for that. What they use themselves, how they age, and a reserve for power cuts are left out too.
- **Limits on feed-in that come and go,** such as signals of the grid operator, limits for each phase, and roofs that feed in less when the voltage gets high. A limit in kW works if you turn it into a share of `pMw`.
- **How long a tap changer waits** before it moves. Real ones mostly react within minutes, so it hardly shows in quarter hours.

## Short circuits

`runShortCircuit` follows the standard IEC 60909-0 in its edition of 2016. It replaces everything that feeds a fault with one voltage at the fault itself, behind the impedance of the whole grid. Fixed factors stand for how the grid is loaded, so loads, shunts and the charging of lines do not count. Only for [faults to earth](#faults-to-earth), the capacitance of lines does.

| Result | What it is | In the standard |
|---|---|---|
| `ikssKa` | The current right after the fault | Ik'' |
| `ipKa` | Its first peak | ip |
| `ithKa` | The steady current that heats equipment just as much in `tkS` seconds | Ith |
| `skssMva` | The short-circuit power, √3 · `vnKv` · `ikssKa`, only for `"3ph"` | Sk'' |
| `ikEarthKa` | What flows into the earth, only for `"2ph-earth"` | IkE2E'' |
| `rkOhm`, `xkOhm` | The impedance from the fault to all sources together | Zk |
| `rk0Ohm`, `xk0Ohm` | The same for a current that comes back through the earth, only for faults to earth | Z(0) |

Every bus has these results. So has the open end of a line, in `openEnds`, because it still has voltage. The lowest current of a grid can be there.

Left out are the current at the moment when a breaker opens, and the currents in single lines and transformers. Without the part that fades, a breaker never has to interrupt more than `ikssKa`, so checking it with that is on the safe side.

### The current

```text
U = c · vnKv / √3 + |Z| · what inverters add
Z = rkOhm + j xkOhm, Z0 = rk0Ohm + j xk0Ohm

c   "max": 1.1, or 1.05 up to 1 kV with lvTolPercent 6
    "min": 1, but up to 1 kV 0.9, or 0.95 with lvTolPercent 6
```

| `fault` | Between | `ikssKa` |
|---|---|---|
| `"3ph"` | Three phases | U / \|Z\| |
| `"2ph"` | Two phases | √3 / 2 · U / \|Z\| |
| `"1ph"` | One phase and earth | 3 · U / \|2 · Z + Z0\| |
| `"2ph-earth"` | Two phases and earth | √3 · U · \|Z0 - a · Z\| / (\|Z\| · \|Z + 2 · Z0\|), the higher one for a = -1/2 ± j √3/2. `ikEarthKa` is 3 · U / \|Z + 2 · Z0\| |

### What counts as impedance

- **Lines** have no capacitance and no leakage. For `"min"`, their resistance is that of the hot conductor, `rOhmPerKm · (1 + 0.004 · (endtempDegree - 20))`.
- **Transformers** have no iron losses and no no-load current, and their taps are at `tapNeutral`. For `"max"`, the impedance is multiplied by K_T. With three windings, each pair has its own K_T. If the rated power is unknown, as with the 9,999 MVA of some files, K_T is 1.
- **An external grid** has `c · vnKv² / sScMaxMva` as the size of its impedance, or the same with `sScMinMva`. `rxMax` and `rxMin` are its resistance divided by its reactance.
- **A generator** has the reactance `xdssPu · vnKv² / snMva` and the resistance `rdssOhm`, both with its own `vnKv` and multiplied by K_G.
- **A motor** has `vnKv² / (lrcPu · rated MVA)`, where the rated MVA are `pnMechMw / (cosPhiN · efficiencyNPercent / 100)`. It only counts for `"max"`, because it may be off.
- **An asynchronous generator,** as in some wind turbines, counts like a motor of the same size: `vnKv² / (lrcPu · snMva)`, with the `vnKv` of its bus. With `"async_doubly_fed"`, an inverter carries a part of its power, and the impedance is `√2 · kappa · vnKv / (√3 · maxIkKa)`. For both, `rx` is the resistance divided by the reactance. They only count for `"max"`, because there may be no wind.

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

**Inverters** that carry all of the power limit their current themselves, so they have no impedance. Each one adds `k · snMva / (√3 · vnKv)` at its own bus. At another bus it is less, by the impedance between the two buses divided by the one at the fault. The sizes of all currents are added up, whatever their angles are. Batteries count as inverters as well, whether they are full or empty. Inverters do not count for `"min"`. For one phase at earth, they only count where [a star point is earthed](#faults-to-earth).

### Faults to earth

A current to earth flows in all three phases at once, and comes back through the earth or a fourth conductor. It only flows where something leads to earth:

- **Star points of transformers** with an N in `vectorGroup`, such as at the low-voltage side of Dyn5. `rnLvOhm` and `xnLvOhm` are a resistor or coil between star point and earth. They count three times, because the currents of all three phases meet there. Each transformer in parallel has its own.
- **External grids.** Their reactance to earth is `x0xMax` times the usual one, and `r0x0Max` is the resistance divided by that reactance. In place of `x0xMax`, `ik1MaxKa` can say how much current they deliver from one phase to earth. 0 means that they are not earthed.
- **Earthing transformers,** with `r0Ohm + j x0Ohm + 3 · (rnOhm + j xnOhm)`.
- **The capacitance of lines,** `c0NfPerKm`. It lets little current through, which only shows where nothing else does.

The star points of generators count as not earthed, which `assumptions` lists. What flows through one fades within moments, so the current right after the fault would not tell whether a fuse trips.

| Winding | What it does with a current to earth |
|---|---|
| YN | Lets it in, if it can go on inside: through another YN, a delta winding, or the core with `mag0Percent` |
| ZN | Lets it in, whatever the other windings are |
| D | Nothing gets in from its own bus. A current from another winding ends in it |
| Y, Z | Nothing gets through |

The impedance of transformers comes from `vk0Percent` and `vkr0Percent`, and is multiplied by the same K_T as the usual one. Like `vkPercent`, `vk0Percent` can be negative. In YNyn0d5 with two windings, the delta winding is inside and has no bus. `mag0Percent` stands for it then.

**If no star point is earthed,** or only through a coil that makes up for the capacitance of the lines, `isUnearthed` is true. So little flows then that the grid can often stay in service, so this is no short circuit. The voltages between the phases stay as they are, so inverters do not notice such a fault and add nothing.

With a resistor at the star point, they hardly notice it either. But that is a short circuit, so powerlib counts them as in any other. This is on the safe side for the highest current: in a 20 kV grid with 22 MW of solar power, they add 5 to 10% that way, and less than 0.4% in a power flow with one phase at earth.

Hardly any file has all of these values. This is what powerlib takes for missing ones, and `assumptions` lists them:

| Missing | What stands in for it |
|---|---|
| `vk0Percent` | The usual resistance and 0.95 times the usual reactance, as in the example of the standard. A tenth of `vkPercent` with a zigzag winding |
| `neutralPercent`, or `r0OhmPerKm` and `x0OhmPerKm` | 4 times the usual resistance and reactance. Up to 1 kV, that is a neutral as thick as the phases, so `neutralPercent` 100. With a thinner one, less current flows. Lines above 1 kV have none, so powerlib also tries the usual values as they are |
| `c0NfPerKm` | `cNfPerKm` for cables, and half of it for overhead lines, which have less than 50 nF per km |
| `mag0Percent` | No current through the core. powerlib tries 300 as well |
| `r0x0Max` | 0.1 |
| `rnHvOhm` and the like | 0, a direct connection |

Where powerlib tries two values and a current changes by more than 5%, the value has to be known. There is no usual value for `vectorGroup`, for `x0xMax`, and for `mag0Percent` with a delta winding inside. Such currents are `NaN`, and `missing` says what to look up. The other buses have results nevertheless.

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

If an external grid has no `rxMax`, 0.1 stands in for it. The real ratio can be lower, and then the first peak is up to 15% higher. Where that can be too much for the switchgear, the answer says so.

## Grids from files

`readGridFile` turns a file into a grid with powerlib's own fields. Its `notes` say what was converted or left out.

### Files from pandapower

It reads what pandapower 2.0 or newer has saved with `to_json`. Open older files in a newer version first, and save them again.

| In the file | In powerlib |
|---|---|
| Buses, lines, transformers, loads, motors, static generators, generators, external grids, shunts, switches | The same |
| Storage | Battery, if `max_e_mwh` is above `min_e_mwh`. It [charges by itself over time](#batteries), unless the file has values for it. At a single moment, it has the power that is in the file. Without a size, it is a load |
| Load or static generator with another power on each phase | One for each phase that has any. It is spread evenly if it is connected between two phases (`type` is "delta"), or above 1 kV, unless `x0x_max` of the external grid says that there is a neutral |
| SVC | Generator without active power, with the limits of its firing angle. If the file says that this angle stays the same, a shunt |
| STATCOM | Generator without active power, and without limits, because the file has none. If the file says that its inner voltage stays the same, a generator behind a line |
| Ward, which stands for the grid behind a bus | Load and shunt. An extended ward also has a generator behind a line, at a bus that is no real place |
| DC line | Generator at each end |
| Impedance between two buses, or closed switch with an impedance | Line. An impedance that joins two voltages is a transformer |
| Values that differ for each tap position or shunt step | Those of the present position, which cannot be changed then |
| Controllers of tap changers (`DiscreteTapControl`) | The taps of their transformers [move by themselves](#taps-that-move-by-themselves), which pandapower only does with `run_control=True` |
| Controllers of inverters (`DERController`) | Left out, because the file does not hold their curve. Give the static generators a `qCurve` |
| Values over time, either of controllers (`ConstControl` with `DFData`), or as SimBench saves them | `profiles`, which loads and generators [follow over time](#over-time). At a single moment, they have the power that is in the file |
| Other controllers | Left out. What they control stays as it is in the file |
| Costs, measurements and coordinates | Left out without a note |

- **Short circuits** use what the file says about its equipment. Storage, wards, DC lines, SVCs and STATCOMs feed none. A value that cannot be right, such as a rated power of 0, counts as missing.
- **Faults to earth** also use the standard types in the file, for what the equipment itself does not say. The number of a vector group such as Dyn5 is left out if the file has another phase shift. Before version 3.4, `mag0_percent` was a ratio, so it is converted. pandapower has one star-point impedance for all transformers in parallel, and powerlib gives each its own.
- **How thick the neutral is** comes from the name of the cable in `std_type`, if a line up to 1 kV has no `r0_ohm_per_km`. Four equal wires, as in "NAYY 4x150", are `neutralPercent` 100. "NAKBA 3x95/50" is 53, and `notes` say so. Less than a quarter, as in "3x95/16", is only a screen. Such a name says nothing, and then powerlib assumes 100.
- **Two vector groups** of pandapower's standard types are left out, so powerlib asks for them: Yy0 of those for 220 and 380 kV, and YN0yn0yn0 of those with three windings. Real ones are connected in many ways, and with Yy0 no current to earth would get through at all.
- **What powerlib cannot calculate,** such as a DC grid or a series capacitor with a controlled reactor (TCSC), makes it refuse the file and say what it is. The results would be wrong without it. It only accepts such equipment if it is out of service.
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
- **Taps that move by themselves.** They end at the same positions as with a `DiscreteTapControl` for each transformer, apart from these cases:
  - pandapower also moves the taps of a transformer that is open at one end, although that changes nothing.
  - It does the same if an external grid holds the voltage from another bus that a closed switch joins, or if a generator with `slack` holds it.
  - With three windings, and the taps at one of the two lower voltages, it moves them the wrong way to hold the other one.
  - It moves the taps of one `level` after the other. In powerlib, all of them move together.
  - If the band is narrower than one step, it can end with an error. powerlib ends with a warning.
- **The cable NAYY 4x120 SE.** pandapower's resistance is 11% too low. powerlib has 0.253 ohm per km, as in cable catalogues.
- **Standard overhead lines for 220 and 380 kV.** pandapower mixes the reactance of a bundle with the resistance and current limit of a single conductor. powerlib has the data of the whole bundle, under names such as `490-AL1/64-ST1A 4-bundle 380.0`.
- **Reactive limits.** Once pandapower has stopped a generator at a limit, it never lets it hold its voltage again. That can leave generators at a limit that contradicts their voltage, or end without a solution where there is one.
- **Equipment on a single phase.** powerlib gives the same results for each phase as pandapower's `runpp_3ph`, apart from these cases:
  - In pandapower, the voltage of an external grid and the core of a transformer give way a little if the phases differ. powerlib leaves both out. In the IEEE's test grid for low voltage in Europe, that made up to 0.14 V difference.
  - The loading of a line also counts its neutral in powerlib.
  - powerlib also calculates transformers with a zigzag winding or with three windings here.
  - A static generator on all three phases feeds in nothing in pandapower, unless its `type` is "wye".
  - With a shunt, pandapower lets the current that all three phases have in common into the earth. In powerlib, only a neutral brings it back.
- **Static generators.** With reactive limits on, pandapower limits these too. In powerlib their reactive power is always the given one, or that of their `qCurve`.
- **Inverters that set their reactive power.** They do the same as with pandapower's `DERController`, apart from three things:
  - pandapower's go on feeding in or drawing reactive power when they have no active power. In powerlib, they are off then.
  - pandapower multiplies their reactive power by `scaling`. In powerlib, that only counts for the active power, because the curve goes by the rated power.
  - pandapower stops as soon as the reactive power changes by less than 0.001% from one round to the next. powerlib solves the grid and the curves together, to the same accuracy as everything else.
- **Generators at the bus of an external grid.** pandapower lets them supply all of the reactive power there, unless limits are on. powerlib always stops them at their limits.
- **A transformer next to a bus that is out of service.** pandapower finds no solution for some grids where this cuts off supply. powerlib solves them.
- **Loads that depend on the voltage.** pandapower takes the average shares of all loads at a bus, and applies them to everything there, even to generation. If a closed switch joins two buses, it takes those of one bus for both. powerlib applies the shares of each load to that load only.
- **SVCs.** pandapower ignores the limits of the firing angle. In powerlib, an SVC stops at them if `enforceReactiveLimits` is on. It feeds in the same from then on, while a real one would feed in less at a lower voltage.
- **STATCOMs.** pandapower also calculates what a STATCOM loses in its own resistance. powerlib leaves that out.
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
- **Asynchronous generators.** pandapower counts them in the lowest currents too. If something else feeds the fault at the same bus, it forgets that. At the bus of a doubly fed one, it takes the kappa of this generator for the peak of the whole current.
- **Buses with exactly 1 kV** are low voltage in the standard. pandapower counts them as medium voltage, which makes 10% difference in the lowest current.
- **A generator with a transformer of its own.** `powerStationTrafo` is enough for powerlib. pandapower also needs `power_station_unit` at the transformer, and otherwise applies both corrections.
- **An empty `oltc` or a missing `pt_percent`.** powerlib takes "no" and 0. pandapower takes "yes", and the last tap position.
- **Transformers whose impedance depends on the tap position.** The standard wants the one in the middle position. A file only tells powerlib the present one, which made up to 3% difference in the tests. pandapower mixes both.
- **Impedances and extended wards.** powerlib only counts the impedance itself. pandapower also counts its shunt values, and takes an extended ward as a way for the current.
- **Single-phase generators** count like others in powerlib. pandapower leaves them out.
- **DC lines** feed nothing in powerlib. pandapower stops with an error.

The next ones are only about faults from one phase to earth. pandapower has no peak and no heat for them, and no faults from two phases to earth.

- **Inverters.** pandapower adds their current as in a fault between three phases. In a 20 kV grid with 153 solar plants and no earthed star point, that makes up to 3.7 times as much. powerlib adds nothing there, and a power flow with one phase at earth [confirms that](validation.md#how-results-are-checked).
- **Parts of a grid without any way to earth.** They [make pandapower's currents wrong](https://github.com/e2nIEE/pandapower/issues/3337) in other parts too, by up to 97%.
- **Zigzag windings.** pandapower [has a wrong factor](https://github.com/e2nIEE/pandapower/pull/3207) for Yzn. It takes Zd as earthed, and powerlib only with an N.
- **A star point with a resistor or coil in YNyn.** pandapower [divides its impedance](https://github.com/e2nIEE/pandapower/issues/3206) between both sides of the transformer. In powerlib, each star point has its own.
- **Generators.** pandapower gives each a way to earth that is not in its data. powerlib does not.
- **The core of a transformer with three windings.** pandapower leaves it out. powerlib needs `mag0Percent` if there is no delta winding.
- **An impedance with shunt values to earth** has them at both ends or not at all in powerlib. A note says so if they are left out.
- **Missing data.** pandapower stops with an error. powerlib takes usual values where they hardly matter, and says what is missing where they do.
