import { describe, expect, test } from "vitest";
import {
  type BatteryInput, builtInEngine, type ConvergedPowerFlow, type GridInput, Network, type PowerFlowOptions, type Profiles, runOutages,
  runPowerFlow, runShortCircuit, runTimeSeries, runUnknownPhases, type StaticGeneratorInput, type TimeSeriesOptions,
  type TimeSeriesResult,
} from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";
import { buildTimetable } from "../../src/profiles/timetable.ts";

/** A home that needs 1 kW, with a 10 kW roof at the end of a cable. */
const HOME = {
  buses: [{ name: "Village", vnKv: 0.4 }, { name: "Home", vnKv: 0.4 }],
  externalGrids: [{ name: "Grid", bus: "Village" }],
  lines: [{ name: "Cable", fromBus: "Village", toBus: "Home", lengthKm: 0.3, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27 }],
  loads: [{ name: "Needs", bus: "Home", pMw: 0.001, profile: "needs" }],
  staticGenerators: [{ name: "Roof", bus: "Home", pMw: 0.01, profile: "sun" }],
} satisfies GridInput;
const ROOF = HOME.staticGenerators[0];

type Change = Omit<Partial<GridInput>, "staticGenerators"> & { roof?: Partial<StaticGeneratorInput>; more?: readonly StaticGeneratorInput[] };
/** With one change to the roof, and maybe with more static generators. */
function homeWith({ roof = {}, more = [], ...others }: Change = {}): Network {
  const grid = { ...HOME, ...others, staticGenerators: [{ ...ROOF, maxFeedInPercent: 60, ...roof }, ...more] };
  return Network.fromJSON(JSON.parse(JSON.stringify(grid)));
}
const rounded = (kw: number): number => Math.round(kw * 1e9) / 1e9 + 0;
/** The same with all numbers in it rounded, because 10 kW held back to 7 are not 7 kW in the last digit. */
const allRounded = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, each: unknown) => (typeof each === "number" ? rounded(each) : each)));

describe("at one moment", () => {
  function solve(network: Network, options: PowerFlowOptions = {}): ConvergedPowerFlow {
    const result = runPowerFlow(network, { toleranceMva: 1e-12, ...options });
    if (!result.converged) throw new Error(result.reason);
    return result;
  }
  /** What each static generator feeds in and what its limit holds back, in kW. */
  const kwOf = (network: Network, options?: PowerFlowOptions): Array<[number, number | undefined]> =>
    solve(network, options).staticGenerators.map(({ pMw, heldBackMw }) => [rounded(pMw * 1000), heldBackMw && rounded(heldBackMw * 1000)]);
  const battery = (pMw: number): BatteryInput[] => [{ name: "Battery", bus: "Home", capacityMwh: 0.01, pMw }];

  test.each<[string, Change, Array<[number, number | undefined]>]>([
    ["the home comes first, and 6 kW reach the grid", {}, [[7, 3]]],
    ["with 0, it only makes what the home needs", { roof: { maxFeedInPercent: 0 } }, [[1, 9]]],
    ["a limit that is not reached changes nothing", { roof: { maxFeedInPercent: 90 } }, [[10, 0]]],
    ["without one, there is nothing to say", { roof: { maxFeedInPercent: undefined } }, [[10, undefined]]],
    ["at a bus without a load, it is the limit itself", { loads: [] }, [[6, 4]]],
    ["one that is switched off needs nothing", { loads: [{ ...HOME.loads[0], inService: false }] }, [[6, 4]]],
    ["a scaling counts for the load", { loads: [{ ...HOME.loads[0], scaling: 2 }] }, [[8, 2]]],
    ["a battery that charges comes first too", { batteries: battery(0.002) }, [[9, 1]]],
    ["and what it feeds in counts as well", { batteries: battery(-0.004) }, [[3, 7]]],
    ["even if that alone is too much", { batteries: battery(-0.008) }, [[0, 10]]],
    ["a motor is a load", { motors: [{ bus: "Home", pnMechMw: 0.001, cosPhi: 0.9, efficiencyPercent: 50 }] }, [[9, 1]]],
    ["a roof that feeds in less right now has the same limit", { roof: { scaling: 0.8 } }, [[7, 1]]],
    ["a scaling above 1 makes it larger", { roof: { scaling: 2 } }, [[13, 7]]],
    ["the average of a year says nothing about its size", { roof: { pMw: undefined, mwhPerYear: 87.6 } }, [[10, 0]]],
    ["nor does a power that could not make that energy", { roof: { pMw: 0.009, mwhPerYear: 87.6 } }, [[9, 0]]],
    ["but nothing is nothing", { roof: { pMw: undefined, mwhPerYear: 87.6, maxFeedInPercent: 0 } }, [[1, 9]]],
    ["out of service, it makes nothing", { roof: { inService: false } }, [[0, 0]]],
    [
      "two roofs share their limits, and each gives up the same share", { more: [{ bus: "Home", pMw: 0.005, maxFeedInPercent: 20 }] },
      [[16 / 3, 14 / 3], [8 / 3, 7 / 3]].map((each) => each.map(rounded) as [number, number]),
    ],
    ["one without a limit keeps all of its power", { more: [{ bus: "Home", pMw: 0.005 }] }, [[7, 3], [5, undefined]]],
    ["one at another bus has nothing to do with it", { more: [{ bus: "Village", pMw: 0.005, maxFeedInPercent: 50 }] }, [[7, 3], [2.5, 2.5]]],
  ])("%s", (_case, change, expected) => {
    const network = homeWith(change);
    const before = JSON.stringify(network);
    expect(kwOf(network)).toEqual(expected);
    expect(JSON.stringify(network)).toBe(before);
    expect(kwOf(network, { engine: { solve: (grid, options) => builtInEngine.solve(grid, options) } })).toEqual(expected);
  });

  test("it is the same as a smaller roof", () => {
    const [limited, smaller] = [homeWith({ roof: { qMvar: 0.005 } }), homeWith({ roof: { pMw: 0.007, qMvar: 0.0035, maxFeedInPercent: undefined } })].map((network) => solve(network));
    const found = ({ buses, lines, totals, externalGrids }: ConvergedPowerFlow) => allRounded([buses, lines, totals, externalGrids]);
    expect(found(limited)).toEqual(found(smaller));
    expect(allRounded(limited.staticGenerator("Roof"))).toEqual({ id: 0, name: "Roof", pMw: 0.007, qMvar: 0.0035, heldBackMw: 0.003 });
    expect(limited.totals.generationMw).toBeCloseTo(0.001 + limited.totals.lossesMw, 12);
  });

  test("its inverter stays as large as it is", () => {
    // With 7 of 10 kW, it draws 2/5 of what cosPhi(P) says for all of them, and not all of it.
    const [limited, smaller] = [homeWith({ roof: { qCurve: "cosPhi(P)" } }), homeWith({ roof: { pMw: 0.007, snMva: 0.01, qCurve: "cosPhi(P)", maxFeedInPercent: undefined } })];
    expect(solve(limited).staticGenerator("Roof").qMvar).toBeCloseTo(solve(smaller).staticGenerator("Roof").qMvar, 12);
    expect(solve(limited).staticGenerator("Roof").qMvar).toBeLessThan(0);
  });

  test("without supply, it makes nothing, so nothing is held back", () => {
    const network = homeWith({ switches: [{ bus: "Home", line: "Cable", closed: false }] });
    expect(solve(network).staticGenerator("Roof")).toMatchObject({ pMw: 0, heldBackMw: 0 });
  });

  test("it also counts while something else fails, and on phases that nobody knows", () => {
    const more = { lines: [...HOME.lines, { ...HOME.lines[0], name: "Other" }] };
    const [{ result, network: left }] = [...runOutages(homeWith(more), ["lines"])];
    // What is left has no limit, or it would get held back once more.
    expect(left.staticGenerators.get("Roof")).toMatchObject({ pMw: expect.closeTo(0.007, 12), maxFeedInPercent: undefined });
    expect(result.converged && result.externalGrids[0].pMw).toBeCloseTo(-0.006 + (result.converged ? result.totals.lossesMw : 0), 9);
    const [limited, smaller] = [homeWith({ roof: { phase: "unknown" } }), homeWith({ roof: { phase: "unknown", pMw: 0.007, maxFeedInPercent: undefined } })]
      .map((network) => runUnknownPhases(network, { draws: 5, toleranceMva: 1e-12 }));
    expect(allRounded(limited.worst)).toEqual(allRounded(smaller.worst));
  });

  test("short circuits stay the same", () => {
    const [limited, whole] = [homeWith(), homeWith({ roof: { maxFeedInPercent: undefined } })].map((network) => {
      network.externalGrids.update("Grid", { sScMaxMva: 100, rxMax: 0.1 });
      return runShortCircuit(network);
    });
    expect(limited.buses).toEqual(whole.buses);
  });
});

describe("over time", () => {
  /** The roof makes up to 9 kW from 10:00 to 16:00, and the home always needs 1 kW. */
  const SUN = [0.2, 0.7, 0.8, 0.9, 0.5, 0.1];
  const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 24 }, (_, hour) => at(hour));
  const sun = hourly((hour) => SUN[hour - 10] ?? 0);
  const DAY: Profiles = { values: { needs: hourly(() => 1), sun }, stepMinutes: 60 };
  const runDay = (network: Network, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult =>
    runTimeSeries(network, { profiles: DAY, toleranceMva: 1e-12, ...options });
  /** What a static generator feeds in in each hour from 10:00 to 16:00, in kW. */
  const kwOf = (day: TimeSeriesResult, name: string | number = "Roof"): number[] =>
    SUN.map((_, i) => rounded(day.networkAt(10 + i).staticGenerators.get(name as string).pMw * 1000));
  const roofOf = (day: TimeSeriesResult, id = 0) => {
    const { name: _name, id: _id, ...roof } = day.heldBack!.find((each) => each.id === id)!;
    return Object.fromEntries(Object.entries(roof).map(([field, value]) => [field, value && rounded(value)]));
  };

  test("the home comes first, and only the rest is held back", () => {
    const day = runDay(homeWith());
    expect(kwOf(day)).toEqual([2, 7, 7, 7, 5, 1]);
    // 1 kWh at 12:00 and 2 at 13:00, of 32. Without the limit, 8 of 10 kW would reach the grid.
    expect(roofOf(day)).toEqual({ mwh: 0.003, couldMwh: 0.032, percent: 9.375, hours: 2, sizeMw: 0.01, highestPercent: 80 });
    expect(day.energy.staticGeneratorsMwh).toBeCloseTo(0.029, 12);
    expect(day.energy.heldBackMwh).toBeCloseTo(0.003, 12);
    expect(day.highestPower.heldBackMw).toMatchObject({ value: expect.closeTo(0.002, 12), time: "13:00" });
    expect(day.highestPower.toExternalGridsMw!.value).toBeLessThan(0.006);
  });

  test("the results of one moment say it too", () => {
    const seen: unknown[] = [];
    const day = runDay(homeWith(), {
      onMoment: ({ result }) => seen.push(result.converged && allRounded(result.staticGenerator("Roof"))),
    });
    for (const [hour, pMw, heldBackMw] of [[11, 0.007, 0], [12, 0.007, 0.001], [13, 0.007, 0.002]]) {
      const then = day.resultAt(hour);
      expect(then.converged && allRounded(then.staticGenerator("Roof"))).toEqual({ id: 0, name: "Roof", pMw, qMvar: 0, heldBackMw });
      expect(seen[hour]).toEqual({ id: 0, name: "Roof", pMw, qMvar: 0, heldBackMw });
    }
  });

  test.each<[string, Change, number[], object]>([
    ["a limit that is never reached changes nothing, and the result says how close it gets", { roof: { maxFeedInPercent: 85 } }, [2, 7, 8, 9, 5, 1], { mwh: 0, hours: 0, highestPercent: 80 }],
    ["with 0, nothing reaches the grid", { roof: { maxFeedInPercent: 0 } }, [1, 1, 1, 1, 1, 1], { mwh: 0.026, hours: 5 }],
    ["without a load, it is the limit itself", { loads: [] }, [2, 6, 6, 6, 5, 1], { mwh: 0.006, hours: 3, highestPercent: 90 }],
    ["the energy of a year next to pMw does not change its size", { roof: { mwhPerYear: (8760 * 32) / 24 / 1000 } }, [2, 7, 7, 7, 5, 1], { sizeMw: 0.01 }],
    ["on its own, the highest value is the size", { roof: { pMw: undefined, mwhPerYear: (8760 * 32) / 24 / 1000 } }, [2, 6.4, 6.4, 6.4, 5, 1], { sizeMw: 0.009 }],
    ["also if pMw is that of some moment", { roof: { pMw: 0.0015, mwhPerYear: (8760 * 32) / 24 / 1000 } }, [2, 6.4, 6.4, 6.4, 5, 1], { sizeMw: 0.009 }],
    ["a power in kW uses pMw as the size", { roof: { profile: "roof" } }, [2, 7, 7, 7, 5, 1], { sizeMw: 0.01 }],
    ["if pMw cannot be right, it uses snMva", { roof: { profile: "roof", pMw: 1, snMva: 0.01 } }, [2, 7, 7, 7, 5, 1], { sizeMw: 0.01 }],
    ["and without that, the highest value", { roof: { profile: "roof", pMw: 1 } }, [2, 6.4, 6.4, 6.4, 5, 1], { sizeMw: 0.009 }],
    ["a scaling counts as at one moment", { roof: { scaling: 2 } }, [2, 6.5, 6.5, 6.5, 5, 1], { sizeMw: 0.02, mwh: 0.009 }],
    ["a load that always draws the same comes first too", { loads: [{ bus: "Home", pMw: 0.001 }] }, [2, 7, 7, 7, 5, 1], { mwh: 0.003, hours: 2 }],
    ["something that always makes the same can be held back too", { roof: { profile: undefined, pMw: 0.008, maxFeedInPercent: 50 } }, [5, 5, 5, 5, 5, 5], { mwh: 0.072, hours: 24, sizeMw: 0.008 }],
    ["without values, its energy of a year says what it makes", { roof: { profile: undefined, pMw: 0.008, mwhPerYear: 8.76 * 7 } }, [5.8, 5.8, 5.8, 5.8, 5.8, 5.8], { mwh: 0.0288, hours: 24, sizeMw: 0.008 }],
    ["a roof without any power has nothing to lose", { roof: { pMw: 0 } }, [0, 0, 0, 0, 0, 0], { mwh: 0, percent: 0, hours: 0, sizeMw: 0, highestPercent: 0 }],
    ["if only the energy is known, its size is not", { roof: { profile: undefined, pMw: undefined, mwhPerYear: 87.6 } }, [10, 10, 10, 10, 10, 10], { mwh: 0, hours: 0, sizeMw: undefined, highestPercent: undefined }],
    ["nor is it if pMw could not make that energy", { roof: { profile: undefined, pMw: 0, mwhPerYear: 87.6 } }, [10, 10, 10, 10, 10, 10], { mwh: 0, hours: 0, sizeMw: undefined, highestPercent: undefined }],
  ])("%s", (_case, change, kw, expected) => {
    const profiles = { ...DAY, values: { ...DAY.values, "roof (kW)": sun.map((share) => 10 * share) } };
    const day = runDay(homeWith(change), { profiles });
    expect(kwOf(day)).toEqual(kw.map(rounded));
    expect(roofOf(day)).toMatchObject(expected);
    expect(day.energy.heldBackMwh).toBeCloseTo(day.heldBack![0].mwh, 12);
  });

  test("with the built-in values, 1 is the size, also if only the energy is known", () => {
    const loads = [{ bus: "Home", profile: "home", mwhPerYear: 3.5 }];
    const limits = (roof: Partial<StaticGeneratorInput>): TimeSeriesResult =>
      runTimeSeries(homeWith({ loads, roof: { profile: "solar south", ...roof } }), { profiles: germany2019 });
    const byPower = limits({});
    const mwh = byPower.energy.staticGeneratorsMwh + byPower.energy.heldBackMwh!;
    const byEnergy = limits({ pMw: undefined, mwhPerYear: mwh });
    expect(byEnergy.heldBack![0].sizeMw).toBeCloseTo(0.01, 9);
    expect(byEnergy.heldBack![0].mwh).toBeCloseTo(byPower.heldBack![0].mwh, 9);
    // The same from the values themselves, in quarter hours.
    const { home, "solar south": south } = germany2019.values as Record<"home" | "solar south", Float64Array>;
    const perValue = 3.5 / (home.reduce((sum, value) => sum + value, 0) / 4);
    const lostMw = Array.from(south, (value, i) => Math.max(0, 0.01 * value - 0.006 - perValue * home[i])).filter((mw) => mw > 1e-12);
    expect(byPower.heldBack![0].hours).toBe(lostMw.length / 4);
    expect(byPower.heldBack![0].mwh).toBeCloseTo(lostMw.reduce((sum, mw) => sum + mw, 0) / 4, 9);
    // Every month counts, and together they are the year.
    const months = byPower.months.map(({ energy }) => energy.heldBackMwh!);
    expect(months.reduce((sum, each) => sum + each, 0)).toBeCloseTo(byPower.heldBack![0].mwh, 9);
    expect(months[11]).toBe(0);
    expect(Math.min(...months.slice(3, 8))).toBeGreaterThan(20 * months[0]);
  });

  test("several at one bus share their limits, and equal homes do the same as one", () => {
    const more = [{ name: "East", bus: "Home", pMw: 0.005, profile: "sun", maxFeedInPercent: 20 }, { name: "Old", bus: "Home", pMw: 0.002, profile: "sun" }];
    const shared = runDay(homeWith({ more }));
    // 7 kW are allowed, and 1 is for the home. At 13:00, both together could make 13.5.
    expect([kwOf(shared)[3], kwOf(shared, "East")[3], kwOf(shared, "Old")[3]]).toEqual([(8 * 2) / 3, 8 / 3, 1.8].map(rounded));
    expect(shared.heldBack!.map(({ name }) => name)).toEqual(["Roof", "East"]);
    // At 12:00, they could make 12.5 kW instead of 10, and 13 at 13:00. Each loses the same share, but not at its own best time.
    const late = { ...DAY, values: { ...DAY.values, late: hourly((hour) => SUN[15 - hour] ?? 0) } };
    const turned = runDay(homeWith({ more: [{ name: "West", bus: "Home", pMw: 0.005, profile: "late", maxFeedInPercent: 60 }] }), { profiles: late });
    expect(turned.heldBack!.map(({ mwh, couldMwh, hours }) => [mwh, couldMwh, hours].map(rounded))).toEqual([
      [0.0016 + (0.009 * 3) / 13, 0.032, 2], [0.0009 + (0.004 * 3) / 13, 0.016, 2],
    ].map((each) => each.map(rounded)));
    // Those without values come last in the calculation, but not in the results.
    expect(runDay(homeWith({ roof: { profile: undefined }, more })).heldBack!.map(({ name }) => name)).toEqual(["Roof", "East"]);
    expect(shared.heldBack![0].highestPercent).toBeCloseTo((100 * 12.5) / 15, 9);

    const buses = [...HOME.buses, { name: "Next", vnKv: 0.4 }];
    const lines = [...HOME.lines, { ...HOME.lines[0], name: "To next", toBus: "Next" }];
    const loads = [...HOME.loads, { ...HOME.loads[0], name: "Needs next", bus: "Next" }];
    const next = { ...ROOF, name: "Next roof", bus: "Next", maxFeedInPercent: 60 };
    const two = runDay(homeWith({ buses, lines, loads, more: [next] }));
    expect(two.heldBack![1]).toEqual({ ...two.heldBack![0], id: 1, name: "Next roof" });
    expect(two.energy.heldBackMwh).toBeCloseTo(0.006, 12);
    // Another limit, or another load, makes it another kind of home.
    const lower = runDay(homeWith({ buses, lines, loads, more: [{ ...next, maxFeedInPercent: 50 }] }));
    expect(lower.heldBack!.map(({ mwh }) => rounded(mwh))).toEqual([0.003, 0.006]);
    const larger = runDay(homeWith({ buses, lines, loads: [loads[0], { ...loads[1], pMw: 0.002 }], more: [next] }));
    expect(larger.heldBack!.map(({ mwh }) => rounded(mwh))).toEqual([0.003, 0.001]);
  });

  test("if nobody knows the size of one, nobody knows what they may feed in together", () => {
    const day = runDay(homeWith({ more: [{ name: "Old", bus: "Home", mwhPerYear: 87.6, maxFeedInPercent: 60 }] }));
    expect(kwOf(day)).toEqual([2, 7, 8, 9, 5, 1]);
    expect(day.heldBack!.map(({ sizeMw, highestPercent }) => [sizeMw, highestPercent])).toEqual([[0.01, undefined], [undefined, undefined]]);
  });

  test("values that powerlib works out by itself have a mean and a highest one, like all others", () => {
    const plant = { bus: "Village", pMw: 0.005, maxFeedInPercent: 50 };
    const network = homeWith({ more: [plant], batteries: [{ bus: "Home", capacityMwh: 0.006 }] });
    const own = buildTimetable(network, [DAY]).columns.filter(({ source }) => source < 0);
    expect(own.map(({ name }) => name)).toEqual(["battery", "1", "sun", "1"]);
    for (const { values: all, mean, highest } of own) {
      const values = Array.from(all);
      expect(mean).toBeCloseTo(values.reduce((sum, value) => sum + value, 0) / 24, 12);
      expect(highest).toBe(Math.max(...values.map(Math.abs)));
    }
    expect(own.map(({ highest }) => highest > 0)).toEqual([true, true, true, true]);
  });

  test("what a battery draws comes first too", () => {
    const withBattery = (charging: string): TimeSeriesResult =>
      runDay(homeWith({ batteries: [{ name: "Battery", bus: "Home", capacityMwh: 0.003, snMva: 0.003, efficiencyPercent: 100, charging }] }));
    // From its own roof, it is full before noon. With solar peak, it takes what is above 6 kW, and the limit has nothing left to do.
    expect(roofOf(withBattery("own solar"))).toMatchObject({ mwh: 0.003, hours: 2 });
    expect(roofOf(withBattery("solar peak"))).toMatchObject({ mwh: 0, hours: 0, highestPercent: 60 });
  });

  test("how much of its solar power a home uses goes by what it makes", () => {
    expect(runDay(homeWith()).ownUse()).toMatchObject({ solarMwh: expect.closeTo(0.029, 12), usedMwh: expect.closeTo(0.006, 12) });
    const steady = runDay(homeWith({ roof: { profile: undefined } })).ownUse();
    expect(steady).toMatchObject({ solarMwh: expect.closeTo(24 * 0.007, 12), usedMwh: expect.closeTo(0.024, 12) });
  });

  test("only the time that gets calculated counts", () => {
    expect(roofOf(runDay(homeWith(), { from: "12:00", to: "12:00" }))).toMatchObject({ mwh: 0.001, percent: 12.5, hours: 1, highestPercent: 70 });
    expect(roofOf(runDay(homeWith(), { from: "00:00", to: "05:00" }))).toMatchObject({ mwh: 0, percent: 0, hours: 0, highestPercent: 0 });
  });

  test("its reactive power goes down with it, and its inverter stays as large as it is", () => {
    const noon = (roof: Partial<StaticGeneratorInput>) => {
      const result = runDay(homeWith({ roof })).resultAt("13:00");
      return rounded((result.converged ? result.staticGenerator("Roof").qMvar : NaN) * 1000);
    };
    expect(noon({ qMvar: 0.005 })).toBe(3.5);
    expect(noon({ qMvar: 0.005, profile: undefined })).toBe(3.5);
    expect(noon({ qMvar: 0.005, profile: undefined, pMw: 0 })).toBe(5);
    expect(noon({ qCurve: "cosPhi(P)" })).toBe(noon({ qCurve: "cosPhi(P)", profile: undefined }));
    // Reactive power with values of its own stays as it is.
    const values = { ...DAY.values, "roof (kW)": sun.map((share) => 10 * share), "roof (kvar)": sun };
    const measured = runDay(homeWith({ roof: { profile: "roof" } }), { profiles: { ...DAY, values } }).resultAt("13:00");
    expect(measured.converged && allRounded(measured.staticGenerator("Roof"))).toMatchObject({ pMw: 0.007, qMvar: 0.0009 });
    const now = runPowerFlow(homeWith({ roof: { qCurve: "cosPhi(P)" } }), { toleranceMva: 1e-12 });
    expect(noon({ qCurve: "cosPhi(P)" })).toBe(rounded((now.converged ? now.staticGenerator("Roof").qMvar : NaN) * 1000));
  });

  test("while values are missing, nothing counts", () => {
    const needs = hourly((hour) => (hour >= 11 && hour < 14 ? NaN : 1));
    const day = runDay(homeWith(), { profiles: { ...DAY, values: { needs, sun } } });
    expect(day.hoursWithoutValues).toBe(3);
    expect(day.gaps[0].names).toEqual(["needs"]);
    expect(roofOf(day)).toMatchObject({ mwh: 0, hours: 0, highestPercent: 40 });
  });

  test("without supply or out of service, nothing is held back", () => {
    const cutOff = runDay(homeWith({ switches: [{ bus: "Home", line: "Cable", closed: false }] }));
    expect(roofOf(cutOff)).toEqual({ mwh: 0, couldMwh: 0, percent: 0, hours: 0, sizeMw: 0.01, highestPercent: undefined });
    const noon = cutOff.resultAt("13:00");
    expect(noon.converged && noon.staticGenerator("Roof").heldBackMw).toBe(0);
    expect(cutOff.energy.heldBackMwh).toBe(0);
    const away = runDay(homeWith({ roof: { inService: false } }));
    expect([away.heldBack, away.energy.heldBackMwh]).toEqual([undefined, 0]);
  });

  test("an engine of your own gets the power that is left", () => {
    const seen: number[] = [];
    const engine = { solve: (...[grid, options]: Parameters<typeof builtInEngine.solve>) => {
      seen.push(rounded(grid.staticGenerators.get("Roof").pMw * 1000));
      return builtInEngine.solve(grid, options);
    } };
    const [own, usual] = [runDay(homeWith(), { engine }), runDay(homeWith())];
    expect(seen.slice(10, 16)).toEqual([2, 7, 7, 7, 5, 1]);
    expect(own.energy.heldBackMwh).toBe(usual.energy.heldBackMwh);
    expect(own.heldBack).toEqual(usual.heldBack);
  });

  test("a grid without limits has no results for them", () => {
    const day = runDay(homeWith({ roof: { maxFeedInPercent: undefined } }));
    const now = runPowerFlow(homeWith({ roof: { maxFeedInPercent: undefined } }));
    const names = [...Object.keys(day), ...Object.keys(day.energy), ...Object.keys(day.highestPower), ...Object.keys(now.converged && now.staticGenerators[0])];
    expect(names.filter((name) => /held/i.test(name))).toEqual(["heldBackByDirection"]);
    expect(day.heldBackByDirection()).toBeUndefined();
  });

  test("warnings about its values stay", () => {
    const warningsWith = (maxFeedInPercent: number | undefined): readonly string[] =>
      runDay(homeWith({ roof: { maxFeedInPercent, pMw: 2 } })).warnings.filter((warning) => warning.startsWith("Static generator"));
    expect(warningsWith(0)).toEqual(expect.arrayContaining(warningsWith(undefined).filter((warning) => !warning.includes("At "))));
  });
});
