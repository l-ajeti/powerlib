import { describe, expect, test } from "vitest";
import {
  changeGrid, type GridChanges, type GridInput, Network, NetworkError, type PowerFlowOptions, runPowerFlow, runTimeSeries, runUnknownPhases,
  type StaticGeneratorInput, type TimeSeriesResult,
} from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";

const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 24 }, (_, hour) => at(hour));
const noon = (most: number): number[] => hourly((hour) => (hour >= 10 && hour < 16 ? most : 0));
/** The first two are in MW per MW. */
const DAY = { values: { needs: hourly(() => 1), sun: noon(1), "measured (kW)": noon(4), "other (kW)": noon(6) }, stepMinutes: 60 };

const ROOF = { name: "Roof", bus: "Home", pMw: 0.01, profile: "sun", maxFeedInPercent: 60 } satisfies StaticGeneratorInput;
const HOME = {
  buses: [{ name: "Village", vnKv: 0.4 }, { name: "Home", vnKv: 0.4 }],
  externalGrids: [{ name: "Grid", bus: "Village" }],
  lines: [{ name: "Cable", fromBus: "Village", toBus: "Home", lengthKm: 0.1, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27 }],
  // Something always has to follow the values.
  loads: [{ name: "Needs", bus: "Home", pMw: 0.001, profile: "needs" }, { name: "Others", bus: "Village", pMw: 0.01, profile: "needs" }],
} satisfies GridInput;
const gridWith = (roofs: ReadonlyArray<Partial<StaticGeneratorInput>>, more: Partial<GridInput> = {}): Network =>
  Network.fromJSON(JSON.parse(JSON.stringify({ ...HOME, staticGenerators: roofs.map((roof) => ({ ...ROOF, ...roof })), ...more })));

const over = (network: Network): TimeSeriesResult => runTimeSeries(network, { profiles: DAY });

describe("over time, the result says what a limit goes by", () => {
  const assumed = (roofs: ReadonlyArray<Partial<StaticGeneratorInput>>, more: Partial<GridInput> = {}): readonly string[] => over(gridWith(roofs, more)).assumptions;
  const NO_MATTER = (names: string): string => `The values of ${names} are a power of their own, so pMw does not matter where they are the profile.`;
  const measured = { pMw: 1, profile: "measured" };

  test("nothing if it is clear", () => {
    expect(assumed([{}])).toEqual([]);
    expect(assumed([{ pMw: undefined, mwhPerYear: 2.19, snMva: 0.001 }])).toEqual([]);
  });

  test("the highest power, if nobody says how large a roof is", () => {
    const text = (labels: string, size: string): string =>
      `The size of ${labels} is not known, so the limit goes by the highest power over time, ${size} kW. If you know it, give it as pMw.`;
    expect(assumed([measured])).toEqual([text('Static generator "Roof"', "4")]);
    expect(assumed([measured, { ...measured, name: "Other", profile: "other" }, { name: "Third" }])).toEqual([
      text('Static generator "Roof" and Static generator "Other"', "4 to 6"),
    ]);
    // In the order of the grid, even if the second one is at another bus.
    const three = [{ ...measured, profile: "other" }, { ...measured, name: "Second", bus: "Village" }, { ...measured, name: "Third" }];
    expect(assumed(three)).toEqual([text('Static generator "Roof", Static generator "Second" and Static generator "Third"', "4 to 6")]);
    // 6 hours at 1, for 1 kWh a day.
    expect(assumed([{ pMw: undefined, mwhPerYear: 0.365 }])).toEqual([text('Static generator "Roof"', "0.167")]);
    expect(assumed([{ ...measured, maxFeedInPercent: undefined }])).toEqual([NO_MATTER('"measured"')]);
    expect(assumed([{ ...measured, snMva: 0.005 }])).toEqual([NO_MATTER('"measured"')]);
    // In the built-in values, 1 is the size.
    const builtIn = gridWith([{ pMw: undefined, mwhPerYear: 9, profile: "solar" }], { loads: [{ bus: "Home", mwhPerYear: 3.5, profile: "home" }] });
    expect(runTimeSeries(builtIn, { profiles: germany2019, to: "2019-01-01" }).assumptions.join()).not.toMatch(/size|highest power/);
  });

  test("pMw, even if the values are a power of their own", () => {
    const sized = { ...measured, pMw: 0.005 };
    const text = 'The values of "measured" are a power of their own, so pMw of Static generator "Roof" only says how large it is, for the limit.';
    expect(assumed([sized])).toEqual([text]);
    expect(assumed([{ ...sized, maxFeedInPercent: undefined }])).toEqual([NO_MATTER('"measured"')]);
    expect(assumed([sized, { ...measured, name: "Other", maxFeedInPercent: undefined }])).toEqual([NO_MATTER('"measured"'), text]);
    // pMw and qMvar already have their own note then.
    expect(assumed([{ ...sized, qMvar: 0.001 }])).toEqual(['The values of "measured" are a power of their own, so pMw and qMvar only set the cos phi there. It is 0.981.']);
  });

  test("the limit alone, if nothing draws power there", () => {
    const text = 'Nothing draws power at the bus of Static generator "Roof", so the limit counts for all the power made there.';
    expect(assumed([{}], { loads: [HOME.loads[1]] })).toEqual([text]);
    expect(assumed([{}, { name: "Other", bus: "Village" }], { loads: [HOME.loads[1]] })).toEqual([text]);
    expect(assumed([{ maxFeedInPercent: undefined }], { loads: [HOME.loads[1]] })).toEqual([]);
    expect(assumed([{}], { loads: [{ bus: "Home", pMw: 0.001 }, HOME.loads[1]] })).toEqual(["There are no values for Load 0 (at Home), so the power stays the same all the time."]);
    const battery = { bus: "Home", capacityMwh: 0.01, snMva: 0.005, efficiencyPercent: 90, charging: "00:00-04:00" } as const;
    expect(assumed([{}], { loads: [HOME.loads[1]], batteries: [battery] })).not.toContain(text);
  });

  test("only it can change what has no values", () => {
    const still = { profile: undefined };
    expect(assumed([still, { name: "Other", ...still, maxFeedInPercent: undefined }])).toEqual([
      'There are no values for Static generator "Other", so the power stays the same all the time.',
      'There are no values for Static generator "Roof", so only the limit can change the power.',
    ]);
    const all = 'There are no values for Static generator "Roof", so the power stays the same all the time.';
    expect(assumed([{ ...ONLY_ENERGY, maxFeedInPercent: 60 }])).toEqual([all]);
    expect(assumed([{ ...ONLY_ENERGY, maxFeedInPercent: 0 }])).toEqual([all.replace("the power stays the same all the time", "only the limit can change the power")]);
  });
});

const SHARE = "maxFeedInPercent is 0.6, so hardly anything may reach the grid. It is in percent, so 60% is 60.";
const ABOVE = "maxFeedInPercent is 150, which is more than it ever feeds in, so this limit does nothing.";
const NO_SIZE = "maxFeedInPercent does nothing, because its size is not known. Give it as pMw.";
/** What nobody gives a size, a power or values. */
const ONLY_ENERGY = { pMw: undefined, profile: undefined, mwhPerYear: 9 };

describe("warnings say when a limit is unlikely", () => {
  test.each<[string, Array<Partial<StaticGeneratorInput>>, string[]]>([
    ["a share instead of percent", [{ maxFeedInPercent: 0.6 }], [`Static generator "Roof": ${SHARE}`]],
    ["several of them", [{ maxFeedInPercent: 0.6 }, { name: "Other", maxFeedInPercent: 0.6 }], [`Static generator "Roof": ${SHARE} The same goes for Static generator "Other".`]],
    ["1 instead of 100", [{ maxFeedInPercent: 1 }], ['Static generator "Roof": maxFeedInPercent is 1, so hardly anything may reach the grid. It is in percent, so 100% is 100.']],
    ["more than it can make", [{ maxFeedInPercent: 150 }], [`Static generator "Roof": ${ABOVE}`]],
    ["only the energy of a year", [ONLY_ENERGY], [`Static generator "Roof": ${NO_SIZE}`]],
    ["all in order", [{}, { maxFeedInPercent: 0 }, { maxFeedInPercent: 1.1 }, { maxFeedInPercent: 100 }, { ...ONLY_ENERGY, maxFeedInPercent: 0 }], []],
    ["no limit at all", [{ maxFeedInPercent: undefined }, { ...ONLY_ENERGY, maxFeedInPercent: undefined }], []],
  ])("%s", (_case, roofs, expected) => {
    const named = roofs.map((roof, i) => (i === 0 ? roof : { name: `Roof ${i}`, ...roof }));
    const network = gridWith(named);
    expect(over(network).warnings).toEqual(expected);
    const onUnknownPhases = gridWith(named, { loads: HOME.loads.map((load) => ({ ...load, phase: "unknown" })) });
    expect(runUnknownPhases(onUnknownPhases, { profiles: DAY, draws: 20 }).warnings).toEqual(expected);
    for (const options of [undefined, { checks: false }] satisfies Array<PowerFlowOptions | undefined>) {
      const unlikely = options === undefined ? expected : [];
      const withLimits = (warnings: readonly string[]): string[] => warnings.filter((warning) => warning.includes("maxFeedInPercent"));
      expect(withLimits(runPowerFlow(network, options).warnings)).toEqual(unlikely);
      expect(withLimits(runUnknownPhases(onUnknownPhases, { draws: 20, ...options }).warnings)).toEqual(unlikely);
    }
  });

  test("a roof out of service has none", () => {
    const network = gridWith([{ maxFeedInPercent: 0.6, inService: false }]);
    expect([over(network).warnings, runPowerFlow(network).warnings]).toEqual([[], []]);
  });

  test("above 100, one that holds something back is fine", () => {
    // Its highest value is above its size.
    expect(over(gridWith([{ maxFeedInPercent: 110, pMw: 0.0032, profile: "measured" }], { loads: [HOME.loads[1]] })).warnings).toEqual([]);
    expect(over(gridWith([{ maxFeedInPercent: 110, pMw: 0.004, profile: "measured" }], { loads: [HOME.loads[1]] })).warnings).toEqual([
      `Static generator "Roof": ${ABOVE.replace("150", "110")}`,
    ]);
  });

  test("several homes at one bus share it", () => {
    const text = 'Several homes, or other loads of one kind, share a bus with Static generator "Roof". The limit counts for all of them together, ' +
      "as in one building. If they are separate homes, that holds back too little, unless all have the same roof.";
    const [needs, others] = HOME.loads;
    const warnings = (loads: GridInput["loads"], roof: Partial<StaticGeneratorInput> = {}): readonly string[] => over(gridWith([roof], { loads })).warnings;
    expect(warnings([needs, { ...needs, name: "Neighbour" }])).toEqual([text]);
    expect(warnings([needs, { ...needs, name: "Neighbour" }], { maxFeedInPercent: undefined })).toEqual([]);
    // The others are at another bus, or a heat pump.
    expect(warnings([needs, others, { ...others, name: "More" }])).toEqual([]);
    expect(warnings([needs, { ...needs, name: "Heat pump", profile: "sun" }])).toEqual([]);
    const homes = [{ name: "A", bus: "Home", mwhPerYear: 3.5, profile: "home" }, { name: "B", bus: "Home", mwhPerYear: 2, profile: "home" }];
    const year = runTimeSeries(gridWith([{ profile: "solar" }], { loads: homes }), { profiles: germany2019, to: "2019-01-02" });
    expect(year.warnings).toEqual([text]);
  });
});

describe("other ways to write a limit", () => {
  const problemsIn = (act: () => unknown): readonly string[] => {
    try {
      act();
    } catch (error) {
      if (error instanceof NetworkError) return error.problems;
      throw error;
    }
    return [];
  };
  const GRID: GridInput = { ...HOME, staticGenerators: [ROOF] };
  const withFields = (list: "staticGenerators" | "loads" | "generators", fields: object): readonly string[] => {
    const item = { name: "Item", bus: "Home", pMw: 0.01, ...fields };
    return problemsIn(() => Network.fromJSON({ ...HOME, [list]: [item] } as GridInput));
  };

  test.each([
    "exportLimitPercent", "export_limit", "maxExportKw", "feedInLimit", "feedinlimitpercent", "maxFeedInMw", "feed_in_limit_percent", "maxFeedinPercent",
    "curtailment", "curtailToPercent", "injectionLimit", "maxPMw", "max_p_mw", "max_p_kw", "maxPowerKw", "maxPKw", "pMax", "p_max_mw",
  ])("%s gets the right field", (field) => {
    const text = `"${field}" is not a field here. Did you mean "maxFeedInPercent"? That is the most that may reach the grid, in percent of pMw, such as 60.`;
    expect(withFields("staticGenerators", { [field]: 60 })).toEqual([`Static generator "Item": ${text}`]);
    expect(problemsIn(() => changeGrid(GRID, { staticGenerators: [{ name: "*", [field]: 60 }] } as GridChanges))).toEqual([`Static generator "*": ${text}`]);
  });

  test("the right one takes the place of the wrong one", () => {
    const { maxFeedInPercent: _, ...roof } = ROOF;
    const wrong: GridInput = { ...GRID, staticGenerators: [Object.assign(roof, { exportLimitPercent: 70 })] };
    const { grid, notes } = changeGrid(wrong, { staticGenerators: [{ name: "Roof", maxFeedInPercent: 60 }] });
    expect(notes).toEqual(['Static generator "Roof": exportLimitPercent 70 -> unset, maxFeedInPercent unset -> 60.']);
    expect(Network.fromJSON(grid).staticGenerators.get("Roof").maxFeedInPercent).toBe(60);
  });

  test("other lists and the grid itself say where it belongs", () => {
    const where = "A limit on feed-in belongs to staticGenerators, as maxFeedInPercent.";
    expect(withFields("loads", { exportLimitPercent: 60 })).toEqual([`Load "Item": "exportLimitPercent" is not a field here. ${where}`]);
    expect(withFields("loads", { maxFeedInPercent: 60 })).toEqual([`Load "Item": "maxFeedInPercent" is not a field here. ${where}`]);
    expect(problemsIn(() => Network.fromJSON({ ...GRID, maxFeedInPercent: 60 } as GridInput))).toEqual([`"maxFeedInPercent" is not a field of the grid. ${where}`]);
    // The most that a power plant can make is something else.
    expect(withFields("generators", { vmPu: 1, maxPMw: 60 }).join()).not.toContain("maxFeedInPercent");
    expect(withFields("loads", { maxPMw: 60 }).join()).not.toContain("maxFeedInPercent");
  });

  test("60% as text says what to write instead", () => {
    expect(withFields("staticGenerators", { maxFeedInPercent: "60%" })).toEqual([
      'Static generator "Item": maxFeedInPercent must be 0 or more, got "60%". It is in percent, so write 60.',
    ]);
    const change = (fields: object) => problemsIn(() => changeGrid(GRID, { staticGenerators: [{ name: "*", ...fields }] } as GridChanges));
    expect(change({ maxFeedInPercent: "60 %" })).toEqual(['Static generator "*": maxFeedInPercent must be a number, got "60 %". It is in percent, so write 60.']);
    expect(withFields("staticGenerators", { maxFeedInPercent: "60" })).toEqual(['Static generator "Item": maxFeedInPercent must be 0 or more, got "60".']);
    // A share of something else is not clear, and a plain text is no number.
    expect(change({ pMw: "60%" })).toEqual(['Static generator "*": pMw "60%" is not clear. "+10%" means a tenth more than now, and "-10%" a tenth less.']);
    expect(withFields("staticGenerators", { maxFeedInPercent: "sixty" })).toEqual(['Static generator "Item": maxFeedInPercent must be 0 or more, got "sixty".']);
    expect(withFields("staticGenerators", { maxFeedInPercent: -1 })).toEqual(['Static generator "Item": maxFeedInPercent must be 0 or more, got -1.']);
    expect(withFields("staticGenerators", { pMw: "60%" })).toEqual(['Static generator "Item": pMw must be a number, got "60%".']);
  });

  test("with a sign, it changes the limit that is there", () => {
    const { notes } = changeGrid(GRID, { staticGenerators: [{ name: "*", maxFeedInPercent: "-50%" }] });
    expect(notes).toEqual(["Every static generator (1): maxFeedInPercent 60 -> 30."]);
  });
});
