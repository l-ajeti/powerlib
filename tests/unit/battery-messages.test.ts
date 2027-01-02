import { describe, expect, test } from "vitest";
import {
  type BatteryInput, type GridInput, type LoadInput, Network, NetworkError, runPowerFlow, runShortCircuit, runTimeSeries, runUnknownPhases,
  type StaticGeneratorInput, summarize, summarizeTimeSeries, type TimeSeriesOptions, type TimeSeriesResult,
} from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";

const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 24 }, (_, hour) => at(hour));
/** In MW per MW. The sun shines from 10:00 to 16:00. */
const DAY = { values: { needs: hourly((hour) => (hour < 6 ? 0.5 : 1)), sun: hourly((hour) => (hour >= 10 && hour < 16 ? 1 : 0)) }, stepMinutes: 60 };
const NEEDS = { bus: "Home", pMw: 0.001, profile: "needs" } satisfies LoadInput;
const ROOF = { bus: "Home", pMw: 0.004, profile: "sun" } satisfies StaticGeneratorInput;
/** One that says everything, so that nothing has to be assumed. */
const FULL = { name: "Battery", bus: "Home", capacityMwh: 0.01, snMva: 0.005, efficiencyPercent: 90, charging: "own solar" } satisfies BatteryInput;

const gridWith = (batteries: Array<Partial<BatteryInput>>, more: Partial<GridInput> = {}): Network => Network.fromJSON({
  buses: [{ name: "Village", vnKv: 0.4 }, { name: "Home", vnKv: 0.4 }],
  externalGrids: [{ name: "Grid", bus: "Village" }],
  lines: [{ name: "Cable", fromBus: "Village", toBus: "Home", lengthKm: 0.3, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27, neutralPercent: 100 }],
  // Something always has to follow the values.
  loads: [NEEDS, { bus: "Village", pMw: 0.01, profile: "needs" }], staticGenerators: [ROOF],
  batteries: batteries.map((battery) => ({ ...FULL, ...battery })), ...more,
});
const over = (network: Network, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult => runTimeSeries(network, { profiles: DAY, ...options });

describe("over time, the result says what it assumes about batteries", () => {
  const FULL_EARLY = 'With "own solar", batteries fill up as soon as there is solar power to spare. ' +
    'With "solar peak", they would wait for the sunniest hours, which eases the grid on sunny days.';
  const assumed = (batteries: Array<Partial<BatteryInput>>, more: Partial<GridInput> = {}): readonly string[] => over(gridWith(batteries, more)).assumptions;
  /** Without the note that comes with every battery here. */
  const others = (batteries: Array<Partial<BatteryInput>>, more: Partial<GridInput> = {}): string[] =>
    assumed(batteries, more).filter((assumption) => assumption !== FULL_EARLY);

  test("if it only has a size", () => {
    const sizeOnly = { snMva: undefined, efficiencyPercent: undefined, charging: undefined };
    expect(assumed([sizeOnly, { ...sizeOnly, name: "Other" }, { name: "Full" }, { ...sizeOnly, name: "Off", inService: false }])).toEqual([
      `capacityMwh / 2 as snMva, 90 as efficiencyPercent and "own solar" as charging, for Battery "Battery" and Battery "Other".`, FULL_EARLY,
    ]);
    expect(assumed([{ snMva: undefined }, { name: "Other", efficiencyPercent: undefined }, { name: "Third", charging: undefined }])).toEqual([
      'capacityMwh / 2 as snMva, for Battery "Battery".', '90 as efficiencyPercent, for Battery "Other".',
      '"own solar" as charging, for Battery "Third".', FULL_EARLY,
    ]);
    expect(assumed([{ charging: "01:00-03:00" }])).toEqual([]);
  });

  const BEST_CASE = 'With "solar peak", batteries know how sunny each day will be. Real ones only have a forecast, so this is the best case.';

  test("how it charges, also if the grid says it", () => {
    expect(assumed([{}])).toEqual([FULL_EARLY]);
    expect(assumed([{ charging: undefined }])).toEqual(['"own solar" as charging, for Battery "Battery".', FULL_EARLY]);
    expect(assumed([{ charging: "solar peak" }])).toEqual([BEST_CASE]);
    expect(assumed([{ charging: "solar peak" }, { name: "Other" }])).toEqual([FULL_EARLY, BEST_CASE]);
  });

  test("what it would change to wait for the sunniest hours, also next to a limit on the feed-in", () => {
    const LOSES_LESS = 'With "own solar", batteries fill up as soon as there is solar power to spare. With "solar peak", they would wait for ' +
      "the sunniest hours, so that limits on feed-in hold back less. That only lowers the highest loading if homes with a battery no longer " +
      "reach their limit.";
    const LITTLE_ROOM = "A battery only has room for what it gave its home since it was last full. On sunny days, that can be too little to " +
      "keep the home below its limit. Then batteries do not lower the highest loading, even if every home has one.";
    const LIMITED = { ...ROOF, maxFeedInPercent: 60 };
    expect(assumed([{}], { staticGenerators: [LIMITED] })).toEqual([LOSES_LESS]);
    expect(assumed([{ charging: undefined }], { staticGenerators: [LIMITED] })).toEqual(['"own solar" as charging, for Battery "Battery".', LOSES_LESS]);
    // One that does not count, one where nothing is held back, and one somewhere else.
    for (const roof of [{ ...LIMITED, inService: false }, { ...ROOF, maxFeedInPercent: 100 }, { ...LIMITED, bus: "Village" }]) {
      expect(assumed([{}], { staticGenerators: [ROOF, roof] })).toContain(FULL_EARLY);
    }
    // At the other home, batteries would still ease the grid.
    const two = { staticGenerators: [LIMITED, { ...ROOF, bus: "Village" }] };
    expect(assumed([{}, { name: "Other", bus: "Village" }], two)).toContain(FULL_EARLY);
    expect(assumed([{}, { name: "Other", bus: "Village", charging: "solar peak" }], two)).toEqual([LOSES_LESS, BEST_CASE]);
    // Those that do wait can still leave their homes at the limit.
    expect(assumed([{ charging: "solar peak" }], { staticGenerators: [LIMITED] })).toEqual([BEST_CASE, LITTLE_ROOM]);
    expect(assumed([{ charging: "solar peak" }, { name: "Other" }], { staticGenerators: [LIMITED] })).toEqual([LOSES_LESS, BEST_CASE, LITTLE_ROOM]);
    expect(assumed([{ charging: "01:00-03:00" }], { staticGenerators: [LIMITED] })).toEqual([]);
  });

  test("that its power at one moment does not count", () => {
    expect(others([{ pMw: 0.005 }, { name: "Other", qMvar: 0.001 }, { name: "Third", pMw: 0 }])).toEqual([
      'pMw and qMvar of Battery "Battery" and Battery "Other" only count for a single moment, and not over time.',
    ]);
  });

  test("that it covers several homes at once", () => {
    const text = 'Several homes, or other loads of one kind, share a bus with Battery "Battery". A battery covers all of them together.';
    expect(others([{}], { loads: [NEEDS, NEEDS] })).toEqual([text]);
    expect(others([{}], { loads: [NEEDS, { ...NEEDS, profile: "sun" }] })).toEqual([]);
    expect(others([{}], { loads: [{ ...NEEDS, bus: "Village" }, { ...NEEDS, bus: "Village" }, NEEDS] })).toEqual([]);
    // Each of these loads has values of its own, under the same name.
    const cars = { bus: "Home", pMw: 0.011, mwhPerYear: 2, profile: "single car" };
    const { assumptions } = runTimeSeries(gridWith([{}], { loads: [cars, cars] }), { profiles: [DAY, germany2019], to: "2019-01-01" });
    expect(assumptions).toContain(text);
  });

  test("what values without a unit multiply, if it has values of its own", () => {
    const values = { ...DAY, values: { ...DAY.values, plan: hourly((hour) => (hour < 12 ? 0.5 : -0.5)), "kilowatts (kW)": hourly(() => 1) } };
    const about = (battery: Partial<BatteryInput>): readonly string[] => over(gridWith([{ charging: undefined, ...battery }]), { profiles: values }).assumptions;
    expect(about({ profile: "plan", snMva: undefined })).toEqual(['capacityMwh / 2 as snMva, for Battery "Battery".']);
    expect(about({ profile: "plan" })).toEqual([]);
    expect(about({ profile: "plan", snMva: undefined, pMw: 0.001 })).toEqual([]);
    expect(about({ profile: "kilowatts", snMva: undefined })).toEqual([]);
    expect(about({ profile: "kilowatts", pMw: 0.001 })).toEqual([
      'The values of "kilowatts" are a power of their own, so pMw does not matter where they are the profile.',
    ]);
  });

  test("the phase that it shares with the roof", () => {
    const roof: StaticGeneratorInput = { ...ROOF, phase: "L2" };
    const SHARED = 'the phase of the static generators at the same bus, as if they shared an inverter, for Battery "Battery".';
    const even = (what: string): string => `A third of the power on each phase for ${what} without a phase.`;
    expect(others([{}], { staticGenerators: [roof] })).toEqual([even("2 loads"), SHARED]);
    expect(others([{ phase: "L1" }], { staticGenerators: [roof] })).toEqual([even("2 loads")]);
    expect(others([{ phase: "all" }], { staticGenerators: [roof] })).toEqual([even("2 loads")]);
    // On two different phases, there is none to share.
    expect(others([{}], { staticGenerators: [roof, { ...roof, phase: "L1" }] })).toEqual([even("2 loads and 1 battery")]);
    const drawn = runUnknownPhases(gridWith([{}], { staticGenerators: [{ ...ROOF, phase: "unknown" }] }), { profiles: DAY, draws: 20 });
    expect(drawn.assumptions).toContain(SHARED);
  });
});

describe("over time, warnings say why a battery never does anything", () => {
  const warnings = (battery: Partial<BatteryInput>, more: Partial<GridInput> = {}, options: Partial<TimeSeriesOptions> = {}): readonly string[] =>
    over(gridWith([battery], more), options).warnings;
  const small: StaticGeneratorInput = { ...ROOF, pMw: 0.0005 };
  const constant = { ...NEEDS, pMw: 0.005, profile: undefined };
  const NEVER_MORE = "it never charges, because the static generators at its bus never make more than the loads there need.";
  const ALWAYS_MORE = "it always stays full, because the static generators at its bus make more than the loads there need at any time.";

  test.each<[string, Partial<BatteryInput>, Partial<GridInput>, string]>([
    ["no solar", {}, { staticGenerators: [] }, "it never charges, because it only takes power from static generators at its own bus, and there are none."],
    ["solar at another bus", { bus: "Village" }, { loads: [NEEDS] }, "it never charges, because it only takes power from static generators at its own bus, and there are none."],
    ["solar peak without solar", { charging: "solar peak" }, { staticGenerators: [] }, "it never charges, because it only takes power from static generators at its own bus, and there are none."],
    ["too little solar", {}, { staticGenerators: [small] }, NEVER_MORE],
    [
      "loads that always need as much", {}, { loads: [constant] },
      `${NEVER_MORE} These draw the same power day and night. If they are homes, give them the profile "home" and mwhPerYear.`,
    ],
    ["no load", {}, { loads: [] }, "it always stays full, because it only covers loads at its own bus, and there are none."],
    ["cheap hours without a load", { charging: "00:00-05:00" }, { loads: [], staticGenerators: [ROOF] }, "it always stays full, because it only covers loads at its own bus, and there are none."],
    [
      "solar without values", {}, { staticGenerators: [{ ...ROOF, profile: undefined }] },
      `${ALWAYS_MORE} They have no values over time. For solar, give them the profile "solar".`,
    ],
    ["generation that never rests", {}, { staticGenerators: [{ ...ROOF, profile: "needs" }] }, ALWAYS_MORE],
    ["hours that are too short", { charging: "02:00-02:20" }, { staticGenerators: [] }, "it never charges, because its hours are too short for steps of 60 minutes."],
  ])("%s", (_case, battery, grid, reason) => {
    expect(warnings(battery, grid)).toContain(`Battery "Battery": ${reason}`);
  });

  test("the others at its bus leave nothing", () => {
    const first = { name: "First", capacityMwh: 0.05, snMva: 0.05 };
    const { warnings } = over(gridWith([first, {}, { name: "Third" }]));
    expect(warnings).toEqual(['Battery "Battery": it does nothing, because the other batteries at its bus leave nothing for it. The same goes for Battery "Third".']);
    // One out of service takes nothing.
    const off = { ...first, inService: false };
    expect(over(gridWith([off, {}])).warnings).toEqual([]);
    expect(over(gridWith([off, { charging: "02:00-02:20" }], { staticGenerators: [] })).warnings.join()).toContain("its hours are too short");
  });

  test("but not if it works on some other day, or has values of its own", () => {
    const sun = [...hourly(() => 0), ...DAY.values.sun];
    const twoDays = { values: { needs: [...DAY.values.needs, ...DAY.values.needs], sun }, stepMinutes: 60, start: "2025-07-01" };
    const day = over(gridWith([{}]), { profiles: twoDays, from: "2025-07-01", to: "2025-07-01" });
    expect([day.battery("Battery").chargedMwh, day.warnings]).toEqual([0, []]);
    expect(over(gridWith([{}]), { profiles: { ...DAY, values: { ...DAY.values, "Battery (kW)": hourly(() => 0) } } }).warnings).toEqual([]);
  });

  test("steps that are too long", () => {
    const long = (stepMinutes: number): readonly string[] => {
      const every = <Value>(values: readonly Value[]): Value[] => values.filter((_, hour) => hour % (stepMinutes / 60) === 0);
      return over(gridWith([{}]), { profiles: { values: { needs: every(DAY.values.needs), sun: every(DAY.values.sun) }, stepMinutes } }).warnings;
    };
    expect(long(60)).toEqual([]);
    expect(long(120)).toEqual(["The steps have 120 minutes, which is too long for batteries. They fill up and run empty within a few hours."]);
  });
});

describe("one moment", () => {
  const still = { loads: [{ bus: "Home", pMw: 0.002 }], staticGenerators: [] };
  const IDLE = "it does nothing at this moment, because it has no pMw (below 0 while it feeds in). Over time, such as a whole year, it charges by itself.";

  test("a battery without a power does nothing, and the warning says so", () => {
    const network = gridWith([{}, { name: "Other" }, { name: "Third", pMw: 0 }, { name: "Off", inService: false }], still);
    const result = runPowerFlow(network);
    expect(result.warnings).toEqual([`Battery "Battery": ${IDLE} The same goes for Battery "Other".`]);
    expect(runPowerFlow(network, { checks: false }).warnings).toEqual([]);
    expect(summarize(network, result)).toContain("Loads draw 0.002 MW. Batteries draw 0 MW.\n");
  });

  test.each([[0.001, "Batteries draw 0.001 MW."], [-0.001, "Batteries feed in 0.001 MW."]])("with %d MW, the summary says what they do", (pMw, text) => {
    const network = gridWith([{ pMw }], still);
    const result = runPowerFlow(network);
    expect(result.warnings).toEqual([]);
    expect(summarize(network, result)).toContain(`Loads draw 0.002 MW. ${text}\n`);
  });

  test("from 11 kW on, all three phases are more likely", () => {
    const warningsFor = (pMw: number, phase: BatteryInput["phase"], loads: LoadInput[] = []): readonly string[] =>
      runPowerFlow(gridWith([{ capacityMwh: 0.03, snMva: 0.015, pMw, phase }], { ...still, loads })).warnings;
    const text = 'Battery "Battery": it has 11 kW on a single phase. From 11 kW on, equipment usually has all three, such as chargers for cars. If so, set phase to "all".';
    expect(warningsFor(0.011, "L1")).toEqual([text]);
    expect(warningsFor(-0.011, "L1")).toEqual([text]);
    for (const [pMw, phase] of [[0.0109, "L1"], [0.011, "all"], [0.011, undefined]] as const) expect(warningsFor(pMw, phase)).toEqual([]);
    expect(warningsFor(0.011, "L1", (["L2", "L3"] as const).map((phase) => ({ bus: "Home", pMw: 0.01, phase })))).toEqual([]);
  });
});

test("the text about a year names batteries as a part of the grid", () => {
  const text = summarizeTimeSeries(over(gridWith([{ charging: "solar peak" }])));
  expect(text).toContain("\n\nAssumed about the grid and the values over time:\n- With \"solar peak\"");
});

describe("short circuits", () => {
  const about = (battery: Partial<BatteryInput>): readonly string[] =>
    runShortCircuit(gridWith([{ k: 1, ...battery }], { externalGrids: [{ bus: "Village", sScMaxMva: 5, rxMax: 0.1 }], staticGenerators: [] })).warnings;
  test("a size in kWh or kVA gets a warning", () => {
    expect(about({ capacityMwh: 10, snMva: undefined })).toEqual([
      'Battery "Battery": capacityMwh is 10, a current of 7.22 kA at 0.4 kV. capacityMwh is in MWh, so 10 kWh is 0.01.',
    ]);
    expect(about({ snMva: 5 })).toEqual(['Battery "Battery": snMva is 5, a current of 7.22 kA at 0.4 kV. snMva is in MVA, so 5 kVA is 0.005.']);
    for (const fine of [{}, { capacityMwh: 10, k: 0, snMva: undefined }]) expect(about(fine)).toEqual([]);
  });
});

test("a wrong phase gets all the right ones, also the one for all three", () => {
  expect(() => gridWith([{ phase: "L4" as "L1" }])).toThrow(
    new NetworkError(['Battery "Battery": phase must be "L1" or "L2" or "L3" or "unknown" or "all", got "L4".']),
  );
});
