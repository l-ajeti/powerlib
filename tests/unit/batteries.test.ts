import { describe, expect, test } from "vitest";
import {
  type BatteryInput, builtInEngine, changeGrid, type ConvergedPowerFlow, type GridInput, type LoadInput, Network,
  NetworkError, type PowerFlowEngine, type PowerFlowOptions, runPowerFlow, runShortCircuit, runTimeSeries,
  type ShortCircuitOptions, type StaticGeneratorInput, type TimeSeriesOptions, type TimeSeriesResult,
} from "../../src/index.ts";
import { readHours } from "../../src/network/hours.ts";

/** A home that always needs 1 kW, with a roof, at the end of a cable. */
const HOME = {
  buses: [{ name: "Village", vnKv: 0.4 }, { name: "Home", vnKv: 0.4 }],
  externalGrids: [{ name: "Grid", bus: "Village" }],
  lines: [{ name: "Cable", fromBus: "Village", toBus: "Home", lengthKm: 0.3, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27 }],
  loads: [{ name: "Needs", bus: "Home", pMw: 0.001, profile: "needs" }],
  staticGenerators: [{ name: "Roof", bus: "Home", pMw: 0.001, profile: "sun" }],
} satisfies GridInput;
/** It makes up to 6 kW from 10:00 to 16:00. So 1, 2, 4, 5, 3 and 1 kW are left over. */
const SUN = [2, 3, 5, 6, 4, 2];
const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 24 }, (_, hour) => at(hour));
const DAY = { values: { needs: hourly(() => 1), sun: hourly((hour) => SUN[hour - 10] ?? 0) }, stepMinutes: 60 };
/** One without losses, so that the numbers are easy to follow. */
const BATTERY = { name: "Battery", bus: "Home", capacityMwh: 0.006, snMva: 0.003, efficiencyPercent: 100 } satisfies BatteryInput;

const homeWith = (battery: Partial<BatteryInput> = {}, more: Partial<GridInput> = {}): Network =>
  Network.fromJSON({ ...HOME, batteries: [{ ...BATTERY, ...battery }], ...more });
const runDay = (network: Network, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult =>
  runTimeSeries(network, { profiles: DAY, toleranceMva: 1e-12, ...options });
const rounded = (kw: number): number => Math.round(kw * 1e9) / 1e9 + 0;
/** What a battery draws in each hour, in kW. */
const kwOf = (day: TimeSeriesResult, name = "Battery"): number[] =>
  hourly((hour) => rounded(day.networkAt(hour).batteries.get(name).pMw! * 1000));
/** Zeros, apart from these hours. */
const inHours = (given: Record<number, number[]>): number[] => {
  const kw = hourly(() => 0);
  for (const [first, values] of Object.entries(given)) values.forEach((value, i) => (kw[Number(first) + i] = value));
  return kw;
};

function solve(network: Network, options: PowerFlowOptions = {}): ConvergedPowerFlow {
  const result = runPowerFlow(network, { toleranceMva: 1e-12, ...options });
  if (!result.converged) throw new Error(result.reason);
  return result;
}
const problemWith = (act: () => unknown): readonly string[] => {
  try {
    act();
  } catch (error) {
    if (error instanceof NetworkError) return error.problems;
    throw error;
  }
  return [];
};

describe("how a battery charges over a day", () => {
  const SIX_HOURS = [-1, -1, -1, -1, -1, -1];
  test.each<[string, Partial<BatteryInput>, number[]]>([
    ["by default as soon as there is solar power to spare", {}, inHours({ 10: [1, 2, 3], 16: SIX_HOURS })],
    ["the same with a name for it", { charging: "own solar" }, inHours({ 10: [1, 2, 3], 16: SIX_HOURS })],
    ["with solar peak, only with what is above 2 kW", { charging: "solar peak" }, inHours({ 12: [2, 3, 1], 16: SIX_HOURS })],
    ["at night from the grid, and then with the sun", { charging: "02:00-04:00" }, inHours({ 2: [3, 3, ...SIX_HOURS, 1, 2, 3], 16: SIX_HOURS })],
    ["around midnight", { charging: "23:00-01:00" }, inHours({ 0: [3, ...SIX_HOURS], 10: [1, 2, 3], 16: SIX_HOURS, 23: [3] })],
    [
      "at noon, the grid adds to the sun", { charging: "12:00-13:00", capacityMwh: 0.009, snMva: 0.005 },
      inHours({ 0: [-1], 10: [1, 2, 5, 1], 16: [...SIX_HOURS, -1, -1] }),
    ],
    ["with at most half of its capacity per hour", { snMva: undefined, capacityMwh: 0.003 }, inHours({ 10: [1, 1.5, 0.5], 16: [-1, -1, -1] })],
    ["and never with more than its highest power", { snMva: 0.0005 }, inHours({ 10: SIX_HOURS.map(() => 0.5), 16: SIX_HOURS.map(() => -0.5) })],
  ])("%s", (_case, battery, expected) => {
    expect(kwOf(runDay(homeWith(battery)))).toEqual(expected);
  });

  test("some of the energy gets lost, half of it on the way in", () => {
    const day = runDay(homeWith({ efficiencyPercent: 81 }));
    const { chargedMwh, dischargedMwh, contentAt } = day.battery("Battery");
    // It gets full with 1, 2, 3 and 0.67 kW. From then on, it can cover 5.4 hours.
    expect(kwOf(day).slice(10, 23)).toEqual([1, 2, 3, 0.666666667, 0, 0, -1, -1, -1, -1, -1, -0.4, 0]);
    expect([chargedMwh, dischargedMwh].map((mwh) => rounded(mwh * 1000))).toEqual([6.666666667, 5.4]);
    expect([11, 13, 14, 17].map((hour) => rounded(contentAt(hour)! * 1000))).toEqual([0.9, 5.4, 6, 4.888888889]);
    expect(runDay(homeWith({ efficiencyPercent: undefined })).battery("Battery").dischargedMwh).toBeCloseTo(0.006 * Math.sqrt(0.9), 12);
  });

  test("it starts with what is left at the end", () => {
    // In the evening it gives back 8 kWh, and the other 6 after midnight.
    const day = runDay(homeWith({ capacityMwh: 0.014, snMva: 0.005 }));
    expect(kwOf(day)).toEqual(inHours({ 0: SIX_HOURS, 10: [1, 2, 4, 5, 2], 16: hourly(() => -1).slice(16) }));
    const { contentAt, daysFull } = day.battery("Battery");
    expect([0, 6, 15, 23].map((hour) => rounded(contentAt(hour)! * 1000))).toEqual([6, 0, 14, 7]);
    expect(daysFull).toBe(1);
  });

  test("the result says since when it is full", () => {
    // Full at 04:00, then it covers the home until the sun fills it up again by 13:00.
    const day = runDay(homeWith({ charging: "02:00-04:00" }));
    const since = [0, 3, 4, 5, 12, 13, 15, 16, 17].map((hour) => day.battery("Battery").fullSince(hour)?.time);
    expect(since).toEqual([undefined, undefined, "04:00", undefined, undefined, "13:00", "13:00", "13:00", undefined]);
    expect(day.battery("Battery").fullSince("15:00")).toEqual({ step: 13, time: "13:00" });
    // Without anything to cover, it is full from the start.
    const always = runDay(homeWith({}, { loads: [{ bus: "Village", pMw: 0.001, profile: "needs" }] }), { from: "12:00" }).battery("Battery");
    expect([always.fullSince("12:00"), always.daysFull]).toEqual([{ step: 0, time: "00:00" }, 1]);
  });

  test("a battery counts for every day on which it is full", () => {
    const sun = [...DAY.values.sun, ...hourly(() => 0), ...DAY.values.sun];
    const threeDays = { values: { needs: sun.map(() => 1), sun }, stepMinutes: 60, start: "2025-07-01" };
    const { daysFull, fullSince } = runDay(homeWith(), { profiles: threeDays }).battery("Battery");
    expect(daysFull).toBe(2);
    expect([1, 2, 3].map((day) => fullSince(`2025-07-0${day} 15:00`)?.time)).toEqual(["2025-07-01 13:00", undefined, "2025-07-03 13:00"]);
  });

  test("one without a home has nothing to do, whatever others do before it", () => {
    const alone = { ...BATTERY, name: "Alone", bus: "Village" };
    expect(kwOf(runDay(homeWith({}, { batteries: [BATTERY, alone] })), "Alone")).toEqual(inHours({}));
    const atNight = runDay(homeWith({}, { batteries: [BATTERY, { ...alone, charging: "02:00-04:00" }] }));
    expect(kwOf(atNight, "Alone")).toEqual(inHours({}));
    expect(atNight.battery("Alone").daysFull).toBe(1);
  });

  test("with solar peak, it stays below the lower peak of the afternoon once it is full", () => {
    // 3 kWh fit in. All above 3 kW in the morning, and then there is only room for 1 kWh of the second peak.
    const sun = hourly((hour) => ({ 9: 5, 10: 6, 11: 1, 12: 0, 13: 1, 14: 4, 15: 3 })[hour] ?? 0);
    const day = runDay(homeWith({ charging: "solar peak", capacityMwh: 0.003 }), { profiles: { ...DAY, values: { ...DAY.values, sun } } });
    expect(kwOf(day)).toEqual(inHours({ 9: [1, 2], 12: [-1], 14: [1], 16: [-1, -1, -1] }));
  });

  test("the whole year counts, also if only a part gets calculated", () => {
    const start = "2025-06-01";
    const quick = (step: number): number => 1 + Math.sin(step * 1.7);
    const values = {
      needs: Array.from({ length: 30 * 24 }, (_, step) => 1.5 * quick(step)),
      sun: Array.from({ length: 30 * 24 }, (_, step) => 2 * (SUN[(step % 24) - 10] ?? 0) * quick(step / 24)),
    };
    for (const charging of ["own solar", "solar peak", "22:00-02:00"]) {
      const network = homeWith({ charging, capacityMwh: 0.02 });
      const all = runTimeSeries(network, { profiles: { values, stepMinutes: 60, start } });
      const some = runTimeSeries(network, { profiles: { values, stepMinutes: 60, start }, from: "2025-06-10", to: "2025-06-11" });
      for (const time of ["2025-06-10 00:00", "2025-06-10 21:00", "2025-06-11 13:00"]) {
        expect(some.networkAt(time).batteries.get("Battery").pMw).toBe(all.networkAt(time).batteries.get("Battery").pMw);
        expect(some.battery("Battery").contentAt(time)).toBe(all.battery("Battery").contentAt(time));
      }
      expect(some.battery("Battery").daysFull).toBeLessThanOrEqual(2);
      expect(some.energy.toBatteriesMwh).toBeCloseTo(some.battery("Battery").chargedMwh, 12);
      expect(all.energy.toBatteriesMwh).toBeCloseTo(all.battery("Battery").chargedMwh, 12);
      expect(all.energy.fromBatteriesMwh).toBeCloseTo(0.9 * all.battery("Battery").chargedMwh / 0.9, 12);
    }
  });

  test("while values are missing, it does nothing and keeps what it has", () => {
    const sun = hourly((hour) => (hour >= 10 && hour < 15 ? NaN : hour < 10 && hour >= 6 ? 3 : 0));
    const day = runDay(homeWith({ capacityMwh: 0.02 }), { profiles: { ...DAY, values: { ...DAY.values, sun } } });
    const { chargedMwh, dischargedMwh, contentAt } = day.battery("Battery");
    expect(day.gaps).toHaveLength(1);
    expect([6, 10, 12, 15, 20].map((hour) => rounded(contentAt(hour)! * 1000))).toEqual([0, 8, 8, 8, 3]);
    expect([chargedMwh, dischargedMwh].map(rounded)).toEqual([0.008, 0.008]);
  });
});

describe("what the home of a battery is", () => {
  test("everything at the same bus on all phases, also motors, with the energy of a year or a scaling", () => {
    const network = homeWith({ capacityMwh: 0.1, snMva: 0.1 }, {
      loads: [
        { bus: "Home", pMw: 0.002, scaling: 0.5, profile: "needs", phase: "L1" }, { bus: "Home", mwhPerYear: 8.76, profile: "needs", phase: "L3" },
        { bus: "Home", mwhPerYear: 4.38 }, { bus: "Village", pMw: 1, profile: "needs" }, { bus: "Home", pMw: 1, inService: false },
      ],
      motors: [{ bus: "Home", pnMechMw: 0.001, cosPhi: 0.9, efficiencyPercent: 50, loadingPercent: 25 }],
      staticGenerators: [{ bus: "Home", pMw: 0.002, scaling: 0.5, profile: "sun", phase: "L2" }, { bus: "Village", pMw: 1, profile: "sun" }],
      // This one holds the voltage for the grid.
      generators: [{ bus: "Home", pMw: 0.5, minQMvar: -1, maxQMvar: 1 }],
    });
    // 1 + 1 + 0.5 kW of loads and 0.5 kW of the motor. So 0, 0, 2, 3, 1 and -1 kW are left over.
    expect(kwOf(runDay(network, { checks: false })).slice(9, 19)).toEqual([0, 0, 0, 2, 3, 1, -1, -3, -2, 0]);
  });

  test("several batteries take turns, and equal ones at equal homes do the same", () => {
    const network = homeWith({}, { batteries: [{ ...BATTERY, name: "First", capacityMwh: 0.002 }, { ...BATTERY, name: "Second" }] });
    network.addBus({ name: "Other", vnKv: 0.4 });
    network.addLine({ fromBus: "Home", toBus: "Other", lengthKm: 0.1, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0 });
    network.addLoad({ bus: "Other", pMw: 0.001, profile: "needs" });
    network.addStaticGenerator({ bus: "Other", pMw: 0.001, profile: "sun" });
    network.addBattery({ ...BATTERY, name: "Third", bus: "Other", capacityMwh: 0.002 });
    const day = runDay(network);
    expect(kwOf(day, "First")).toEqual(inHours({ 10: [1, 1], 16: [-1, -1] }));
    expect(kwOf(day, "Third")).toEqual(kwOf(day, "First"));
    // The second one gets 1 kW that the first one has no room for, and covers the home once the first one is empty.
    expect(kwOf(day, "Second")).toEqual(inHours({ 11: [1, 3, 2], 18: [-1, -1, -1, -1, -1, -1], 0: [] }));
  });

  test("equal batteries at one bus do the same as at equal homes of their own", () => {
    const [needs, roof, numbers] = [HOME.loads[0], HOME.staticGenerators[0], [1, 2, 3]];
    const together = homeWith({}, {
      loads: [{ ...needs, pMw: 0.003 }], staticGenerators: [{ ...roof, pMw: 0.003 }],
      batteries: numbers.flatMap((n) => [{ ...BATTERY, name: `${n}`, charging: "solar peak" as const }, { ...BATTERY, name: `${n}b`, capacityMwh: 0.001 * n }]),
    });
    const alone = homeWith({ charging: "solar peak" });
    const day = runDay(together);
    for (const n of numbers) expect(kwOf(day, `${n}`)).toEqual(kwOf(runDay(alone)));
    // What these leave over is for the others, which take turns because they differ in size.
    expect(numbers.map((n) => kwOf(day, `${n}b`))).toEqual([{ 10: [1], 22: [-1] }, { 10: [2], 22: [-2] }, { 11: [3], 23: [-3] }].map(inHours));
  });

  test("how much of its solar power a home uses", () => {
    const network = homeWith();
    network.addBus({ name: "Other", vnKv: 0.4 });
    network.addLine({ fromBus: "Home", toBus: "Other", lengthKm: 0.1, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0 });
    network.addLoad({ bus: "Other", pMw: 0.001, profile: "needs" });
    network.addStaticGenerator({ name: "Other roof", bus: "Other", pMw: 0.001, profile: "sun" });
    const day = runDay(network);
    const near = (value: number): number => expect.closeTo(value, 9) as number;
    // 6 kWh at once, and 6 from the battery, of 22.
    expect(day.ownUse(["Home"])).toEqual({ homes: 1, solarMwh: near(0.022), usedMwh: near(0.012), percent: near(1200 / 22) });
    expect(day.ownUse(["Other"])!.percent).toBeCloseTo(600 / 22, 9);
    expect(day.ownUse()).toEqual({ homes: 2, solarMwh: near(0.044), usedMwh: near(0.018), percent: near(1800 / 44) });
    expect(day.ownUse(["Village"])).toBeUndefined();
    expect(runDay(homeWith({}, { staticGenerators: [] })).ownUse()).toBeUndefined();
    // Without batteries, it is there as well.
    expect(runDay(Network.fromJSON(HOME)).ownUse()!.percent).toBeCloseTo(600 / 22, 9);
  });

  test("without supply, nothing happens", () => {
    const day = runDay(homeWith({}, { lines: [{ ...HOME.lines[0], inService: false }] }), { checks: false });
    const { chargedMwh, dischargedMwh, daysFull, fullSince, contentAt } = day.battery("Battery");
    expect([chargedMwh, dischargedMwh, daysFull, fullSince("12:00"), contentAt("12:00")]).toEqual([0, 0, undefined, undefined, undefined]);
    expect([day.energy.toBatteriesMwh, day.energy.fromBatteriesMwh, day.ownUse()]).toEqual([0, 0, undefined]);
  });
});

describe("values of its own", () => {
  const battery = hourly((hour) => (hour < 12 ? 0.5 : -0.25));
  test.each<[string, Partial<BatteryInput>, Record<string, number[]>, number]>([
    ["multiply its highest power", { profile: "plan" }, { plan: battery }, 1.5],
    ["or pMw, if it has one", { profile: "plan", pMw: 0.002 }, { plan: battery }, 1],
    ["or are a power", { profile: "plan" }, { "plan (kW)": battery }, 0.5],
    ["also with its own name", {}, { "Battery [kW]": battery }, 0.5],
    ["and they count more than charging", { profile: "plan", charging: "solar peak" }, { "plan (kW)": battery }, 0.5],
  ])("%s", (_case, input, more, kw) => {
    const day = runDay(homeWith(input), { profiles: { ...DAY, values: { ...DAY.values, ...more } } });
    expect(kwOf(day)).toEqual(hourly((hour) => (hour < 12 ? kw : -kw / 2)));
    const { chargedMwh, dischargedMwh, daysFull, fullSince, contentAt } = day.battery("Battery");
    expect([chargedMwh, dischargedMwh].map((mwh) => rounded(mwh * 1000))).toEqual([12 * kw, 6 * kw]);
    // Nobody knows what it holds then.
    expect([daysFull, fullSince("12:00"), contentAt("12:00")]).toEqual([undefined, undefined, undefined]);
    expect(day.energy.toBatteriesMwh).toBeCloseTo(chargedMwh, 12);
  });
});

/** In place of the battery: a load that draws what it draws. */
function asLoad(network: Network, pMw: number, phase?: LoadInput["phase"]): Network {
  const { batteries: _, ...grid } = network.toJSON();
  return Network.fromJSON({ ...grid, loads: [...(grid.loads ?? []), { name: "Battery as a load", bus: "Home", pMw, ...(phase && { phase }) }] });
}

describe("the same results as for a load with its power", () => {
  test.each([["in balance", undefined], ["on a phase", "L2"]] as const)("over time, %s", (_case, phase) => {
    const roof: StaticGeneratorInput = { ...HOME.staticGenerators[0], ...(phase && { phase }) };
    const day = runDay(homeWith({}, { staticGenerators: [roof] }));
    const buses = [day.bus("Home").highest!, day.bus("Home").lowest!];
    const expected = kwOf(day).map((kw, hour) => solve(asLoad(day.networkAt(hour), kw / 1000, phase)));
    const voltagesIn = (result: ConvergedPowerFlow): number[] => {
      const { vmPu, phases } = result.bus("Home");
      return phases ? [phases.L1.vmPu, phases.L2.vmPu, phases.L3.vmPu] : [vmPu];
    };
    expect(buses[0].value).toBeCloseTo(Math.max(...expected.flatMap(voltagesIn)), 9);
    expect(buses[1].value).toBeCloseTo(Math.min(...expected.flatMap(voltagesIn)), 9);
    expect(day.energy.lossesMwh).toBeCloseTo(expected.reduce((sum, { totals }) => sum + totals.lossesMw, 0), 9);
    // Any other engine gets the same power.
    const engine: PowerFlowEngine = { solve: (network, options) => builtInEngine.solve(network, options) };
    const slow = runDay(homeWith({}, { staticGenerators: [roof] }), { engine });
    expect(slow.energy.lossesMwh).toBeCloseTo(day.energy.lossesMwh, 9);
    expect(slow.energy.toBatteriesMwh).toBeCloseTo(0.006, 12);
  });

  test("at a single moment, it only does what pMw says", () => {
    const moment = { loads: [{ bus: "Home", pMw: 0.003 }], staticGenerators: [] };
    const idle = solve(homeWith({}, moment), { checks: false });
    expect([idle.battery("Battery").pMw, idle.totals.batteriesMw, idle.externalGrids[0].pMw]).toEqual([0, 0, expect.closeTo(0.003, 5)]);
    for (const pMw of [0.002, -0.002]) {
      const result = solve(homeWith({ pMw, qMvar: 0.0005 }, moment), { checks: false });
      const withLoad = Network.fromJSON({ ...HOME, ...moment, loads: [...moment.loads, { bus: "Home", pMw, qMvar: 0.0005 }] });
      expect(result.bus("Home")).toEqual(solve(withLoad, { checks: false }).bus("Home"));
      expect(result.battery(0 as never)).toEqual({ id: 0, name: "Battery", pMw, qMvar: 0.0005 });
      const { generationMw, loadMw, batteriesMw, shuntMw, lossesMw } = result.totals;
      expect([loadMw, batteriesMw]).toEqual([0.003, pMw]);
      expect(generationMw).toBeCloseTo(loadMw + batteriesMw! + shuntMw + lossesMw, 12);
    }
    const off = solve(homeWith({ pMw: 0.002, inService: false }, moment), { checks: false });
    expect([off.battery("Battery").pMw, off.totals.batteriesMw]).toEqual([0, 0]);
  });

  test("a grid without batteries has no results for them", () => {
    const [day, now] = [runDay(Network.fromJSON(HOME)), solve(Network.fromJSON(HOME), { checks: false })];
    expect([day.batteries, now.batteries]).toEqual([undefined, undefined]);
    expect([...Object.keys(day.energy), ...Object.keys(now.totals)].filter((key) => /batter/i.test(key))).toEqual([]);
    expect(() => now.battery("Battery")).toThrow(NetworkError);
  });
});

describe("the phase of a battery", () => {
  const roofs = (...phases: Array<StaticGeneratorInput["phase"]>): Partial<GridInput> => ({
    loads: [{ bus: "Home", pMw: 0.003, phase: "L1" }],
    staticGenerators: phases.map((phase) => ({ bus: "Home", pMw: 0, ...(phase && { phase }) })),
  });
  /** It has the same results as a load on this phase, or on all three. */
  const expectPhase = (network: Network, phase: LoadInput["phase"]): void => {
    const { phases } = solve(network, { checks: false }).bus("Home");
    expect(phases).toEqual(solve(asLoad(network, 0.0015, phase), { checks: false }).bus("Home").phases);
    expect(phases).not.toEqual(solve(asLoad(network, 0.0015, phase === "L1" ? "L2" : "L1"), { checks: false }).bus("Home").phases);
  };
  test.each<[string, Partial<GridInput>, Partial<BatteryInput>, LoadInput["phase"]]>([
    ["that of the roof", roofs("L2"), {}, "L2"],
    ["also of several roofs", roofs("L3", "L3"), {}, "L3"],
    ["all three with roofs on different ones", roofs("L2", "L3"), {}, undefined],
    ["or with a roof on all three", roofs("L2", undefined), {}, undefined],
    ["or without a roof", roofs(), {}, undefined],
    ["what it says itself counts more", roofs("L2"), { phase: "L3" }, "L3"],
    ["also if only the battery is on a phase", { loads: [], staticGenerators: [] }, { phase: "b" }, "L2"],
    ["all three if it says so", roofs("L2"), { phase: "all" }, undefined],
  ])("%s", (_case, grid, battery, expected) => expectPhase(homeWith({ pMw: 0.0015, ...battery }, grid), expected));

  test("a roof out of service does not count", () => {
    const network = homeWith({ pMw: 0.0015 }, roofs("L2", "L3"));
    network.staticGenerators.update(0 as never, { inService: false });
    expectPhase(network, "L3");
  });
});

describe("short circuits", () => {
  const ikssKa = (more: Partial<GridInput>, options: ShortCircuitOptions = {}): number => {
    const network = Network.fromJSON({ ...HOME, externalGrids: [{ bus: "Village", sScMaxMva: 5, sScMinMva: 4 }], staticGenerators: [], ...more });
    return runShortCircuit(network, options).bus("Home").ikssKa;
  };
  const withBattery = (battery: Partial<BatteryInput> = {}): Partial<GridInput> => ({ batteries: [{ bus: "Home", capacityMwh: 0.1, ...battery }] });

  test("it feeds in like a solar inverter", () => {
    expect(ikssKa(withBattery())).toBe(ikssKa({ staticGenerators: [{ bus: "Home", pMw: 0, snMva: 0.05 }] }));
    expect(ikssKa(withBattery({ snMva: 0.03, k: 2 }))).toBe(ikssKa({ staticGenerators: [{ bus: "Home", pMw: 0, snMva: 0.03, k: 2 }] }));
    expect(ikssKa(withBattery())).toBeGreaterThan(ikssKa({}) * 1.01);
  });

  test("but not in the lowest current, out of service or with a k of 0", () => {
    expect(ikssKa(withBattery(), { case: "min" })).toBe(ikssKa({}, { case: "min" }));
    for (const off of [{ inService: false }, { k: 0 }]) expect(ikssKa(withBattery(off))).toBe(ikssKa({}));
  });

  test("what nobody gave gets a usual value, and the result says so", () => {
    const assumed = (battery: Partial<BatteryInput>): string[] => {
      const network = homeWith(battery, { externalGrids: [{ bus: "Village", sScMaxMva: 5, rxMax: 0.1 }], staticGenerators: [] });
      return [...runShortCircuit(network).assumptions];
    };
    expect(assumed({ snMva: undefined })).toEqual([
      'its capacityMwh divided by 2 as snMva, its highest power, for Battery "Battery".',
      '1.2 as k, the short-circuit current divided by the rated one, for Battery "Battery".',
    ]);
    expect(assumed({ k: 1 })).toEqual([]);
    expect(assumed({ snMva: undefined, k: 0 })).toEqual([]);
  });
});

describe("batteries in a grid", () => {
  test("plain JSON keeps them", () => {
    const grid = homeWith({ charging: "22:00-06:00", phase: "L2", k: 1.1, pMw: -0.001, qMvar: 0.0002 }).toJSON();
    expect(grid.batteries).toEqual([{ ...BATTERY, charging: "22:00-06:00", phase: "L2", k: 1.1, pMw: -0.001, qMvar: 0.0002 }]);
    expect(Network.fromJSON(JSON.stringify(grid)).toJSON()).toEqual(grid);
    expect(new Network().toJSON().batteries).toBeUndefined();
  });

  test("one change adds them to every second home", () => {
    const homes = [1, 2, 3, 4];
    const street: GridInput = {
      buses: homes.map((i) => ({ name: `House ${i}`, vnKv: 0.4 })), externalGrids: [{ bus: "House 1" }],
      loads: homes.map((i) => ({ name: `Home ${i}`, bus: `House ${i}`, pMw: 0.001 })),
    };
    const { grid, notes } = changeGrid(street, { batteries: [{ name: "Battery *", every: 2, capacityMwh: 0.01 }] });
    expect(grid.batteries).toEqual([
      { name: "Battery House 1", bus: "House 1", capacityMwh: 0.01 }, { name: "Battery House 3", bus: "House 3", capacityMwh: 0.01 },
    ]);
    expect(notes).toEqual([expect.stringContaining('Batteries "Battery *" added at 2 of 4 buses')]);
    const again = changeGrid(grid, { batteries: [{ name: "Battery *", charging: "solar peak" }] });
    expect(again.grid.batteries!.map(({ charging }) => charging)).toEqual(["solar peak", "solar peak"]);
    expect(again.notes.join()).toContain('charging unset -> "solar peak"');
  });

  test.each<[string, object, string]>([
    ["no size", { capacityMwh: undefined }, "capacityMwh is missing"],
    ["a size of 0", { capacityMwh: 0 }, "capacityMwh must be greater than 0, got 0."],
    ["another unit", { capacityMwh: undefined, capacityKwh: 10 }, "capacityKwh"],
    ["no power", { snMva: 0 }, "snMva must be greater than 0, got 0."],
    ["more energy out than in", { efficiencyPercent: 110 }, "efficiencyPercent must be at most 100, got 110."],
    ["another way to charge", { charging: "at night" }, 'charging must be "own solar", "solar peak" or hours such as "00:00-05:00", got "at night".'],
    ["a whole day", { charging: "00:00-24:00" }, 'got "00:00-24:00".'],
    ["a phase that does not exist", { phase: "L4" }, "phase"],
    ["a bus that does not exist", { bus: "Hoem" }, "Hoem"],
  ])("refuses %s", (_case, wrong, text) => {
    const [problem, ...others] = problemWith(() => homeWith(wrong as Partial<BatteryInput>));
    expect(problem).toContain('Battery "Battery": ');
    expect([problem, ...others].join("\n")).toContain(text);
  });
});

test.each<[string, [number, number] | undefined]>([
  ["00:00-05:00", [0, 300]], ["22:00-06:00", [1320, 360]], ["0:30 - 4:30", [30, 270]], ["22:00 to 6:00", [1320, 360]], ["1-5", [60, 300]],
  ["00:00\u201305:00", [0, 300]], [" 18:00-24:00 ", [1080, 1440]], ["24:00-05:00", [0, 300]],
  ["00:00-00:00", undefined], ["00:00-24:00", undefined], ["05:00", undefined], ["25:00-26:00", undefined], ["00:60-05:00", undefined],
  ["midnight to 5", undefined], ["", undefined], ["00:00-05:00, 13:00-16:00", undefined],
])("reads %s as hours", (text, expected) => {
  const hours = readHours(text);
  expect(hours && [hours.from, hours.to]).toEqual(expected);
});
