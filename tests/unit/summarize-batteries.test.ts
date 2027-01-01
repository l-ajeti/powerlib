import { describe, expect, test } from "vitest";
import {
  type BatteryInput, changeGrid, type GridChanges, type GridInput, Network, type Profiles, runTimeSeries, runUnknownPhases,
  summarizeTimeSeries, summarizeUnknownPhases, summarizeVariantsOnPhases, summarizeVariantsOverTime, type TimeSeriesOptions,
  type TimeSeriesResult, type VariantOverTime,
} from "../../src/index.ts";

const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 24 }, (_, hour) => at(hour));
/** Each home always needs 1 kW, and its roof makes this from 10:00 to 16:00. So 1, 2, 4, 5, 3 and 1 kW are left over. */
const SUN = [2, 3, 5, 6, 4, 2];
const DAY = { values: { needs: hourly(() => 1), sun: hourly((hour) => SUN[hour - 10] ?? 0) }, stepMinutes: 60 };
const daysWith = (strengths: readonly number[], needs: readonly number[] = DAY.values.needs): Profiles => ({
  values: { needs: strengths.flatMap(() => needs), sun: strengths.flatMap((strength) => DAY.values.sun.map((kw) => strength * kw)) },
  stepMinutes: 60, start: "2025-07-01",
});

const HOMES = ["First", "Second", "Third"];
const STREET = {
  buses: ["Village", ...HOMES].map((name) => ({ name, vnKv: 0.4 })),
  externalGrids: [{ name: "Grid", bus: "Village" }],
  lines: HOMES.map((toBus, i) => ({
    name: `Cable ${i + 1}`, fromBus: ["Village", ...HOMES][i], toBus, lengthKm: 0.1, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27,
    neutralPercent: 100,
  })),
  loads: HOMES.map((bus) => ({ name: `Needs of ${bus}`, bus, pMw: 0.001, profile: "needs" })),
  staticGenerators: HOMES.map((bus) => ({ name: `Roof of ${bus}`, bus, pMw: 0.001, profile: "sun" })),
} satisfies GridInput;
/** One without losses at the first home. It gets 1, 2 and 3 kWh, so it is full at 13:00, and lasts from 16:00 to 22:00. */
const BATTERY = { name: "Battery", bus: "First", capacityMwh: 0.006, snMva: 0.003, efficiencyPercent: 100, charging: "own solar" } satisfies BatteryInput;

const run = (batteries: Array<Partial<BatteryInput>>, more: Partial<GridInput> = {}, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult =>
  runTimeSeries(Network.fromJSON({ ...STREET, batteries: batteries.map((battery) => ({ ...BATTERY, ...battery })), ...more }), { profiles: DAY, ...options });
/** The line that starts with a word. */
const line = (text: string, start = "Batteries:"): string | undefined => text.split("\n").find((one) => one.startsWith(start));
const about = (...args: Parameters<typeof run>): string | undefined => line(summarizeTimeSeries(run(...args)));

describe("the line about batteries", () => {
  const OWN_USE = "Homes use 36.4% of their solar power themselves, and those with a battery 54.5%.";

  test("says what they do at the worst moments, and how much solar power the homes use", () => {
    // The home with the battery uses 12 of 22 kWh, and the others 6 each.
    expect(about([{}])).toBe(
      "Batteries: 1 with 0.006 MWh, full on 1 day. At the highest loading and highest voltage, at 13:00, it does nothing " +
        `(full since 13:00). At the lowest voltage, at 00:00, it does nothing (empty). ${OWN_USE}`,
    );
    // It waits until 12:00. So it has 2 kWh at 13:00, and takes in another 3.
    expect(about([{ charging: "solar peak" }])).toContain("At the highest loading and highest voltage, at 13:00, it draws 0.003 MW (33.3% full). ");
    // While it charges at night, the voltage is lowest. From 04:00 on, it covers six hours.
    expect(about([{ charging: "02:00-04:00" }])).toContain("At the lowest voltage, at 02:00, it draws 0.003 MW (empty). ");
    expect(about([{ charging: "02:00-04:00" }], {}, { from: "09:00", to: "09:00" })).toBe(
      "Batteries: 1 with 0.006 MWh, never full. At the highest loading, at 09:00, it feeds in 0.001 MW (16.7% full).",
    );
  });

  test("adds up batteries that are different", () => {
    const [small, large] = [{ name: "Small", capacityMwh: 0.003 }, { name: "Large", bus: "Third", capacityMwh: 0.01, snMva: 0.005 }];
    // At 13:00, the small one is full since 12:00, and the large one has 7 of 10 kWh.
    expect(about([small, large])).toMatch(
      /^Batteries: 2 with 0\.013 MWh, full on 1 day\. At the highest loading and highest voltage, at 13:00, they draw 0\.003 MW \(76\.9% full\)\. At the lowest voltage, at \d\d:00, they do nothing \(empty\)\. Homes /,
    );
    // Now both are, and the last one since 13:00.
    expect(about([small, { name: "Medium", bus: "Third" }])).toContain("at 13:00, they do nothing (full since 13:00). ");
    expect(about([small, { ...small, name: "Other", bus: "Third" }])).toContain("at 13:00, they do nothing (full since 12:00). ");
    expect(about([small, large], {}, { from: "17:00", to: "17:00" })).toMatch(/, at 17:00, they feed in 0\.002 MW \(84\.6% full\)\.$/);
  });

  test("says how often they are full", () => {
    // On the second day, 0.5, 0.8 and 0.2 kWh are left over. That is enough for a small one.
    const profiles = daysWith([1, 0.3, 1]);
    const small = { name: "Small", capacityMwh: 0.0015 };
    expect(about([small, { bus: "Third" }], {}, { profiles })).toMatch(/^Batteries: 2 with 0\.0075 MWh, full on 2 to 3 days\. At .*, on 2025-07-01 13:00, /);
    expect(about([small], {}, { profiles })).toMatch(/^Batteries: 1 with 0\.0015 MWh, full on 3 days\. /);
    expect(about([{ capacityMwh: 0.1 }])).toMatch(/^Batteries: 1 with 0\.1 MWh, never full\. /);
  });

  test("gives the day too if they are full since an earlier one", () => {
    // Nobody needs anything in the night between the two days.
    const needs = [...hourly((hour) => (hour < 16 ? 1 : 0)), ...hourly((hour) => (hour < 10 ? 0 : 1))];
    const { values, ...days } = daysWith([1, 2]);
    const profiles = { ...days, values: { ...values, needs } };
    // If it is empty in the morning, the time is enough. It gets 3 kWh in each of the first two hours.
    expect(about([{}], {}, { profiles: daysWith([1, 2]) })).toContain(", on 2025-07-02 13:00, it does nothing (full since 12:00). ");
    expect(about([{}], {}, { profiles })).toContain("At the highest loading and highest voltage, on 2025-07-02 13:00, it does nothing (full since 2025-07-01 13:00). ");
  });

  test("leaves out what nobody knows", () => {
    // With values of its own, its content is unknown.
    const plan = { ...DAY, values: { ...DAY.values, plan: hourly((hour) => (hour < 14 ? 0.5 : -0.5)) } };
    expect(about([{ profile: "plan" }], {}, { profiles: plan })).toMatch(
      /^Batteries: 1 with 0\.006 MWh\. At the highest loading and highest voltage, at 13:00, it draws 0\.0015 MW\. At the lowest voltage, at 00:00, it draws 0\.0015 MW\. Homes /,
    );
    // The others count for the content.
    expect(about([{ profile: "plan" }, { name: "Other", bus: "Third" }], {}, { profiles: plan })).toContain("at 13:00, they draw 0.0015 MW (full since 13:00). ");
    // Without solar, no voltage is above that of the external grid, which is always the same.
    const atNight = about([{ charging: "02:00-04:00" }], { staticGenerators: [] });
    expect(atNight).toBe("Batteries: 1 with 0.006 MWh, full on 1 day. At the highest loading and lowest voltage, at 02:00, it draws 0.003 MW (empty).");
    const unlimited = { lines: STREET.lines.map(({ maxIKa: _, ...cable }) => cable) };
    expect(about([{}], unlimited)).toMatch(/^Batteries: 1 with 0\.006 MWh, full on 1 day\. At the lowest voltage, at 00:00, .* At the highest voltage, at 13:00, /);
  });

  test("says how much a single home uses, or that all homes have a battery", () => {
    const [load, roof] = [STREET.loads[0], STREET.staticGenerators[0]];
    expect(about([{}], { loads: [load], staticGenerators: [roof] })).toMatch(/\. The home uses 54\.5% of its solar power itself\.$/);
    const all = HOMES.map((bus) => ({ name: `Battery of ${bus}`, bus }));
    expect(about(all)).toMatch(/\. Homes use 54\.5% of their solar power themselves\.$/);
  });

  test("only comes if there are batteries that can do something", () => {
    expect(about([])).toBeUndefined();
    expect(about([{ inService: false }])).toBeUndefined();
    const cut = { lines: [...STREET.lines.slice(0, 2), { ...STREET.lines[2], inService: false }] };
    expect(about([{ bus: "Third" }], cut, { checks: false })).toBeUndefined();
    expect(about([{}, { name: "Cut off", bus: "Third" }], cut, { checks: false })).toMatch(/^Batteries: 1 with 0\.006 MWh/);
  });
});

/** The table whose title starts with a word, by the first cell of each row. */
function table(text: string, start: string, separator = " | "): Map<string, string[]> | undefined {
  const rows = text.split("\n\n").find((part) => part.startsWith(start))?.split("\n");
  return rows && new Map(rows.map((row) => row.split(separator)).map(([name, ...cells]) => [name, cells]));
}
const variant = (name: string, changes: GridChanges, options: Partial<TimeSeriesOptions> = {}): VariantOverTime => {
  const { grid, notes } = changeGrid(STREET, changes);
  return { name, notes, result: runTimeSeries(Network.fromJSON(grid), { profiles: DAY, ...options }) };
};
const POWERS = "variant | highest MW from external grids";

describe("batteries next to each other", () => {
  const variants = [
    variant("0", {}), variant("Own", { batteries: [BATTERY] }), variant("Peak", { batteries: [{ ...BATTERY, charging: "solar peak" }] }),
    variant("Night", { batteries: [{ ...BATTERY, charging: "02:00-04:00" }] }),
  ];

  test("have a second table with the highest power, their energy, own use, and what they do at the worst moments", () => {
    const rows = table(summarizeVariantsOverTime(variants), POWERS)!;
    expect([...rows.keys()]).toEqual(["variant", "0", "Own", "Peak", "Night"]);
    expect(rows.get("variant")).toEqual([
      "highest MW from external grids", "highest MW into them", "MWh into batteries", "MWh out of them",
      "% of their solar power that homes use themselves", "batteries at the highest loading", "batteries at the lowest voltage",
      "batteries at the highest voltage",
    ]);
    expect(rows.get("0")!.slice(2)).toEqual(["-", "-", "27.3", "-", "-", "-"]);
    expect(rows.get("Own")!.slice(2)).toEqual(
      ["0.006", "0.006", "36.4 (54.5 with a battery)", "does nothing (full since 13:00)", "does nothing (empty)", "does nothing (full since 13:00)"],
    );
    const waiting = "draws 0.003 MW (33.3% full)";
    expect(rows.get("Peak")!.slice(2)).toEqual(["0.006", "0.006", "36.4 (54.5 with a battery)", waiting, "does nothing (empty)", waiting]);
    // At night, 6 kWh from the grid make the energy twice as much.
    expect(rows.get("Night")!.slice(2)).toEqual(
      ["0.012", "0.012", "36.4 (54.5 with a battery)", "does nothing (full since 13:00)", "draws 0.003 MW (empty)", "does nothing (full since 13:00)"],
    );
    for (const { name, result: { highestPower: { fromExternalGridsMw, toExternalGridsMw } } } of variants) {
      expect(rows.get(name)!.slice(0, 2)).toEqual([fromExternalGridsMw, toExternalGridsMw].map((peak) => `${Number(peak!.value.toPrecision(4))} at ${peak!.time}`));
    }
    // Three homes with 1 kW each, and 3 kW for the battery. Around noon, 15 kW go back, or 12 with a battery that waits. Losses come on top.
    const kw = (name: string, cell: number): number => 1000 * parseFloat(rows.get(name)![cell]);
    expect(["0", "Own", "Peak", "Night"].map((name) => Math.round(10 * kw(name, 0)) / 10)).toEqual([3, 3, 3, 6]);
    expect(["0", "Own", "Peak", "Night"].map((name) => Math.round(kw(name, 1)))).toEqual([15, 15, 12, 15]);
  });

  test("leave out what does not exist", () => {
    const withoutSolar = { staticGenerators: STREET.staticGenerators.map(({ name }) => ({ name, inService: false })) };
    const text = summarizeVariantsOverTime([variant("0", withoutSolar), variant("Night", { ...withoutSolar, batteries: [{ ...BATTERY, charging: "02:00-04:00" }] })]);
    const rows = table(text, POWERS)!;
    expect(rows.get("0")!.slice(1)).toEqual(["0", "-", "-", "-", "-", "-", "-"]);
    // No solar power, and no moment with the highest voltage.
    expect(rows.get("Night")!.slice(1)).toEqual(["0", "0.006", "0.006", "-", "draws 0.003 MW (empty)", "draws 0.003 MW (empty)", "-"]);
  });

  test("count no power that only comes from rounding", () => {
    // Through cables without losses, a battery gives exactly what the next home needs.
    const needs = hourly((hour) => 1 + 0.1 * Math.sin(hour));
    const grid = {
      ...STREET, lines: STREET.lines.map((cable) => ({ ...cable, rOhmPerKm: 0 })), staticGenerators: [],
      loads: [{ name: "Needs", bus: "Second", pMw: 0.00173, profile: "needs" }],
      batteries: [{ name: "Battery", bus: "First", capacityMwh: 0.01, pMw: -0.00173, profile: "needs" }],
    };
    const result = runTimeSeries(Network.fromJSON(grid), { profiles: { values: { needs }, stepMinutes: 60 } });
    const { fromExternalGridsMw, toExternalGridsMw } = result.highestPower;
    for (const { value } of [fromExternalGridsMw!, toExternalGridsMw!]) expect(value > 0 && value < 1e-12).toBe(true);
    expect(table(summarizeVariantsOverTime([{ name: "0", notes: [], result }]), POWERS)!.get("0")!.slice(0, 3)).toEqual(["0", "0", "0"]);
  });

  test("have no such table without batteries, and no row without results", () => {
    const more = variant("More", { loads: [{ name: "*", pMw: "+10%" }] });
    expect(summarizeVariantsOverTime([variants[0], more])).not.toMatch(/batter|highest MW/i);
    const off = variant("Off", { batteries: [{ ...BATTERY, inService: false }] });
    expect(table(summarizeVariantsOverTime([variants[0], off]), POWERS)).toBeUndefined();
    const heavy = variant("Heavy", { loads: [{ name: "*", pMw: 400 }], batteries: [BATTERY] });
    expect([...table(summarizeVariantsOverTime([variants[0], variants[1], heavy]), POWERS)!.keys()]).toEqual(["variant", "0", "Own"]);
  });

  test("get estimates from the same steps as all other energies, if not all are calculated", () => {
    const week = daysWith([1, 1, 1, 1, 1, 1, 1]);
    const some = variant("Own", { batteries: [BATTERY] }, { profiles: week, every: 5 });
    const { energy, calculated } = some.result;
    expect(calculated).toBeLessThan(40);
    const own = table(summarizeVariantsOverTime([variant("0", {}, { profiles: week, every: 5 }), some]), POWERS)!.get("Own")!;
    expect(own.slice(2, 4).map(Number)).toEqual([energy.toBatteriesMwh, energy.fromBatteriesMwh].map((mwh) => Number(mwh!.toPrecision(4))));
  });
});

describe("single batteries", () => {
  const batteries = [BATTERY, { ...BATTERY, name: "Small", bus: "Second", capacityMwh: 0.003 }, { ...BATTERY, name: "Off", inService: false }];
  const TITLE = "battery, MWh into it, MWh out of it, days on which it is full";

  test("have a table if there are only a few, or if somebody asks for it", () => {
    const rows = table(summarizeTimeSeries(run([...batteries, { name: undefined, capacityMwh: 0.1, bus: "Third" }])), TITLE, ", ");
    expect(rows).toEqual(new Map([
      ["battery", TITLE.split(", ").slice(1)], ["Battery", ["0.006", "0.006", "1"]], ["Small", ["0.003", "0.003", "1"]], ["Off", ["out of service"]],
      // With at most 3 kW, it only gets 13 of the 16 kWh.
      ["Battery 3 (at Third)", ["0.013", "0.013", "0"]],
    ]));
    const many = Array.from({ length: 13 }, (_, i) => ({ ...BATTERY, name: `Battery ${i}`, capacityMwh: 0.0001 * (i + 1) }));
    const result = run(many);
    expect(table(summarizeTimeSeries(result), TITLE, ", ")).toBeUndefined();
    expect(table(summarizeTimeSeries(result, { show: ["batteries"] }), TITLE, ", ")!.size).toBe(14);
    expect(table(summarizeTimeSeries(result, { show: ["Battery 7"] }), TITLE, ", ")).toEqual(new Map([
      ["battery", TITLE.split(", ").slice(1)], ["Battery 7", ["0.0008", "0.0008", "1"]],
    ]));
    expect(summarizeTimeSeries(result, { show: ["Battery 70"] })).toMatch(/\nThere is no month, bus, line, transformer or battery named "Battery 70"\. Closest names: .*"Battery 7"/);
  });

  test("come with those that take in most if there are too many", () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ ...BATTERY, name: `Battery ${i}`, bus: HOMES[i % 3], capacityMwh: 0.000001 * (i + 1) }));
    const text = summarizeTimeSeries(run(many), { show: ["batteries"] });
    const rows = text.split(`The 100 of 101 that take in most. Ask for others by name.\n${TITLE}\n`)[1].split("\n");
    expect([rows.length, rows[0].split(", ")[0], rows[99].split(", ")[0]]).toEqual([100, "Battery 100", "Battery 1"]);
  });

  test("have unknown days if they follow values of their own", () => {
    const plan = { ...DAY, values: { ...DAY.values, plan: hourly((hour) => (hour < 12 ? 0.5 : -0.5)) } };
    const result = run([{ profile: "plan" }], {}, { profiles: plan });
    expect(table(summarizeTimeSeries(result), TITLE, ", ")!.get("Battery")).toEqual(["0.018", "0.018", "unknown"]);
  });

  test("stand next to each other for several variants", () => {
    const variants = [variant("0", {}), variant("Own", { batteries }), variant("Larger", { batteries: [{ ...BATTERY, capacityMwh: 0.016, snMva: 0.016 }] })];
    const text = summarizeVariantsOverTime(variants);
    expect(text).toContain([
      "battery: MWh in / out (days on which it is full) | Battery | Small | Off",
      "0 | - | - | -", "Own | 0.006 / 0.006 (1) | 0.003 / 0.003 (1) | out of service", "Larger | 0.016 / 0.016 (1) | - | -",
    ].join("\n"));
    expect(summarizeVariantsOverTime(variants.slice(0, 1), { show: ["batteries"] })).toContain('There are no results for "batteries".');
  });
});

describe("unknown phases", () => {
  const roofs = { staticGenerators: [{ name: "*", phase: "unknown" }] } as const;
  const drawnVariant = (name: string, changes: GridChanges) => {
    const { grid, notes } = changeGrid(STREET, changes);
    const drawn = runUnknownPhases(Network.fromJSON(grid), { profiles: DAY, draws: 20 });
    const { network } = drawn.draws[3];
    return { name, notes, network, drawn, result: runTimeSeries(network, { profiles: DAY }) };
  };

  test("come with the same line and table, about the draw that is shown in full", () => {
    const { drawn, result, ...own } = drawnVariant("Own", { ...roofs, batteries: [BATTERY] });
    const text = summarizeUnknownPhases(drawn, { inFull: runTimeSeries(drawn.typical.network, { profiles: DAY }) });
    expect(text.split("The typical draw in full:")[0]).not.toContain("Batteries:");
    expect(text.split("The typical draw in full:")[1]).toMatch(/\nBatteries: 1 with 0\.006 MWh, full on 1 day\. .* those with a battery 54\.5%\.\n/);
    const compared = summarizeVariantsOnPhases([drawnVariant("0", roofs), { ...own, drawn, result }]);
    expect(compared.split("A typical draw in full")[0]).not.toContain("highest MW");
    const rows = table(compared, POWERS)!;
    expect(rows.get("Own")!.slice(2, 5)).toEqual(["0.006", "0.006", "36.4 (54.5 with a battery)"]);
    expect(rows.get("0")!.slice(2)).toEqual(["-", "-", "27.3", "-", "-", "-"]);
  });
});
