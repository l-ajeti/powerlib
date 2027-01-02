import { afterEach, describe, expect, test, vi } from "vitest";
import {
  builtInEngine, type ConvergedPowerFlow, type GridInput, Network, NetworkError, type PowerFlowResult, type Profiles, runPowerFlow,
  runShortCircuit, runTimeSeries, type TimeSeriesOptions,
} from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";

const VILLAGE = {
  buses: [{ name: "Station", vnKv: 20 }, { name: "Village", vnKv: 20 }],
  externalGrids: [{ name: "Grid", bus: "Station" }],
  lines: [{ name: "Cable", fromBus: "Station", toBus: "Village", lengthKm: 10, rOhmPerKm: 0.2, xOhmPerKm: 0.1, cNfPerKm: 250, maxIKa: 0.2 }],
} satisfies GridInput;
const withLoad = (load: object, more: Partial<GridInput> = {}): Network =>
  Network.fromJSON({ ...VILLAGE, loads: [{ name: "Homes", bus: "Village", ...load }], ...more } as GridInput);

/** Values for a day, in steps of 12 hours unless there are more of them. Their mean is 0.5. */
const HALF_DAYS = { values: { v: [0.25, 0.75] }, stepMinutes: 720 };
const hourly = (values: (hour: number) => number, hours = 24): number[] => Array.from({ length: hours }, (_, hour) => values(hour));

describe("how values become power", () => {
  /** Active and reactive power in the first half of the day. */
  const powerOf = (load: object, profiles: Profiles = HALF_DAYS): number[] => {
    const { pMw, qMvar } = runTimeSeries(withLoad(load), { profiles, checks: false }).networkAt("00:00").loads.get("Homes");
    return [pMw, qMvar];
  };
  /** The same values under another name, and maybe more. */
  const named = (name: string, more = {}): Profiles => ({ ...HALF_DAYS, values: { [name]: [0.25, 0.75], ...more } });

  test.each<[string, object, Profiles, number[]]>([
    ["factors multiply pMw, and qMvar with it", { pMw: 4, qMvar: 1, profile: "v" }, HALF_DAYS, [1, 0.25]],
    ["scaling stays apart", { pMw: 4, qMvar: 1, scaling: 0.5, profile: "v" }, HALF_DAYS, [1, 0.25]],
    ["values with the name of the load", { pMw: 4, qMvar: 1 }, named("Homes"), [1, 0.25]],
    ["mwhPerYear sets the mean, here to 1 MW", { mwhPerYear: 8760, profile: "v" }, HALF_DAYS, [0.5, 0]],
    ["then pMw only matters for the share of reactive power", { pMw: 4, qMvar: 1, mwhPerYear: 8760, profile: "v" }, HALF_DAYS, [0.5, 0.125]],
    ["without pMw, qMvar belongs to the mean", { qMvar: 0.2, mwhPerYear: 8760, profile: "v" }, HALF_DAYS, [0.5, 0.1]],
    ["a power takes the place of pMw", { pMw: 4, qMvar: 1, profile: "v" }, named("v (MW)"), [0.25, 0.0625]],
    ["the unit can be part of the profile as well", { pMw: 4, qMvar: 1, profile: "v (kW)" }, named("v [kW]"), [0.00025, 0.0000625]],
    ["or only there", { pMw: 4, qMvar: 1, profile: "v (kW)" }, HALF_DAYS, [0.00025, 0.0000625]],
    ["an energy counts for its step of 12 hours", { pMw: 4, qMvar: 1, profile: "v" }, named("v_kWh"), [0.25 / 12_000, 0.0625 / 12_000]],
    ["a share in percent", { pMw: 4, qMvar: 1, profile: "v" }, named("v (%)"), [0.01, 0.0025]],
    ["with mwhPerYear, only the form of a power matters", { mwhPerYear: 8760, profile: "v" }, named("v (kW)"), [0.5, 0]],
    ["but a measured power of the load itself stays", { mwhPerYear: 8760 }, named("Homes (MW)"), [0.25, 0]],
    ["from a meter, values with its own name are kW", { pMw: 4 }, { ...named("Homes"), ownNamesInKw: true }, [0.00025, 0]],
    ["and all others are factors", { pMw: 4, profile: "v" }, { ...HALF_DAYS, ownNamesInKw: true }, [1, 0]],
    ["reactive power with factors of its own", { pMw: 4, qMvar: 1, profile: "v" }, { ...HALF_DAYS, reactive: { v: [0.1, 0.2] } }, [1, 0.1]],
    ["next to a power", { pMw: 4, qMvar: 1, profile: "v" }, { ...named("v (MW)"), reactive: { v: [0.1, 0.2] } }, [0.25, 0.1]],
    ["reactive power with a unit", { pMw: 4, qMvar: 1, profile: "v" }, named("v (MW)", { "v (kvar)": [100, 200] }), [0.25, 0.1]],
    ["mwhPerYear sets the size of both", { mwhPerYear: 8760, profile: "v" }, named("v (kW)", { "v (kvar)": [0.1, 0.2] }), [0.5, 0.2]],
    ["reactive power only", { pMw: 0, qMvar: 1, profile: "v" }, HALF_DAYS, [0, 0.25]],
    ["a power for a load without pMw leaves its qMvar as it is", { pMw: 0, qMvar: 1, profile: "v" }, named("v (MW)"), [0.25, 1]],
  ])("%s", (_case, load, profiles, expected) => {
    expect(powerOf(load, profiles)).toEqual(expected.map((value) => expect.closeTo(value, 12)));
  });

  test("the energy of a year is mwhPerYear", () => {
    const profiles = { values: { v: hourly((hour) => 1 + Math.sin(hour), 8760) }, stepMinutes: 60 };
    const { energy, months } = runTimeSeries(withLoad({ mwhPerYear: 3.5, profile: "v" }), { profiles });
    expect(energy.loadsMwh).toBeCloseTo(3.5, 9);
    expect(months.reduce((sum, month) => sum + month.energy.loadsMwh, 0)).toBeCloseTo(3.5, 9);
  });

  test("generation follows values too, but a slack generator and what is out of service do not", () => {
    const network = Network.fromJSON({
      ...VILLAGE,
      staticGenerators: [
        { name: "Solar", bus: "Village", pMw: 2, qMvar: 0.4, profile: "v" }, { name: "Old", bus: "Village", pMw: 2, inService: false, profile: "?" },
      ],
      generators: [{ name: "Plant", bus: "Village", pMw: 1, profile: "v" }, { name: "Slack", bus: "Station", pMw: 1, slack: true, profile: "v" }],
    });
    const { networkAt, energy } = runTimeSeries(network, { profiles: HALF_DAYS });
    const now = networkAt("12:00");
    expect(now.staticGenerators.get("Solar")).toMatchObject({ pMw: 1.5, qMvar: expect.closeTo(0.3, 12) });
    expect([now.staticGenerators.get("Old").pMw, now.generators.get("Plant").pMw, now.generators.get("Slack").pMw]).toEqual([2, 0.75, 1]);
    expect([energy.staticGeneratorsMwh, energy.loadsMwh]).toEqual([expect.closeTo(24, 9), 0]);
    // The network itself stays as it was.
    expect(network.staticGenerators.get("Solar").pMw).toBe(2);
  });
});

describe("which values something follows", () => {
  const day = (value: number): number[] => [value, value];

  test("its profile, then its own name, and the first source that has it", () => {
    const network = Network.fromJSON({
      ...VILLAGE,
      loads: [{ name: "A", bus: "Village", pMw: 1, profile: "x" }, { name: "B", bus: "Village", pMw: 1 }, { name: "C", bus: "Village", pMw: 1 }],
      staticGenerators: [{ name: "B", bus: "Village", pMw: 1 }],
    });
    const profiles = [
      { values: { x: day(0.1), A: day(0.2), B: day(0.3) }, stepMinutes: 720 }, { values: { B: day(0.4), x: day(0.5) }, stepMinutes: 720 },
    ];
    const { networkAt, warnings, assumptions } = runTimeSeries(network, { profiles });
    const now = networkAt(0);
    expect([...now.loads].map(({ pMw }) => pMw)).toEqual([0.1, 0.3, 1]);
    // The values already belong to the load with this name.
    expect(now.staticGenerators.get("B").pMw).toBe(1);
    expect(assumptions).toEqual(['There are no values for Load "C" and Static generator "B", so the power stays the same all the time.']);
    expect(warnings).toEqual(['Nothing in the grid has the name of these values, so they are not used: "A".', expect.stringContaining("71.4%")]);
  });

  test("the results say what pMw still means for values that are a power", () => {
    const profiles = { values: { "meter (kW)": day(100), "roof (kW)": day(50) }, stepMinutes: 720 };
    const said = (loads: object[], solar = {}): readonly string[] => {
      const roof = { name: "Roof", bus: "Village", pMw: 1, profile: "roof", ...solar };
      const all = loads.map((load, i) => ({ name: `L${i}`, bus: "Village", profile: "meter", ...load }));
      return runTimeSeries(Network.fromJSON({ ...VILLAGE, loads: all, staticGenerators: [roof] } as GridInput), { profiles }).assumptions;
    };
    const roof = 'The values of "roof" are a power of their own, so pMw does not matter where they are the profile.';
    const meter = 'The values of "meter" are a power of their own, so pMw and qMvar only set the cos phi there. It is';
    expect(said([{ pMw: 1 }])).toEqual([roof.replace('"roof"', '"meter" and "roof"')]);
    expect(said([{ pMw: 0.4, qMvar: 0.3 }])).toEqual([roof, `${meter} 0.8.`]);
    expect(said([{ pMw: 1, qMvar: 0.05 }, { pMw: 0.4, qMvar: -0.3 }])).toEqual([roof, `${meter} 0.8 to 0.999.`]);
    // An inverter with a curve goes by neither of them.
    expect(said([{ pMw: 1 }], { qMvar: 0.1, qCurve: "Q(V)", snMva: 1 })).toEqual(said([{ pMw: 1 }]));
  });

  test("shorter steps and other years fit together", () => {
    const network = withLoad({ pMw: 1, profile: "quarter hours" }, { staticGenerators: [{ name: "Solar", bus: "Village", pMw: 1, profile: "hours" }] });
    const { networkAt, stepMinutes, steps, from, to } = runTimeSeries(network, {
      profiles: [
        { values: { "quarter hours": Array.from({ length: 96 }, (_, i) => i / 96) }, stepMinutes: 15, start: "2025-07-09 00:00" },
        { values: { hours: hourly((hour) => (Math.floor(hour / 24) === 189 ? (hour % 24) / 24 : 0), 8760) }, stepMinutes: 60 },
      ],
    });
    expect([stepMinutes, steps, from, to]).toEqual([15, 96, "2025-07-09 00:00", "2025-07-09 23:45"]);
    const now = networkAt("2025-07-09 13:45");
    expect([now.loads.get("Homes").pMw, now.staticGenerators.get("Solar").pMw]).toEqual([55 / 96, 13 / 24]);
  });

  test("the results say if values are from another year", () => {
    const network = withLoad({ pMw: 1, profile: "now" }, { staticGenerators: [{ name: "Solar", bus: "Village", pMw: 1, profile: "then" }] });
    const year = (name: string, start: string): Profiles => ({ values: { [name]: hourly((hour) => hour / 8760, 8760) }, stepMinutes: 60, start });
    const { networkAt, from, assumptions } = runTimeSeries(network, {
      profiles: [year("now", "2025-01-01 00:00"), year("then", "2019-01-01 00:00")], from: "2025-07-09", to: "2025-07-09",
    });
    expect([from, networkAt("2025-07-09 12:00").staticGenerators.get("Solar").pMw]).toEqual(["2025-07-09 00:00", (189 * 24 + 12) / 8760]);
    expect(assumptions).toEqual(['The values of "then" are from another year. They go by the date, so weekdays do not match.']);
  });

  test("a day or a week repeats, and the results say so", () => {
    const staticGenerators = [{ name: "Solar", bus: "Village", pMw: 1, profile: "sun" }];
    const { networkAt, assumptions, hours } = runTimeSeries(withLoad({ pMw: 1, profile: "v" }, { staticGenerators }), {
      profiles: [
        // Nothing follows these, so they do not count.
        { values: { "of July": Array(31 * 24).fill(1) as number[] }, stepMinutes: 60, start: "2025-07-01 00:00" },
        { values: { sun: hourly((hour) => hour / 24) }, stepMinutes: 60 },
        { values: { v: hourly((hour) => Math.floor(hour / 24), 7 * 24) }, stepMinutes: 60 },
      ],
    });
    expect([hours, assumptions]).toEqual([7 * 24, ['The values of "sun" are for a single day, so every day is the same.']]);
    const sunday = networkAt("day 7 06:00");
    expect([sunday.loads.get("Homes").pMw, sunday.staticGenerators.get("Solar").pMw]).toEqual([6, 0.25]);

    // 1 July 2025 was a Tuesday.
    const loads = [{ name: "A", bus: "Village", pMw: 1, profile: "v" }, { name: "B", bus: "Village", pMw: 1, profile: "of July" }];
    const july = runTimeSeries(Network.fromJSON({ ...VILLAGE, loads }), {
      profiles: [
        { values: { v: hourly((hour) => Math.floor(hour / 24), 7 * 24) }, stepMinutes: 60 },
        { values: { "of July": Array(31 * 24).fill(1) as number[] }, stepMinutes: 60, start: "2025-07-01 00:00" },
      ],
    });
    expect(["2025-07-01 12:00", "2025-07-06 23:00", "2025-07-07 00:00"].map((time) => july.networkAt(time).loads.get("A").pMw)).toEqual([1, 6, 0]);
    expect(july.assumptions).toEqual(['The values of "v" are for a week, so all weeks are the same, from Monday to Sunday.']);
  });

  test("values for a kind of equipment, only as a profile", () => {
    const typical = { home: { about: 'The values of "home" are made up.', mwhPerYear: 3 }, shop: { about: "Not used." } };
    const profiles = { values: { home: day(1), shop: day(1) }, stepMinutes: 720, typical };
    const homes = (...loads: object[]) => Network.fromJSON({
      ...VILLAGE, loads: loads.map((load, i) => ({ name: `Home ${i + 1}`, bus: "Village", pMw: 0.001, profile: "home", ...load })),
      staticGenerators: [{ name: "home", bus: "Village", pMw: 0.002 }, { name: "Solar", bus: "Village", pMw: 1, profile: "home" }],
    } as GridInput);
    const { warnings, assumptions, networkAt } = runTimeSeries(homes({}, { mwhPerYear: 20 }), { profiles });
    expect(networkAt(0).staticGenerators.get("home").pMw).toBe(0.002);
    expect(assumptions).toEqual([typical.home.about, 'There are no values for Static generator "home", so the power stays the same all the time.']);
    // 1 kW all year is 8.76 MWh.
    expect(warnings).toEqual([]);
    expect(runTimeSeries(homes({ pMw: 0.002, scaling: 0.6 }, { pMw: 0.002, scaling: 0.6, name: "Village" }), { profiles }).warnings).toEqual([
      'Load "Home 1": with "home" and pMw 0.002, it uses 10.5 MWh a year. A usual one needs about 3. If it is a single one, give it mwhPerYear. The same goes for Load "Village".',
    ]);
  });

  test("a warning if a small grid follows the mean of a whole country", () => {
    const warningsAt = (vnKv: number, ...names: string[]): readonly string[] => {
      const staticGenerators = names.map((profile, i) => ({ name: `Plant ${i + 1}`, bus: "Region", pMw: 0.01, profile }));
      const grid = { buses: [{ name: "Region", vnKv }], externalGrids: [{ name: "Grid", bus: "Region" }], staticGenerators };
      return runTimeSeries(Network.fromJSON(grid as GridInput), { profiles: germany2019, every: 1000 }).warnings;
    };
    const warning = '"German solar" is the mean of a whole country, so its peaks are too low for a single place. These fit better: "solar", ' +
      '"solar south", "solar east" and "solar west".';
    expect(warningsAt(0.4, "German solar")).toEqual([`Static generator "Plant 1": ${warning}`]);
    expect(warningsAt(20, "German solar", "German solar")).toEqual([`Static generator "Plant 1": ${warning} The same goes for Static generator "Plant 2".`]);
    expect(warningsAt(110, "German solar")).toEqual([]);
    // There is nothing better for wind.
    expect(warningsAt(0.4, "solar", "solar south", "German onshore wind")).toEqual([]);
  });

  test("equipment without values stays constant, with mwhPerYear at its average", () => {
    const loads = [{ name: "A", bus: "Village", pMw: 1, profile: "v" }, { name: "B", bus: "Village", mwhPerYear: 876 }];
    const { networkAt, assumptions } = runTimeSeries(Network.fromJSON({ ...VILLAGE, loads }), { profiles: HALF_DAYS });
    expect([...networkAt("12:00").loads].map(({ pMw }) => pMw)).toEqual([0.75, 0.1]);
    expect(assumptions).toEqual(['There are no values for Load "B", so the power stays the same all the time.']);
  });

  test("a warning if that is most of the load, because the values of homes are easy to forget", () => {
    const warningsWith = (...loads: object[]): readonly string[] => {
      const staticGenerators = [{ name: "Solar", bus: "Village", pMw: 1, profile: "v" }];
      const named = loads.map((load, i) => ({ name: `Load ${i}`, bus: "Village", ...load }));
      return runTimeSeries(Network.fromJSON({ ...VILLAGE, loads: named, staticGenerators } as GridInput), { profiles: HALF_DAYS }).warnings;
    };
    const advice = "the same power day and night. If that should change over time, give them a profile.";
    // On average, the values are 0.5.
    expect(warningsWith({ pMw: 1, profile: "v" }, { pMw: 0.5 })).toEqual([]);
    expect(warningsWith({ mwhPerYear: 876, profile: "v" }, { mwhPerYear: 800 })).toEqual([]);
    expect(warningsWith({ pMw: 1, profile: "v" }, { pMw: 1, scaling: 1.5 })).toEqual([
      `Loads without values draw 75% of the energy of all loads, with ${advice}`,
    ]);
    expect(warningsWith({ mwhPerYear: 876, profile: "v" }, { mwhPerYear: 876 * 4 })).toEqual([
      `Loads without values draw 80% of the energy of all loads, with ${advice}`,
    ]);
    expect(warningsWith({ pMw: 1 })).toEqual([`No load has values, so all of them draw ${advice}`]);
    expect(warningsWith({ pMw: 0 })).toEqual([]);
    expect(warningsWith()).toEqual([]);
  });

  test("with what a home uses, if these loads would need much more", () => {
    const warningsAt = (vnKv: number, loads: readonly object[], profiles: Profiles = germany2019): readonly string[] => {
      const named = loads.map((load, i) => ({ name: `Home ${i + 1}`, bus: "Street", ...load }));
      const staticGenerators = [{ name: "Roof", bus: "Street", pMw: 0.01, profile: Object.keys(profiles.values).at(-1) }];
      const grid = { buses: [{ name: "Street", vnKv }], externalGrids: [{ name: "Grid", bus: "Street" }], loads: named, staticGenerators };
      return runTimeSeries(Network.fromJSON(grid as GridInput), { profiles, every: 1000 }).warnings.filter((text) => text.includes("day and night"));
    };
    const all = "No load has values, so all of them draw the same power day and night.";
    const some = (percent: number) => `Loads without values draw ${percent}% of the energy of all loads, with the same power day and night.`;
    const ifHomes = (mwh: number) => `That makes ${mwh} MWh a year for each one at up to 1 kV, and a home needs about 3. If they are homes, this is their highest power or that of one moment, and not the usual one. So`;
    const give = (name: string) => `give them a profile: loads [{"name": "${name}", "profile": "home", "mwhPerYear": 3}].`;
    const usual = "If that should change over time, give them a profile.";
    expect(warningsAt(0.4, [{ pMw: 0.006 }, { pMw: 0.004, scaling: 0.5 }])).toEqual([`${all} ${ifHomes(35)} ${give("Home *")}`]);
    expect(warningsAt(0.4, [{ pMw: 0.006 }])).toEqual([`${all} ${ifHomes(52.6)} ${give("Home 1")}`]);
    // Only the names of those without values, because "*" would take the values of the others away.
    const charger = { name: "Charger", pMw: 0.0037, profile: "single car" };
    expect(warningsAt(0.4, [{ pMw: 0.006 }, { pMw: 0.006 }, charger])).toEqual([`${some(98.1)} ${ifHomes(52.6)} ${give("Home *")}`]);
    expect(warningsAt(0.4, [{ name: "Miller", pMw: 0.006 }, { name: "Smith", pMw: 0.006 }])).toEqual([`${all} ${ifHomes(52.6)} ${give("*")}`]);
    for (const other of ["Smith", undefined]) {
      expect(warningsAt(0.4, [{ name: "Miller", pMw: 0.006 }, { name: other, pMw: 0.006 }, charger])).toEqual([
        `${some(98.1)} ${ifHomes(52.6)} give each of them the profile "home" and mwhPerYear.`,
      ]);
    }
    // A home that is switched off can have the same name as the others, and one without power should not get any.
    expect(warningsAt(0.4, [{ pMw: 0.006 }, { pMw: 0.006 }, { pMw: 0.006, inService: false }])[0]).toContain(give("Home *"));
    expect(warningsAt(0.4, [{ pMw: 0.006 }, { pMw: 0.006 }, { pMw: 0 }])[0]).toContain('give each of them the profile "home"');

    // 1 kW all year is 8.76 MWh, which could be right, and so could a factory at 20 kV.
    expect(warningsAt(0.4, [{ pMw: 0.001 }, { mwhPerYear: 9 }])).toEqual([`${all} ${usual}`]);
    expect(warningsAt(20, [{ pMw: 0.006 }])).toEqual([`${all} ${usual}`]);
    expect(warningsAt(0.4, [{ pMw: 0.006 }], HALF_DAYS)).toEqual([`${all} ${usual}`]);
  });
});

describe("missing values", () => {
  const profiles = { values: { v: hourly((hour) => ([5, 12, 13, 23].includes(hour) ? NaN : hour)) }, stepMinutes: 60 };
  const network = withLoad({ pMw: 0.1, profile: "v" });

  test("a gap of up to an hour is filled, and longer ones are left out", () => {
    const { networkAt, hours, hoursWithoutValues, gaps, steps, calculated, energy, assumptions } = runTimeSeries(network, { profiles });
    expect(networkAt("05:00").loads.get("Homes").pMw).toBeCloseTo(0.5, 12);
    expect({ hours, hoursWithoutValues, steps, calculated }).toEqual({ hours: 21, hoursWithoutValues: 3, steps: 24, calculated: 21 });
    expect(gaps).toEqual([{ from: "12:00", to: "13:00", names: ["v"] }, { from: "23:00", to: "23:00", names: ["v"] }]);
    expect(energy.loadsMwh).toBeCloseTo(0.1 * (276 - 12 - 13 - 23), 9);
    expect(assumptions).toEqual(['1 missing value is filled in from those around it, in "v".']);
    expect(() => networkAt("12:00")).toThrow('There are no values for "12:00". They go from 00:00 to 23:00, but some are missing.');
    expect(() => networkAt("noon")).toThrow('There are no values for "noon". They go from 00:00 to 23:00.');
    expect(() => networkAt(24)).toThrow("There are no values for 24. They go from 00:00 to 23:00.");
  });

  test("a gap has the names of all values that are missing in it, within the part that is calculated", () => {
    const without = (...missing: number[]): number[] => hourly((hour) => (missing.includes(hour) ? NaN : 1), 48);
    const values = { v: without(3, 4, 23, 24), w: without(24, 25, 40, 41), x: without(6, 7) };
    const grid = withLoad({ pMw: 0.1, profile: "v" }, { staticGenerators: [{ name: "Solar", bus: "Village", pMw: 0.1, profile: "w" }] });
    const { gaps, hoursWithoutValues } = runTimeSeries(grid, { profiles: { values, stepMinutes: 60, start: "2025-07-08 00:00" }, from: "2025-07-08 04:00" });
    expect(gaps).toEqual([
      { from: "2025-07-08 04:00", to: "2025-07-08 04:00", names: ["v"] }, { from: "2025-07-08 23:00", to: "2025-07-09 01:00", names: ["v", "w"] },
      { from: "2025-07-09 16:00", to: "2025-07-09 17:00", names: ["w"] },
    ]);
    expect(hoursWithoutValues).toBe(6);
  });

  test("values that start later or end earlier than others leave a gap", () => {
    const ones = (count: number): number[] => hourly(() => 1, count);
    const grid = withLoad({ pMw: 0.1, profile: "v" }, { staticGenerators: [{ name: "Solar", bus: "Village", pMw: 0.1, profile: "w" }] });
    const sources = [
      { values: { v: ones(48) }, stepMinutes: 60, start: "2025-07-08 00:00" }, { values: { w: ones(30) }, stepMinutes: 60, start: "2025-07-08 12:00" },
    ];
    const { gaps, hours, hoursWithoutValues } = runTimeSeries(grid, { profiles: sources });
    expect(gaps).toEqual([
      { from: "2025-07-08 00:00", to: "2025-07-08 11:00", names: ["w"] }, { from: "2025-07-09 18:00", to: "2025-07-09 23:00", names: ["w"] },
    ]);
    expect([hours, hoursWithoutValues]).toEqual([30, 18]);
  });

  test("null and text from a file count as missing", () => {
    const values = { v: [1, null, 1, "x", 1, 1] as unknown as number[] };
    const { assumptions, hours } = runTimeSeries(network, { profiles: { values, stepMinutes: 15 } });
    expect([assumptions, hours]).toEqual([['2 missing values are filled in from those around them, in "v".'], 1.5]);
  });
});

describe("problems with the values", () => {
  const run = (load: object, profiles: Profiles | Profiles[], options: Partial<TimeSeriesOptions> = {}) =>
    runTimeSeries(withLoad(load), { profiles, ...options });
  const FOLLOWS = { pMw: 1, profile: "v" };
  const values = (count: number, value = 1): Profiles => ({ values: { v: Array(count).fill(value) as number[] }, stepMinutes: 60 });

  test.each<[string, () => unknown, string]>([
    ["an unknown profile", () => run({ pMw: 1, profile: "hme" }, { values: { home: [1], shop: [1] }, stepMinutes: 60 }), 'Load "Homes": there are no values named "hme". There are values for "home" and "shop".'],
    [
      "an unknown profile, with values of one's own and others", () => run({ pMw: 1, profile: "cold store" }, [{ values: { "Kühlhaus (kWh)": [1] }, stepMinutes: 60 }, germany2019]),
      'Load "Homes": there are no values named "cold store". There are values for "Kühlhaus (kWh)", "single car", "home", "heat pump", "electric car", "solar", "solar south", ' +
        '"solar east", "solar west", "German load", "German solar", "German onshore wind" and "German offshore wind".',
    ],
    [
      // "solar" alone would be closer, but the file has names of its own.
      "an unknown profile, close to a built-in one", () => run({ pMw: 1, profile: "Solar (kW)" }, [{ values: { "Hall (kW)": [1], "Panels (kW)": [1] }, stepMinutes: 60 }, germany2019]),
      'Load "Homes": there are no values named "Solar (kW)". There are values for "Hall (kW)", "Panels (kW)", "single car", "home", "heat pump", "electric car", "solar", ' +
        '"solar south", "solar east", "solar west", "German load", "German solar" and 2 more.',
    ],
    [
      "an unknown profile among many, with built-in ones after them",
      () => run({ pMw: 1, profile: "Solar 1" }, [{ values: Object.fromEntries(hourly((i) => i).map((i) => [`roof ${i}`, [1]])), stepMinutes: 60 }, germany2019]),
      'Load "Homes": there are no values named "Solar 1". Closest names: "solar", "roof 1", "roof 11".',
    ],
    [
      "an unknown profile among many", () => run({ pMw: 1, profile: "v1x" }, { values: Object.fromEntries(hourly((i) => i).map((i) => [`v${i}`, [1]])), stepMinutes: 60 }),
      'Load "Homes": there are no values named "v1x". Closest names: "v1", "v10", "v11".',
    ],
    [
      "values that belong to other days",
      () => runTimeSeries(withLoad(FOLLOWS, { staticGenerators: [{ name: "Solar", bus: "Village", pMw: 1, profile: "sun" }] }), {
        profiles: [{ ...values(24), start: "2025-07-09 00:00" }, { values: { sun: Array(48).fill(1) as number[] }, stepMinutes: 60, start: "2025-01-01 00:00" }],
      }),
      'The values of "sun" go from 2025-01-01 00:00 to 2025-01-02 23:00, so they do not fit the others, which go from 2025-07-09 00:00 to 2025-07-09 23:00.',
    ],
    ["nothing that follows values", () => run({ pMw: 1 }, HALF_DAYS), 'No load or generator follows any values. It needs their name as its profile, or as its own name. There are values for "v".'],
    ["no values", () => run(FOLLOWS, { values: { v: [] }, stepMinutes: 60 }), "There are no values over time."],
    ["another number of values", () => run(FOLLOWS, { values: { v: [1, 2], w: [1] }, stepMinutes: 60 }), 'All values need the same steps, but "v" has 2 and "w" 1.'],
    ["no whole minutes", () => run(FOLLOWS, { ...values(24), stepMinutes: 0.5 }), "stepMinutes must be a whole number of minutes, got 0.5."],
    ["a start that is no time", () => run(FOLLOWS, { ...values(24), start: "1.1.2025" }), 'start must be a time such as "2025-01-01 00:00", got "1.1.2025".'],
    ["a mean of 0", () => run({ mwhPerYear: 1, profile: "v" }, values(24, 0)), 'Load "Homes": mwhPerYear cannot set its size, because the values of "v" do not add up to more than 0.'],
    ["no whole number of steps", () => run(FOLLOWS, values(24), { every: 1.5 }), "every must be a whole number above 0, got 1.5."],
    ["nothing at this time", () => run(FOLLOWS, values(24), { from: "24:00" }), "There are no values from 24:00 to the end. They go from 00:00 to 23:00."],
    ["a limit as a share", () => run(FOLLOWS, values(24), { limits: { loadingPercent: 0.8 } }), "limits: loadingPercent is 0.8. It is in percent, so a share of 0.8 is 80."],
    ["uneven phases as a share", () => run(FOLLOWS, values(24), { limits: { unbalancePercent: 0.02 } }), "limits: unbalancePercent is 0.02. It is in percent, so a share of 0.02 is 2."],
    ["a limit in percent", () => run(FOLLOWS, values(24), { limits: { vmUpperPu: 105 } }), "limits: vmUpperPu is 105. It is a share of the nominal voltage, so 105% is 1.05."],
    ["a limit in volts", () => run(FOLLOWS, values(24), { limits: { vmUpperPu: 420 } }), "limits: vmUpperPu is 420. It is a share of the nominal voltage, so 424 V where 400 V is usual is 1.06."],
    ["a mistyped limit", () => run(FOLLOWS, values(24), { limits: { vmUpper: 1.05 } as object }), 'limits: "vmUpper" is not a field here. Did you mean "vmUpperPu"?'],
    ["swapped limits", () => run(FOLLOWS, values(24), { limits: { vmLowerPu: 1.05, vmUpperPu: 0.95 } }), "limits: vmLowerPu (1.05) is above vmUpperPu (0.95)."],
  ])("%s", (_case, action, message) => {
    expect(action).toThrow(new NetworkError(message));
  });

  test("warnings about values that are probably something else", () => {
    expect(run(FOLLOWS, values(24, 3)).warnings).toEqual([
      'Load "Homes": the values of "v" go up to 3 and multiply its pMw, which makes 3 MW. If they are a power, their name has to say so, as in "v (kW)".',
    ]);
    // Whoever gives 1 kW as pMw means that the values are in kW. This many are more than the grid can carry, though.
    expect(run({ pMw: 0.001, profile: "v" }, values(24, 85)).warnings).toEqual([]);
    expect(run({ pMw: 0.001, profile: "v" }, values(24, 850_000)).warnings.join()).toContain(" go up to 850,000 and multiply its pMw, which makes 850 MW.");
    expect(run({ mwhPerYear: 1, profile: "v" }, values(48)).warnings).toEqual([
      'Load "Homes": mwhPerYear counts the average of "v" as the average of a year, but the values only cover 2 days.',
    ]);
    // A typical day can stand for the whole year.
    expect(run({ mwhPerYear: 1, profile: "v" }, values(24)).warnings).toEqual([]);
    expect(run(FOLLOWS, [{ values: { x: [1] }, stepMinutes: 60 }, values(24)]).warnings).toEqual([
      'Nothing in the grid has the name of these values as its own name or profile: "x".',
    ]);
    expect(run({ pMw: 1 }, { values: { Homes: [1] }, stepMinutes: 60, ownNamesInKw: true, notes: ["From a meter."] }).assumptions).toEqual([
      "From a meter.", 'The values of "Homes" come without a unit, so they count as kW.',
    ]);
  });
});

describe("results", () => {
  const network = withLoad({ pMw: 4, qMvar: 1, profile: "home" }, { staticGenerators: [{ name: "Solar", bus: "Village", pMw: 10, profile: "sun" }] });
  const profiles = {
    values: { home: hourly((hour) => 0.5 + 0.5 * Math.sin(hour) ** 2, 72), sun: hourly((hour) => Math.max(0, Math.sin(((hour % 24) - 6) / 4)), 72) },
    stepMinutes: 60, start: "2025-06-30 00:00",
  };
  const limits = { loadingPercent: 90, vmLowerPu: 0.99, vmUpperPu: 1.02 };

  test("hours, peaks and energy add up from the single moments", () => {
    const result = runTimeSeries(network, { profiles, limits });
    const moments = Array.from({ length: 72 }, (_, hour): ConvergedPowerFlow => {
      const moment = runPowerFlow(result.networkAt(hour));
      if (!moment.converged) throw new Error(moment.reason);
      return moment;
    });
    const hoursWith = (isWrong: (moment: ConvergedPowerFlow) => boolean): number => moments.filter(isWrong).length;
    const sum = (of: (moment: ConvergedPowerFlow) => number): unknown =>
      expect.closeTo(moments.reduce((total, moment) => total + of(moment), 0), 6);
    const extreme = (values: number[], value: number) => {
      const step = values.indexOf(value);
      const time = `${["2025-06-30", "2025-07-01", "2025-07-02"][Math.floor(step / 24)]} ${String(step % 24).padStart(2, "0")}:00`;
      return { value: expect.closeTo(value, 6) as number, step, time };
    };
    const [loadings, voltages] = [moments.map((moment) => moment.line("Cable").loadingPercent!), moments.map((moment) => moment.bus("Village").vmPu)];
    expect(result).toMatchObject({
      from: "2025-06-30 00:00", to: "2025-07-02 23:00", stepMinutes: 60, steps: 72, calculated: 72, every: 1, hours: 72,
      hoursWithoutSolution: 0, hoursWithoutValues: 0, firstFailure: undefined, limits, warnings: [], assumptions: [],
      highestLoading: { list: "lines", id: 0, ...extreme(loadings, Math.max(...loadings)) },
      lowestVoltage: { id: 1, ...extreme(voltages, Math.min(...voltages)) },
      highestVoltage: { id: 1, ...extreme(voltages, Math.max(...voltages)) },
      hoursOverloaded: hoursWith((moment) => moment.line("Cable").loadingPercent! > 90),
      hoursBelow: hoursWith((moment) => moment.bus("Village").vmPu < 0.99),
      hoursAbove: hoursWith((moment) => moment.bus("Village").vmPu > 1.02),
      energy: {
        loadsMwh: sum((moment) => moment.totals.loadMw), lossesMwh: sum((moment) => moment.totals.lossesMw),
        staticGeneratorsMwh: sum((moment) => moment.totals.generationMw - moment.externalGrid("Grid").pMw),
        fromExternalGridsMwh: sum((moment) => Math.max(0, moment.externalGrid("Grid").pMw)),
        toExternalGridsMwh: sum((moment) => Math.max(0, -moment.externalGrid("Grid").pMw)),
        generatorsMwh: 0, shuntsMwh: 0, unsuppliedMwh: 0,
      },
    });
    for (const hours of [result.hoursOverloaded, result.hoursBelow, result.hoursAbove]) expect(hours).toBeGreaterThan(5);
    expect(result.line("Cable")).toMatchObject({ hoursOverloaded: result.hoursOverloaded, lossesMwh: expect.closeTo(result.energy.lossesMwh, 9) });
    expect(result.bus("Village")).toMatchObject({ hoursBelow: result.hoursBelow, hoursAbove: result.hoursAbove });
    expect(result.bus("Station")).toMatchObject({ hoursBelow: 0, hoursAbove: 0, highest: { value: 1 } });

    expect(result.months.map(({ month, hours }) => [month, hours])).toEqual([["2025-06", 24], ["2025-07", 48]]);
    const [june, july] = result.months;
    expect(june.hoursOverloaded + july.hoursOverloaded).toBe(result.hoursOverloaded);
    expect(june.energy.lossesMwh + july.energy.lossesMwh).toBeCloseTo(result.energy.lossesMwh, 9);
    expect(Math.max(june.highestLoading!.value, july.highestLoading!.value)).toBe(result.highestLoading!.value);
    const { fromExternalGridsMwh, toExternalGridsMwh, staticGeneratorsMwh, loadsMwh, lossesMwh } = july.energy;
    expect(fromExternalGridsMwh + staticGeneratorsMwh).toBeCloseTo(toExternalGridsMwh + loadsMwh + lossesMwh, 6);
  });

  test("a part of the time", () => {
    const part = runTimeSeries(network, { profiles, from: "2025-07-01", to: "2025-07-01" });
    expect(part).toMatchObject({ from: "2025-07-01 00:00", to: "2025-07-01 23:00", steps: 24, hours: 24 });
    expect(part.months.map(({ month }) => month)).toEqual(["2025-07"]);
    // A moment outside of that part can still be looked at.
    expect(part.networkAt("2025-06-30 12:00").staticGenerators.get("Solar").pMw).toBeCloseTo(10 * Math.sin(1.5), 12);
  });

  test("steps of 15 minutes count as a quarter of an hour", () => {
    const { hours, energy } = runTimeSeries(withLoad({ pMw: 1, profile: "v" }), { profiles: { values: { v: Array(96).fill(1) as number[] }, stepMinutes: 15 } });
    expect([hours, energy.loadsMwh]).toEqual([24, expect.closeTo(24, 9)]);
  });

  test("nothing at a bus without supply, and what its loads would have drawn", () => {
    const { bus, energy, highestVoltage } = runTimeSeries(
      withLoad({ pMw: 1, profile: "v" }, { buses: [...VILLAGE.buses, { name: "Farm", vnKv: 20 }], loads: [
        { name: "Homes", bus: "Village", pMw: 1, profile: "v" }, { name: "Barn", bus: "Farm", pMw: 2, profile: "v" },
      ] }),
      { profiles: HALF_DAYS },
    );
    expect(bus("Farm")).toEqual({
      id: 2, name: "Farm", lowest: undefined, highest: undefined, hoursBelow: 0, hoursAbove: 0, highestUnbalance: undefined, hoursUnbalanced: 0,
    });
    expect([energy.loadsMwh, energy.unsuppliedMwh]).toEqual([expect.closeTo(12, 9), expect.closeTo(24, 9)]);
    expect(highestVoltage!.id).toBe(0);
  });

  test("an unknown limit gives no loading, and a placeholder does not count for the grid", () => {
    const line = VILLAGE.lines[0];
    const lines = [
      { ...line, maxIKa: undefined }, { ...line, name: "Second", maxIKa: 9900 / Math.sqrt(3) / 20 }, { ...line, name: "Third" },
    ];
    const result = runTimeSeries(withLoad({ pMw: 1, profile: "v" }, { lines }), { profiles: HALF_DAYS });
    expect([result.line("Cable").highest, result.line("Second").highest?.time, result.highestLoading?.id]).toEqual([undefined, "12:00", 2]);
  });
});

describe("taps that move by themselves", () => {
  const network = Network.fromJSON({
    buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }],
    externalGrids: [{ name: "Grid", bus: "High" }],
    transformers: [{
      name: "T1", hvBus: "High", lvBus: "Low", snMva: 25, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.4, tapSide: "hv", tapMin: -9,
      tapMax: 9, tapStepPercent: 1.5, controlSide: "lv", vmLowerPu: 0.99, vmUpperPu: 1.02,
    }],
    loads: [{ name: "Town", bus: "Low", pMw: 20, qMvar: 8, profile: "town" }],
  });
  const profiles = { values: { town: hourly((hour) => 0.5 + 0.5 * Math.sin(hour / 4), 48) }, stepMinutes: 60 };

  test.each([["the fast way", {}], ["an engine of your own", { engine: builtInEngine }]])("start where the moment before has left them, with %s", (_case, engine) => {
    const moments: Array<{ tapPos: number; vmPu: number }> = [];
    const result = runTimeSeries(network, { profiles, ...engine, onMoment: ({ result: moment }) => {
      if (moment.converged) moments.push({ tapPos: moment.transformers[0].tapPos, vmPu: moment.bus("Low").vmPu });
    } });
    let tapPos = 0;
    let fromStart = 0;
    moments.forEach((moment, step) => {
      const now = network.copy();
      now.loads.update("Town", { pMw: 20 * profiles.values.town[step], qMvar: 8 * profiles.values.town[step] });
      const first = runPowerFlow(now);
      now.transformers.update("T1", { tapPos });
      const alone = runPowerFlow(now);
      if (!alone.converged || !first.converged) throw new Error("should converge");
      ({ tapPos } = alone.transformers[0]);
      if (first.transformers[0].tapPos !== tapPos) fromStart++;
      expect(moment).toEqual({ tapPos, vmPu: expect.closeTo(alone.bus("Low").vmPu, 7) });
      expect(result.networkAt(step).transformers.get("T1").tapPos).toBe(tapPos);
    });
    expect(moments.length).toBe(48);
    expect(new Set(moments.map((moment) => moment.tapPos)).size).toBeGreaterThan(2);
    // Where they come from matters.
    expect(fromStart).toBeGreaterThan(5);
    expect(result.bus("Low")).toMatchObject({ lowest: { value: expect.closeTo(Math.min(...moments.map(({ vmPu }) => vmPu)), 9) } });
  });

  test("stay where they are with moveTaps: false", () => {
    const { networkAt, bus } = runTimeSeries(network, { profiles, moveTaps: false });
    expect(networkAt(47).transformers.get("T1").tapPos).toBe(0);
    expect(bus("Low").lowest!.value).toBeLessThan(0.98);
  });
});

describe("moments without a solution", () => {
  /** The line can carry roughly 50 MW. */
  const network = withLoad({ pMw: 100, profile: "v" });
  const limits = { loadingPercent: 1e6, vmLowerPu: 0, vmUpperPu: 2 };

  test.each([["the fast way", {}], ["an engine of your own", { engine: builtInEngine }]])("are counted, and do not disturb the others, with %s", (_case, engine) => {
    const v = hourly((hour) => (hour === 7 || (hour > 16 && hour < 20) ? 1 : 0.02 * (1 + (hour % 5))));
    const moments: PowerFlowResult[] = [];
    const result = runTimeSeries(network, {
      profiles: { values: { v }, stepMinutes: 60 }, limits, ...engine, checks: false, onMoment: ({ result: moment }) => moments.push(moment),
    });
    expect(result).toMatchObject({ hours: 20, hoursWithoutSolution: 4, calculated: 24, firstFailure: { step: 7, time: "07:00" } });
    expect(result.firstFailure!.reason).toMatch(/^The grid can carry only about \d+% of this load/);
    const alone = moments.map((_, step) => runPowerFlow(result.networkAt(step), { checks: false }));
    moments.forEach((moment, step) => {
      const same = alone[step];
      expect(moment.converged).toBe(v[step] < 1);
      if (!moment.converged || !same.converged) expect(moment).toMatchObject({ reason: (same as { reason: string }).reason });
      else expect(moment.bus("Village").vmPu).toBeCloseTo(same.bus("Village").vmPu, 8);
    });
    // These hours count nowhere else.
    expect(result.energy.loadsMwh).toBeCloseTo(100 * v.filter((value) => value < 1).reduce((sum, value) => sum + value), 6);
  });

  test("if there are no others, it does not go on for long", () => {
    const result = runTimeSeries(network, { profiles: { values: { v: hourly(() => 1, 8760) }, stepMinutes: 60 }, checks: false });
    expect(result).toMatchObject({ steps: 8760, calculated: 21, hours: 0, hoursWithoutSolution: 8760, firstFailure: { step: 0 } });
    expect([result.highestLoading, result.lowestVoltage, result.months]).toEqual([undefined, undefined, []]);
  });

  test("if there are others later on, every step counts", () => {
    const result = runTimeSeries(network, { profiles: { values: { v: hourly((hour) => (hour < 30 ? 1 : 0.02), 8760) }, stepMinutes: 60 }, checks: false });
    expect(result).toMatchObject({ calculated: 8760, hours: 8730, hoursWithoutSolution: 30 });
  });
});

describe("fewer steps", () => {
  const network = withLoad({ pMw: 1, profile: "v" });

  test("each one also stands for those after it", () => {
    const v = [1, 2, 3, 4, NaN, NaN, 7, 8, NaN, NaN, NaN, NaN, 13];
    const steps: number[] = [];
    const result = runTimeSeries(network, { profiles: { values: { v }, stepMinutes: 60 }, every: 4, checks: false, onMoment: ({ step }) => steps.push(step) });
    // The first step with values counts, but only for steps that have some too.
    expect(steps).toEqual([0, 6, 12]);
    expect(result).toMatchObject({ steps: 13, calculated: 3, every: 4, hours: 7, hoursWithoutValues: 6 });
    expect(result.energy.loadsMwh).toBeCloseTo(4 * 1 + 2 * 7 + 13, 9);
  });

  afterEach(() => void vi.restoreAllMocks());
  test("with longestMs, they are spread evenly over the rest", () => {
    // Every look at the clock takes 5 ms, and there is one for each moment.
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 5));
    const profiles = { values: { v: hourly((hour) => hour % 24, 8760) }, stepMinutes: 60 };
    const steps: number[] = [];
    const result = runTimeSeries(network, { profiles, longestMs: 5000, checks: false, onMoment: ({ step }) => steps.push(step) });
    expect(now).toBeLessThan(5100);
    expect(result.calculated).toBe(steps.length);
    expect(result.every).toBe(steps.at(-1)! - steps.at(-2)!);
    expect(result.every).toBeGreaterThan(8);
    // So every hour of the day and every day of the week comes up equally often.
    for (const factor of [2, 3, 7]) expect(result.every % factor).not.toBe(0);
    expect(result.hours).toBe(8760);
    expect(result.energy.loadsMwh / (8760 * 11.5)).toBeCloseTo(1, 1);
    expect(runTimeSeries(network, { profiles, longestMs: 60_000, checks: false })).toMatchObject({ calculated: 8760, every: 1 });
  });
});

describe("onMoment", () => {
  const network = withLoad({ pMw: 4, profile: "v" });

  test("gets everything about each moment", () => {
    const seen: string[] = [];
    runTimeSeries(network, { profiles: HALF_DAYS, onMoment: ({ step, time, result }) => {
      if (!result.converged) throw new Error(result.reason);
      seen.push(`${step} ${time} ${result.totals.loadMw.toFixed(3)} ${result.line("Cable").loadingPercent!.toFixed(1)} ${result.warnings.length}`);
    } });
    expect(seen).toEqual(["0 00:00 1.000 15.2 0", "1 12:00 3.000 44.2 0"]);
  });

  test("a result has to be read before the next moment begins", () => {
    const moments: Array<{ readonly result: PowerFlowResult }> = [];
    runTimeSeries(network, { profiles: HALF_DAYS, onMoment: (moment) => {
      if (moment.step === 0) void moment.result;
      moments.push(moment);
    } });
    expect(moments[0].result.converged).toBe(true);
    expect(() => moments[1].result).toThrow("The result of a moment has to be read inside of onMoment.");
  });
});

describe("warnings", () => {
  const profiles = { values: { v: hourly((hour) => (hour === 18 ? 1 : 0.1)) }, stepMinutes: 60, start: "2025-01-06 00:00" };
  const TOO_MUCH = 'Load "Homes": pMw is 30, 4.33 times what the lines and transformers at Village can carry. pMw is in MW, so 30 kW is 0.03.';
  const OVERLOADED = 'Line "Cable": 534% loaded. Check its rating and the power that flows through it.';

  test("about a moment come with its time", () => {
    const network = withLoad({ pMw: 30, profile: "v" });
    expect(runPowerFlow(network).warnings).toEqual([TOO_MUCH, OVERLOADED]);
    expect(runTimeSeries(network, { profiles }).warnings).toEqual([TOO_MUCH, OVERLOADED].map((text) => `At 2025-01-06 18:00: ${text}`));
    expect(runTimeSeries(network, { profiles, checks: false }).warnings).toEqual([]);
    // pMw is large, but the values keep the power small all the time.
    const small = { ...profiles, values: { v: hourly((hour) => 0.01 * (hour % 5)) } };
    expect(runTimeSeries(network, { profiles: small }).warnings).toEqual([]);
  });

  test("about the grid itself come once, without a time", () => {
    const network = withLoad({ pMw: 3, profile: "v" }, { lines: [{ ...VILLAGE.lines[0], maxIKa: 200 }] });
    const warnings = ['Line "Cable": maxIKa is 200. It is in kA, so 200 A is 0.2.'];
    expect([runPowerFlow(network).warnings, runTimeSeries(network, { profiles }).warnings]).toEqual([warnings, warnings]);
  });

  test("explain an energy in the wrong unit, also if there is no solution", () => {
    const start = 'Load "Homes": mwhPerYear is 60000, which takes up to 49.8 MW, 7.19 times what the lines and transformers at Village can carry.';
    const warning = `${start} It is in MWh, so 60000 kWh is 60.`;
    const { warnings, firstFailure } = runTimeSeries(withLoad({ mwhPerYear: 60_000, profile: "v" }), { profiles });
    expect(warnings).toEqual([warning]);
    expect(firstFailure).toMatchObject({ time: "2025-01-06 18:00", reason: expect.stringMatching(/^The grid can carry only about 94% of this load/) });
    expect(firstFailure!.reason.endsWith(` Probable cause: ${warning}`)).toBe(true);
  });

  // A model gave homes 0.0035 for 3500 kWh. They used nearly nothing, so their batteries stayed full all year.
  test("explain an energy that was converted twice", () => {
    const warningsWith = (mwhPerYear: number): readonly string[] =>
      runTimeSeries(withLoad({ mwhPerYear, profile: "v" }), { profiles }).warnings;
    const warning = 'Load "Homes": mwhPerYear is 0.0035, which is only 3.5 kWh in a whole year. It is in MWh, so 3500 kWh is 3.5.';
    expect(warningsWith(0.0035)).toEqual([warning]);
    for (const usual of [0, 0.02, 3.5]) expect(warningsWith(usual), `${usual}`).not.toContainEqual(expect.stringContaining("only"));
  });
});

describe("a single moment of equipment that only has the energy of a year", () => {
  test("counts with its average, and says so", () => {
    const result = runPowerFlow(withLoad({ mwhPerYear: 8760, profile: "home" }));
    if (!result.converged) throw new Error(result.reason);
    expect(result.totals.loadMw).toBeCloseTo(1, 9);
    expect(result.warnings).toEqual([
      'Load "Homes": it has no pMw, so its power is the average of a year, from mwhPerYear. The highest power is usually several times that.',
    ]);
    for (const load of [{ pMw: 2, mwhPerYear: 8760 }, { mwhPerYear: 0 }]) expect(runPowerFlow(withLoad(load)).warnings).toEqual([]);
  });

  test("a short circuit needs its rated power", () => {
    const solar = { name: "Solar", bus: "Village", mwhPerYear: 10 };
    const network = (more: object) => Network.fromJSON({
      ...VILLAGE, externalGrids: [{ bus: "Station", sScMaxMva: 500 }], staticGenerators: [{ ...solar, ...more }],
    });
    expect(() => runShortCircuit(network({}))).toThrow('Static generator "Solar": snMva is missing, its rated power in MVA. Its nameplate has it.');
    expect(runShortCircuit(network({ snMva: 0.01 })).bus("Village").ikssKa).toBeGreaterThan(1);
  });

  test("pMw or mwhPerYear has to be there", () => {
    expect(() => withLoad({})).toThrow(new NetworkError('Load "Homes": pMw is missing.'));
    expect(() => withLoad({ profile: "home" })).toThrow(new NetworkError(
      'Load "Homes": pMw is missing. A profile needs it or mwhPerYear for its size. If its values are in kW or kWh, pMw can be 1.',
    ));
    expect(() => withLoad({ mwhPerYear: -1 })).toThrow('Load "Homes": mwhPerYear must be 0 or more, got -1.');
    expect(() => withLoad({ pMw: 1, profile: "" })).toThrow('Load "Homes": profile must be some text, got "".');
    // The average is not written down, so it follows if the energy changes.
    const network = withLoad({ mwhPerYear: 8760, profile: "home" });
    expect(network.toJSON().loads).toEqual([{ name: "Homes", bus: "Village", mwhPerYear: 8760, profile: "home" }]);
    network.loads.update("Homes", { mwhPerYear: 17_520 });
    expect(network.loads.get("Homes").pMw).toBe(2);
  });
});
