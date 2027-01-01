import { describe, expect, test } from "vitest";
import { type LoadInput, Network, type Profiles, runTimeSeries, type TimeSeriesResult } from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";

/** Four hours in which every load is on for another one, as long as its energy lasts. */
const MACHINES: Profiles = {
  values: { sun: [0, 1, 1, 0] },
  stepMinutes: 360,
  single: { machine: (number, hoursPerYear) => [0, 1, 2, 3].map((step) => (step === number ? hoursPerYear / 2190 : 0)) },
  typical: { machine: { about: "The machines are made up.", mwhPerYear: 2.19 } },
};
const grid = (loads: readonly LoadInput[], more: object = {}): Network => Network.fromJSON({
  buses: [{ name: "Busbar", vnKv: 0.4 }], externalGrids: [{ bus: "Busbar" }], loads: [...loads], ...more,
});
const run = (loads: readonly Partial<LoadInput>[], profiles: Profiles | readonly Profiles[] = MACHINES): TimeSeriesResult =>
  runTimeSeries(grid(loads.map((load, i) => ({ name: `Machine ${i}`, bus: "Busbar", profile: "machine", ...load }) as LoadInput)), { profiles });
/** What each load draws at every step, in kW. */
const drawn = (result: TimeSeriesResult): number[][] =>
  Array.from(result.network.loads, ({ id }) => [0, 1, 2, 3].map((step) => {
    const { pMw, scaling } = result.networkAt(step).loads.get(id);
    return Number((1000 * pMw * scaling).toPrecision(6));
  }));

describe("loads that each have values of their own", () => {
  test("get them by their number among those with this profile", () => {
    const result = run([{ pMw: 0.002 }, { name: "Home", pMw: 0.001, profile: undefined }, { pMw: 0.002, mwhPerYear: 1.095 }]);
    // The energy of a usual one takes half the time at 2 kW, and the other load says how much it needs.
    expect(drawn(result)).toEqual([[1, 0, 0, 0], [1, 1, 1, 1], [0, 0.5, 0, 0]]);
    expect(result.energy.loadsMwh).toBeCloseTo((6 * (1 + 4 + 0.5)) / 1000, 12);
    expect(result.assumptions).toEqual([
      "The machines are made up.", 'There are no values for Load "Home", so the power stays the same all the time.',
    ]);
  });

  test("keep them if another one is out of service", () => {
    const [all, without] = [true, false].map((inService) => drawn(run([{ pMw: 0.002 }, { pMw: 0.002, inService }, { pMw: 0.002 }])));
    expect(all[2]).toEqual([0, 0, 1, 0]);
    expect(without[2]).toEqual(all[2]);
  });

  test("keep their ratio of reactive power, and multiply it all with scaling", () => {
    const network = run([{ pMw: 0.002, qMvar: 0.001, scaling: 3 }]).networkAt(0);
    expect(network.loads.get("Machine 0")).toMatchObject({ pMw: 0.001, qMvar: 0.0005, scaling: 3 });
  });

  test("come from the first source that has the name", () => {
    const own: Profiles = { values: { machine: [0.1, 0.2, 0.3, 0.4] }, stepMinutes: 360 };
    expect(drawn(run([{ pMw: 0.001 }], [own, MACHINES]))).toEqual([[0.1, 0.2, 0.3, 0.4]]);
    expect(drawn(run([{ pMw: 0.002 }], [MACHINES, own]))).toEqual([[1, 0, 0, 0]]);
  });

  test("need a power, and no more energy than it can give", () => {
    const message = (...loads: ReadonlyArray<Partial<LoadInput>>) => () => run(loads);
    const needed = '"machine" needs pMw, the power while it is on, such as 0.0037 for 3.7 kW.';
    expect(message({ mwhPerYear: 2 })).toThrow(`Load "Machine 0": ${needed}`);
    expect(message({ pMw: 0 }, { pMw: 0 })).toThrow(`Load "Machine 0": ${needed} The same goes for Load "Machine 1".`);
    expect(message({ pMw: 0.0037, mwhPerYear: 2000 })).toThrow(
      'Load "Machine 0": with pMw 0.0037, it can use at most 32.4 MWh in a year, and not 2,000. ' +
        "pMw is in MW and mwhPerYear in MWh, so 3.7 kW is 0.0037 and 2000 kWh is 2.",
    );
    expect(message({ pMw: 0.0001 })).toThrow("with pMw 0.0001, it can use at most 0.876 MWh in a year, and not 2.19.");
  });

  test("are only loads", () => {
    const sun = grid([{ bus: "Busbar", pMw: 0.002, profile: "machine" }], {
      staticGenerators: [{ name: "Roof", bus: "Busbar", pMw: 0.01, profile: "machine" }],
    });
    expect(() => runTimeSeries(sun, { profiles: MACHINES })).toThrow('Static generator "Roof": "machine" only has values for loads.');
    expect(() => run([{ pMw: 0.001, profile: "machines" }])).toThrow('there are no values named "machines". There are values for "machine" and "sun".');
  });

  test("have to fit the other values", () => {
    const short = { ...MACHINES, single: { machine: () => [1, 2] } };
    expect(() => run([{ pMw: 0.002 }], short)).toThrow('"machine" in single has to make 4 values, as many as the others, got 2.');
  });
});

describe("single cars", () => {
  const charging = (...loads: ReadonlyArray<Partial<LoadInput>>): TimeSeriesResult =>
    run(loads.map((load, i) => ({ name: `Charger ${i}`, profile: "single car", ...load })), germany2019);

  test("charge at other times with the full power", () => {
    const year = charging({ pMw: 0.0037 }, { pMw: 0.0037 }, { pMw: 0.011, mwhPerYear: 3 });
    expect(year.warnings).toEqual([]);
    expect(year.energy.loadsMwh).toBeCloseTo(7, 6);
    // All three are on at once at some time.
    expect(year.highestPower.loadsMw!.value).toBeCloseTo(0.0184, 9);
    expect(year.assumptions).toEqual([
      'The values of "single car" are built in: 50 simulated cars in Germany that charge at home as soon as they arrive, ' +
        "another one for each load. Without mwhPerYear, each needs 2 MWh a year.",
    ]);
  });

  test("are not several cars at once, and have no wrong unit", () => {
    expect(charging({ pMw: 0.022 }).warnings).toEqual([]);
    expect(charging({ pMw: 0.111 }).warnings).toEqual([
      'Load "Charger 0": pMw is 0.111, but a usual "single car" has up to 0.022. If this is several at once, "electric car" has the mean of many.',
    ]);
    expect(charging({ pMw: 3.7 }, { pMw: 3.7 }).warnings).toEqual([
      'Load "Charger 0": pMw is 3.7, but a usual "single car" has up to 0.022. It is in MW, so 3.7 kW is 0.0037. The same goes for Load "Charger 1".',
    ]);
  });

  test("fit better than the mean of many cars for a single charger", () => {
    const warningsFor = (...loads: Array<Partial<LoadInput>>): readonly string[] =>
      run(loads.map((load) => ({ profile: "electric car", ...load })), germany2019).warnings;
    expect(warningsFor({ pMw: 0.0037 })).toEqual([
      'Load "Machine 0": with "electric car" and pMw 0.0037, it uses 6.94 MWh a year. A usual one needs about 2. If it is a single one, "single car" fits better.',
    ]);
    // On a single phase, it hardly stands for many, whatever its energy is.
    expect(warningsFor({ pMw: 0.0037, phase: "L1" }, { mwhPerYear: 2, phase: "L2" }, { mwhPerYear: 2 })).toEqual([
      'Load "Machine 0": "electric car" is the mean of many, but equipment on a single phase is usually a single one. "single car" fits better. ' +
        'The same goes for Load "Machine 1".',
    ]);
    // There are no values for a single home.
    expect(warningsFor({ mwhPerYear: 3, phase: "L1", profile: "home" })).toEqual([]);
  });
});
