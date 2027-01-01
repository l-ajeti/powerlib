import { describe, expect, test } from "vitest";
import {
  changeGrid, type GridChanges, type GridInput, Network, type Profiles, runTimeSeries, summarizeTimeSeries,
  summarizeVariantsOverTime, type TimeSeriesOptions, type TimeSeriesResult, type VariantOverTime,
} from "../../src/index.ts";

const CABLE = { rOhmPerKm: 0.2, xOhmPerKm: 0.1, cNfPerKm: 250, maxIKa: 0.2 };
/** A cable from a station to a village with a solar plant, and one from there to a farm. */
const VILLAGE: GridInput = {
  buses: ["Station", "Village", "Farm"].map((name) => ({ name, vnKv: 20 })),
  externalGrids: [{ name: "Grid", bus: "Station" }],
  lines: [
    { name: "Cable", fromBus: "Station", toBus: "Village", lengthKm: 10, ...CABLE },
    { name: "Farm cable", fromBus: "Village", toBus: "Farm", lengthKm: 2, ...CABLE },
  ],
  loads: [{ name: "Homes", bus: "Village", pMw: 4, qMvar: 1, profile: "home" }],
  staticGenerators: [{ name: "Solar", bus: "Village", pMw: 12, profile: "solar" }],
};
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Homes draw most at 19:00, and the sun is highest at 12:00. */
const DAY: Profiles = {
  values: { home: HOURS.map((hour) => (hour === 19 ? 1 : 0.4)), solar: HOURS.map((hour) => Math.max(0, 1 - Math.abs(hour - 12) / 6)) },
  stepMinutes: 60,
};
/** The same day all year, but the sun is stronger in summer. */
const YEAR: Profiles = {
  values: {
    home: Array.from({ length: 8760 }, (_, i) => DAY.values.home[i % 24]),
    solar: Array.from({ length: 8760 }, (_, i) => DAY.values.solar[i % 24] * (0.6 - 0.4 * Math.cos((2 * Math.PI * (i + 0.5)) / 8760))),
  },
  stepMinutes: 60, start: "2025-01-01 00:00",
};

/** A long street with a charger and the panels of a roof, each on a phase of its own, and a home that is spread evenly. */
const STREET: GridInput = {
  buses: [{ name: "Station", vnKv: 20 }, { name: "Busbar", vnKv: 0.4 }, { name: "House", vnKv: 0.4 }],
  externalGrids: [{ name: "Grid", bus: "Station" }],
  transformers: [{ name: "Transformer", hvBus: "Station", lvBus: "Busbar", stdType: "0.25 MVA 20/0.4 kV" }],
  lines: [{ name: "Street", fromBus: "Busbar", toBus: "House", lengthKm: 0.8, stdType: "NAYY 4x150 SE" }],
  loads: [
    { name: "Home", bus: "House", pMw: 0.003, profile: "home" },
    { name: "Charger", bus: "House", pMw: 0.006, phase: "L2", profile: "home" },
  ],
  staticGenerators: [{ name: "Panels", bus: "House", pMw: 0.0115, phase: "L1", profile: "solar" }],
};

const run = (grid: GridInput, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult =>
  runTimeSeries(Network.fromJSON(grid), { profiles: DAY, ...options });
/** The line that starts with a word. */
const line = (text: string, start: string): string | undefined => text.split("\n").find((one) => one.startsWith(start));
/** The rows of the table whose title starts with a word, by their first cell. */
function table(text: string, start: string, separator = ", "): Map<string, string[]> {
  const rows = text.split("\n\n").find((part) => part.startsWith(start))!.split("\n");
  return new Map(rows.map((row) => row.split(separator)).map(([name, ...cells]) => [name, cells]));
}

describe("the short answer about a time", () => {
  test("has the hours, the worst moments and the energy", () => {
    const result = run(VILLAGE);
    const text = summarizeTimeSeries(result);
    expect(text.split("\n").slice(0, 3)).toEqual(["Solved, no warnings.", "", "24 hours from 00:00 to 23:00, in steps of 60 minutes."]);
    const { highestLoading, highestVoltage, energy, highestPower, hoursOverloaded } = result;
    // The cable can carry 6.9 MVA. From 11:00 to 14:00, the plant has at least 8.4 MW more than the homes need.
    expect(hoursOverloaded).toBe(3);
    expect(line(text, "Loading")).toBe(
      `Loading: above 100% in 3 hours: Line "Cable" (3 hours, highest ${highestLoading!.value.toFixed(1)}% at 12:00).`,
    );
    const kv = Number((20 * highestVoltage!.value).toPrecision(4));
    expect(line(text, "Voltage")).toMatch(/^Voltage: from 0\.\d{4} pu \(\d+\.\d+ kV\) at (Village|Farm) at 19:00 to /);
    expect(line(text, "Voltage")).toContain(`to ${highestVoltage!.value.toFixed(4)} pu (${kv} kV) at Farm at 12:00. Always within 0.9 to 1.1 pu.`);
    const { loadsMwh, staticGeneratorsMwh, fromExternalGridsMwh, toExternalGridsMwh, lossesMwh } = energy;
    expect(loadsMwh).toBeCloseTo(4 * (1 + 23 * 0.4), 9);
    const share = (100 * lossesMwh) / (staticGeneratorsMwh + fromExternalGridsMwh);
    expect(line(text, "Energy")).toBe([
      "Energy: loads 40.8 MWh (at most 4 MW, at 19:00)", "static generators 72 MWh (at most 12 MW, at 12:00)",
      `from external grids ${Number(fromExternalGridsMwh.toPrecision(4))} MWh (at most ${Number(highestPower.fromExternalGridsMw!.value.toPrecision(4))} MW, at 19:00)`,
      `into external grids ${Number(toExternalGridsMwh.toPrecision(4))} MWh (at most ${Number(highestPower.toExternalGridsMw!.value.toPrecision(4))} MW, at 12:00)`,
      `losses ${Number(lossesMwh.toPrecision(4))} MWh (${Number(share.toPrecision(3))}% of what is fed in).`,
    ].join(", "));
    expect(text).not.toContain("by month");
    expect(text).not.toContain("Assumed");
  });

  test("comes with the tables of a small grid", () => {
    const result = run(VILLAGE);
    const text = summarizeTimeSeries(result);
    const cable = result.line("Cable");
    expect(table(text, "line, hours above 100%")).toEqual(new Map([
      ["line", ["hours above 100%", "highest loading %", "when", "losses MWh"]],
      ["Cable", ["3", cable.highest!.value.toFixed(1), "12:00", String(Number(cable.lossesMwh.toPrecision(4)))]],
      ["Farm cable", ["0", expect.stringMatching(/^\d\.\d$/), "12:00", expect.stringMatching(/^[\d.e-]+$/)]],
    ]));
    // Its voltage never changes, so it has no worst moment.
    expect(table(text, "bus, lowest voltage pu").get("Station")).toEqual(["1.0000", "always", "1.0000", "always", "0", "0"]);
    // Months do not belong to a day, and a table about them only comes on request.
    expect(text).not.toContain("month, ");
  });

  test("says in which months a limit does not hold, and has a table of all months on request", () => {
    const result = run(VILLAGE, { profiles: YEAR, limits: { vmUpperPu: 1.03 } });
    const text = summarizeTimeSeries(result);
    const inMonths = (field: "hoursOverloaded" | "hoursAbove"): string =>
      result.months.filter((month) => month[field] > 0).map((month) => `${month.month} ${month[field]}`).join(", ");
    expect(result.hoursOverloaded).toBeGreaterThan(100);
    expect(line(text, "Hours above 100%")).toBe(`Hours above 100% by month: ${inMonths("hoursOverloaded")}.`);
    expect(line(text, "Hours above 1.03 pu")).toBe(`Hours above 1.03 pu by month: ${inMonths("hoursAbove")}.`);
    expect(line(text, "Voltage")).toContain(
      `Above 1.03 pu in ${result.hoursAbove} hours: Farm (${result.bus("Farm").hoursAbove} hours) and Village (${result.bus("Village").hoursAbove} hours).`,
    );
    expect(line(text, "Loading")).toMatch(/highest \d+\.\d% on 2025-0[67]-\d\d 12:00\)\.$/);

    const months = table(summarizeTimeSeries(result, { show: ["months"] }), "month, ");
    expect([...months.keys()]).toEqual(["month", ...result.months.map(({ month }) => month)]);
    const { hoursOverloaded, highestLoading, lowestVoltage, highestVoltage, hoursAbove, energy } = result.months[6];
    expect(months.get("2025-07")!.slice(0, 6)).toEqual([
      String(hoursOverloaded), highestLoading!.value.toFixed(1), lowestVoltage!.value.toFixed(4), highestVoltage!.value.toFixed(4), "0", String(hoursAbove),
    ]);
    expect(Number(months.get("2025-07")!.at(-1))).toBeCloseTo(energy.lossesMwh, 2);
    expect(summarizeTimeSeries(result, { show: ["months"] })).not.toContain("by month");
    // A single month comes by its name.
    expect(table(summarizeTimeSeries(result, { show: ["2025-07"] }), "month, ").get("2025-07")).toEqual(months.get("2025-07"));
  });

  test("names what comes closest if nothing is above a limit", () => {
    const text = summarizeTimeSeries(run({ ...VILLAGE, staticGenerators: [] }));
    expect(line(text, "Loading")).toMatch(/^Loading: never above 100%, highest Line "Cable" \d+\.\d% at 19:00 and Line "Farm cable" \d\.\d% at \d\d:00\.$/);
    // The external grid holds its voltage, so there is no moment to name.
    expect(line(text, "Voltage")).toMatch(/ to 1\.0000 pu \(20 kV\) at Station all the time\./);
  });

  test("says what it does not know, and what has no supply", () => {
    const { maxIKa: _, ...unlimited } = CABLE;
    const lines = [
      { name: "Cable", fromBus: "Station", toBus: "Village", lengthKm: 10, ...unlimited },
      { name: "Farm cable", fromBus: "Village", toBus: "Farm", lengthKm: 2, ...unlimited, inService: false },
    ];
    const loads = [...VILLAGE.loads!, { name: "Farm load", bus: "Farm", pMw: 1, profile: "home" }];
    const text = summarizeTimeSeries(run({ ...VILLAGE, lines, loads }));
    expect(line(text, "Loading")).toBe("Loading: unknown, because nothing has a limit (maxIKa of lines, snMva of transformers).");
    expect(table(text, "line, ").get("Cable")).toEqual(["unknown", "unknown", "-", expect.stringMatching(/^[\d.]+$/)]);
    expect(table(text, "line, ").get("Farm cable")).toEqual(["out of service"]);
    expect(table(text, "bus, ").get("Farm")).toEqual(["no voltage"]);
    expect(line(text, "Energy")).toContain("loads without supply 10.2 MWh (at most 1 MW, at 19:00)");
    expect(text).toMatch(/^Solved, but check this before you trust the numbers:\n- .*Farm/);
  });

  test("repeats what was assumed about the values", () => {
    const loads = [...VILLAGE.loads!, { name: "Farm load", bus: "Farm", pMw: 1 }];
    const text = summarizeTimeSeries(run({ ...VILLAGE, loads }, { profiles: { ...DAY, notes: ["The values are made up."] } }));
    expect(text).toContain([
      "", "Assumed about the values over time:", "- The values are made up.",
      '- There are no values for Load "Farm load", so the power stays the same all the time.', "",
    ].join("\n"));
  });

  test("puts moments without a solution first", () => {
    const tooMuch = { ...DAY, values: { ...DAY.values, home: HOURS.map((hour) => (hour >= 18 && hour < 21 ? 40 : 0.4)) } };
    const result = run(VILLAGE, { profiles: tooMuch });
    expect(result.hoursWithoutSolution).toBe(3);
    const lines = summarizeTimeSeries(result).split("\n");
    expect(lines[0]).toBe("Solved only in part, but check this before you trust the numbers:");
    expect(lines[1]).toBe(`- No solution in 3 of 24 hours, first at 18:00. ${result.firstFailure!.reason} These hours count nowhere below.`);
    expect(lines[1]).toContain("The grid can carry only about");

    const never = run(VILLAGE, { profiles: { ...DAY, values: { ...DAY.values, home: HOURS.map(() => 40) } } });
    const text = summarizeTimeSeries(never);
    expect(text).toMatch(/^No solution at any time from 00:00 to 23:00\. The grid can carry only about \d+% of this load/);
    expect(text).not.toMatch(/Infinity|NaN|undefined|Voltage:|Energy:/);
    // The same mistake shows at other moments with other numbers, and is only named once.
    const inKw = summarizeTimeSeries(run({ ...VILLAGE, loads: [{ name: "Homes", bus: "Village", pMw: 4000, profile: "home" }] }));
    expect(inKw).toMatch(/Probable cause: Load "Homes": pMw is 1600, [\d.]+ times what .* pMw is in MW, so 1600 kW is 1\.6\.$/);
  });

  test("says what is left out", () => {
    const without = (values: ArrayLike<number>, ...hours: number[]): number[] =>
      Array.from(values, (value, hour) => (hours.includes(hour) ? NaN : value));
    const { home, solar } = DAY.values;
    const gaps = { ...DAY, values: { home: without(home, 2, 3, 4, 5), solar } };
    expect(line(summarizeTimeSeries(run(VILLAGE, { profiles: gaps })), "24 hours")).toBe(
      '24 hours from 00:00 to 23:00, in steps of 60 minutes. This leaves out 4 hours, because values are missing in "home": 02:00 to 05:00.',
    );
    const more = { home: without(home, 2, 3, 23), solar: without(solar, 6, 7, 8) };
    expect(line(summarizeTimeSeries(run(VILLAGE, { profiles: { ...DAY, values: more } })), "24 hours")).toContain(
      'This leaves out 6 hours, because values are missing in "home" and "solar": 02:00 to 03:00, 06:00 to 08:00 and 23:00.',
    );
    const limits = { loadingPercent: 135 };
    const oneHour = summarizeTimeSeries(run(VILLAGE, { profiles: { ...DAY, values: { home, solar: without(solar, 0) } }, limits }));
    expect(oneHour).toContain('This leaves out 1 hour, because values are missing in "solar": 00:00.');
    expect(line(oneHour, "Loading")).toMatch(/^Loading: above 135% in 1 hour: Line "Cable" \(1 hour, highest /);
    // From 22:00 on one day to 02:00 on the next, and then every fourth night.
    const nights = without(YEAR.values.home, ...Array.from({ length: 90 }, (_, i) => [22, 23, 24, 25, 26].map((hour) => 96 * i + hour)).flat());
    const long = run(VILLAGE, { profiles: { ...YEAR, values: { ...YEAR.values, home: nights } }, every: 5 });
    expect(line(summarizeTimeSeries(long), "8760 hours")).toContain(
      ' This leaves out 450 hours, because values are missing in "home": 2025-01-01 22:00 to 2025-01-02 02:00, 2025-01-05 22:00 to 2025-01-06 02:00, ',
    );
    expect(line(summarizeTimeSeries(long), "8760 hours")).toMatch(/, 2025-01-17 22:00 to 2025-01-18 02:00 and 85 more\.$/);
    // The day only comes twice if it is another one.
    const morning = { ...YEAR, values: { ...YEAR.values, home: without(YEAR.values.home, 24 + 2, 24 + 3, 24 + 4, 48, 49) } };
    expect(line(summarizeTimeSeries(run(VILLAGE, { profiles: morning, from: "2025-01-01", to: "2025-01-04" })), "96 hours")).toContain(
      'because values are missing in "home": 2025-01-02 02:00 to 04:00 and 2025-01-03 00:00 to 01:00.',
    );
    expect(line(summarizeTimeSeries(run(VILLAGE, { every: 5 })), "24 hours")).toBe(
      "24 hours from 00:00 to 23:00, in steps of 60 minutes. To save time, only one step in 5 is calculated, evenly spread. " +
        "So the hours are estimates, and a peak can be missed.",
    );
    expect(summarizeTimeSeries(run(VILLAGE, { profiles: gaps, from: "02:00", to: "05:00" }))).toBe(
      'Nothing was calculated, because from 02:00 to 05:00 there are always some values missing, in "home".',
    );
  });

  test("finds single items by name, and explains wrong names", () => {
    const text = summarizeTimeSeries(run(VILLAGE), { show: ["Vilage"] });
    expect(text).toMatch(/\n\nThere is no month, bus, line or transformer named "Vilage"\. Closest names: "Village", /);
    const many: GridInput = {
      ...VILLAGE,
      buses: [...VILLAGE.buses, ...HOURS.map((i) => ({ name: `House ${i}`, vnKv: 20 }))],
      lines: [...VILLAGE.lines!, ...HOURS.map((i) => ({ name: `Drop ${i}`, fromBus: "Farm", toBus: `House ${i}`, lengthKm: 0.1, ...CABLE }))],
    };
    const some = summarizeTimeSeries(run(many), { show: ["House 7", "Cable"] });
    expect([...table(some, "bus, ").keys()]).toEqual(["bus", "House 7"]);
    expect([...table(some, "line, ").keys()]).toEqual(["line", "Cable"]);
  });
});

describe("equipment on a single phase", () => {
  /** In words, such as "0.9571 pu (220 V)". */
  const inVolts = (vmPu: number): string => `${vmPu.toFixed(4)} pu (${(230 * vmPu).toFixed(0)} V)`;

  test("gets the phase with each worst moment, and how uneven the phases are", () => {
    const result = run(STREET);
    const text = summarizeTimeSeries(result);
    const { lowestVoltage, highestVoltage, highestLoading, highestUnbalance } = result;
    expect([lowestVoltage!.phase, highestVoltage!.phase, highestUnbalance!.phase]).toEqual(["L2", "L1", undefined]);
    // What the panels feed in on L1 also moves the neutral, and that lowers the voltage of L2.
    expect(line(text, "Voltage")).toBe(
      `Voltage: from ${inVolts(lowestVoltage!.value)} at House (L2) at 12:00 to ${inVolts(highestVoltage!.value)} at House (L1) ` +
        "at 12:00. Always within 0.9 to 1.1 pu.",
    );
    // What the panels feed in comes back through the neutral, together with what the charger draws from another phase.
    expect(highestLoading).toMatchObject({ list: "lines", phase: "neutral" });
    expect(line(text, "Loading")).toBe(
      `Loading: never above 100%, highest Line "Street" ${highestLoading!.value.toFixed(1)}% (neutral) at 12:00 and ` +
        `Transformer "Transformer" ${result.transformer("Transformer").highest!.value.toFixed(1)}% (L1) at 12:00.`,
    );
    expect(line(text, "Phases")).toBe(`Phases: at most ${highestUnbalance!.value.toFixed(2)}% uneven, at House at 12:00 (EN 50160 allows 2%).`);
    expect(text).toContain("\n\nAssumed about the grid and the values over time:\n- ");
  });

  test("adds them to the tables", () => {
    const result = run(STREET);
    const text = summarizeTimeSeries(result);
    const { lowest, highest, highestUnbalance } = result.bus("House");
    const buses = table(text, "bus, ");
    expect(buses.get("bus")).toEqual([
      "lowest voltage pu", "when", "highest voltage pu", "when", "hours below 0.9 pu", "hours above 1.1 pu",
      "phases uneven by at most %", "when", "hours above 2%",
    ]);
    expect(buses.get("House")).toEqual([
      `${lowest!.value.toFixed(4)} L2`, "12:00", `${highest!.value.toFixed(4)} L1`, "12:00", "0", "0", highestUnbalance!.value.toFixed(2), "12:00", "0",
    ]);
    // The wider grid holds all three phases.
    expect(buses.get("Station")!.slice(0, 7)).toEqual(["1.0000", "always", "1.0000", "always", "0", "0", "0.00"]);
    expect(table(text, "line, ").get("Street")!.slice(0, 3)).toEqual(["0", `${result.line("Street").highest!.value.toFixed(1)} neutral`, "12:00"]);
  });

  test("counts the hours with phases that are too uneven", () => {
    const year = run(STREET, { profiles: YEAR, limits: { unbalancePercent: 0.5 } });
    const text = summarizeTimeSeries(year);
    const { highestUnbalance, hoursUnbalanced, months } = year;
    expect(hoursUnbalanced).toBeGreaterThan(100);
    expect(year.bus("Busbar").hoursUnbalanced).toBe(0);
    expect(line(text, "Phases")).toBe(
      `Phases: more than 0.5% uneven in ${hoursUnbalanced} hours: House (${hoursUnbalanced} hours). ` +
        `At most ${highestUnbalance!.value.toFixed(2)}%, at House on ${highestUnbalance!.time}. EN 50160 allows 2%.`,
    );
    const some = months.filter((month) => month.hoursUnbalanced > 0).map((month) => `${month.month} ${month.hoursUnbalanced}`);
    expect(some.length).toBeGreaterThan(2);
    expect(line(text, "Hours more than")).toBe(`Hours more than 0.5% uneven by month: ${some.join(", ")}.`);
    const july = table(summarizeTimeSeries(year, { show: ["months"] }), "month, ").get("2025-07")!;
    const { highestLoading, lowestVoltage, highestVoltage, highestUnbalance: most, hoursUnbalanced: hours } = months[6];
    expect(july.slice(0, 8)).toEqual([
      "0", `${highestLoading!.value.toFixed(1)} neutral`, `${lowestVoltage!.value.toFixed(4)} L2`, `${highestVoltage!.value.toFixed(4)} L1`, "0", "0",
      most!.value.toFixed(2), String(hours),
    ]);
  });

  test("stands next to a variant that is spread evenly", () => {
    const evenly = changeGrid(STREET, {
      loads: [{ name: "Charger", phase: null }], staticGenerators: [{ name: "Panels", phase: null }],
    });
    const variants = [{ name: "1", notes: [], result: run(STREET) }, { name: "2", notes: evenly.notes, result: run(evenly.grid) }];
    const text = summarizeVariantsOverTime(variants);
    const rows = table(text, "variant | ", " | ");
    const { highestUnbalance, lowestVoltage, highestLoading } = variants[0].result;
    expect(rows.get("variant")!.slice(7, 9)).toEqual(["phases uneven by at most %", "hours above 2%"]);
    expect(rows.get("1")!.slice(7, 9)).toEqual([`${highestUnbalance!.value.toFixed(2)} House at 12:00`, "0"]);
    expect(rows.get("1")!.slice(2, 4)).toEqual([
      `${highestLoading!.value.toFixed(1)} Line "Street" (neutral) at 12:00`, `${lowestVoltage!.value.toFixed(4)} (${(230 * lowestVoltage!.value).toFixed(0)} V) House (L2) at 12:00`,
    ]);
    expect(rows.get("2")!.slice(7, 9)).toEqual(["0", "0"]);
    expect(rows.get("2")!.join()).not.toMatch(/\(L\d\)|neutral/);
    // Only the first one needs to know where its neutral starts. The name of the cable says how thick it is.
    expect(text).toMatch(/\n\nAssumed about the grid and the values over time:\n- Variant 1: A third .*\n- Variant 1: .*vectorGroup.*\n- All variants: 1 pu/);
  });
});

describe("the comparison of variants over time", () => {
  const variant = (name: string, changes: GridChanges, options?: Partial<TimeSeriesOptions>): VariantOverTime => {
    const { grid, notes } = changeGrid(VILLAGE, changes);
    return { name, notes, result: run(grid, options) };
  };
  const solarOf = (pMw: number, options?: Partial<TimeSeriesOptions>) =>
    variant(`${pMw} MW`, { staticGenerators: [{ name: "Solar", pMw }] }, options);

  test("has a row for each, and says what is different", () => {
    const variants = [variant("0", {}), solarOf(4), solarOf(20)];
    const text = summarizeVariantsOverTime(variants);
    expect(text.split("\n\n")[0]).toBe("All variants: 24 hours from 00:00 to 23:00, in steps of 60 minutes.");
    const rows = table(text, "variant | ", " | ");
    for (const { name, result } of variants) {
      const { highestLoading, lowestVoltage, highestVoltage, hoursOverloaded, energy } = result;
      const [what, over, loading, lowest, highest, below, above, from, into, losses] = rows.get(name)!;
      expect(what).toBe(name === "0" ? "nothing" : `Static generator "Solar": pMw 12 -> ${name.split(" ")[0]}`);
      expect([over, below, above]).toEqual([String(hoursOverloaded), "0", "0"]);
      expect(loading).toBe(`${highestLoading!.value.toFixed(1)} Line "Cable" at ${highestLoading!.time}`);
      expect(lowest).toBe(`${lowestVoltage!.value.toFixed(4)} ${result.network.buses.get(lowestVoltage!.id).name} at 19:00`);
      expect(highest).toBe(`${highestVoltage!.value.toFixed(4)} ${name === "4 MW" ? result.network.buses.get(highestVoltage!.id).name : "Farm"} at 12:00`);
      expect([from, into, losses].map(Number)).toEqual(
        [energy.fromExternalGridsMwh, energy.toExternalGridsMwh, energy.lossesMwh].map((mwh) => Number(mwh.toPrecision(4))),
      );
    }
    expect(table(text, "line: ", " | ").get("20 MW")![0]).toBe(
      `${variants[2].result.line("Cable").highest!.value.toFixed(1)} (${variants[2].result.line("Cable").hoursOverloaded} h)`,
    );
    expect(table(text, "lowest to highest voltage pu", " | ").get("0")![0]).toBe("1.0000 to 1.0000");
  });

  test("keeps apart what is not the same for all", () => {
    const late = solarOf(4, { from: "12:00" });
    const heavy = variant("Heavy", { loads: [{ name: "Homes", pMw: 400 }] });
    const farm = variant("Farm", { loads: [{ name: "Farm load", bus: "Farm", pMw: 1 }] });
    const text = summarizeVariantsOverTime([variant("0", {}), late, heavy, farm]);
    expect(text).toContain("Variant 0, Heavy and Farm: 24 hours from 00:00 to 23:00, in steps of 60 minutes.\nVariant 4 MW: 12 hours from 12:00 to 23:00");
    expect(table(text, "variant | ", " | ").get("Heavy")![1]).toMatch(/^No solution at any time from 00:00 to 23:00\. The grid can carry only/);
    expect(text).toMatch(/\n\nAssumed about the values over time:\n- Variant Farm: There are no values for Load "Farm load", so [^\n]*$/);
  });

  test("warns about variants that only have a solution at some moments", () => {
    const text = summarizeVariantsOverTime([variant("0", {}), variant("Heavy", { loads: [{ name: "Homes", pMw: 60 }] })]);
    expect(text).toMatch(/^Check this before you trust the numbers:\n- Variant Heavy: No solution in \d+ of 24 hours, first at \d\d:00\. The grid/);
  });

  test("shows the months next to each other on request", () => {
    const variants = [variant("0", {}, { profiles: YEAR }), solarOf(4, { profiles: YEAR })];
    const months = table(summarizeVariantsOverTime(variants, { show: ["months"] }), "hours above 100%, ", " | ");
    expect([...months.values()][0]).toEqual(variants[0].result.months.map(({ month }) => month));
    const { hoursOverloaded, highestLoading, lowestVoltage, highestVoltage } = variants[0].result.months[5];
    expect(months.get("0")![5]).toBe(
      `${hoursOverloaded}, ${highestLoading!.value.toFixed(1)}, ${lowestVoltage!.value.toFixed(4)} to ${highestVoltage!.value.toFixed(4)}`,
    );
    expect(summarizeVariantsOverTime(variants)).not.toContain("2025-06 |");
    expect(summarizeVariantsOverTime(variants, { show: ["Mill"] })).toMatch(/\nThere are no results for "Mill"\./);
  });

  test("does not mix hours that count different things", () => {
    const strict = variant("Strict", {}, { limits: { loadingPercent: 80 } });
    expect(() => summarizeVariantsOverTime([variant("0", {}), strict])).toThrow("These variants have different limits, so their hours cannot be compared.");
  });
});
