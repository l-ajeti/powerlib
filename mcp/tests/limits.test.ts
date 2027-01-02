import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changeGrid, type GridChanges, type GridInput, Network, readGridFile, runTimeSeries } from "powerlib";
import { germany2019 } from "powerlib/profiles";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GridStore } from "../src/grid-store.ts";
import { runPowerFlowTool } from "../src/run-power-flow.ts";
import { slowClock } from "./slow-clock.ts";

beforeEach(() => void slowClock(0));
afterEach(() => vi.restoreAllMocks());
const store = new GridStore();
const run = (args: Record<string, unknown>): string => runPowerFlowTool(store).run(args);

const VILLAGE = fileURLToPath(new URL("../evals/files/village.json", import.meta.url));
const HOMES = 57;
/** Homes with 3.5 MWh a year, and a roof with 10 kW on each. */
const homesAndRoofs = (profile = "solar"): GridChanges => ({
  loads: [{ name: "*", profile: "home", mwhPerYear: 3.5 }], staticGenerators: [{ name: "Roof *", every: 1, pMw: 0.01, profile }],
});
const limit = (maxFeedInPercent: number): GridChanges => ({ staticGenerators: [{ name: "*", maxFeedInPercent }] });
const BATTERIES: GridChanges = { batteries: [{ name: "Battery *", every: 2, capacityMwh: 0.01, charging: "solar peak" }] };
const VARIANTS = { "60%": limit(60), "50%": limit(50), "90%": limit(90), "60% and batteries": { ...limit(60), ...BATTERIES } };
const questionWith = (names: ReadonlyArray<keyof typeof VARIANTS>, profile?: string) =>
  ({ gridFile: VILLAGE, changes: homesAndRoofs(profile), variants: names.map((name) => ({ name, ...VARIANTS[name] })) });

/** The cells of each row in the table with this column, by the name of the variant and by the column. */
function tableWith(column: string, text: string): Record<string, Record<string, string>> {
  const [title, ...rows] = text.split("\n\n").find((part) => part.startsWith("variant | ") && part.includes(column))!.split("\n");
  const columns = title.split(" | ");
  return Object.fromEntries(rows.map((row) => row.split(" | ")).map((cells) => [cells[0], Object.fromEntries(cells.map((cell, i) => [columns[i], cell]))]));
}
const four = (value: number): string => String(Number(value.toPrecision(4)));
const three = (value: number): string => String(Number(value.toPrecision(3)));
const sum = (values: Iterable<number>): number => Array.from(values).reduce((total, value) => total + value, 0);

describe("a village in which every roof has a limit", () => {
  const [LIMIT, HELD, LOST, PERCENT, EACH, MIXED, SOUTH, BACK] = [
    "limit on feed-in", "hours held back", "MWh lost", "% of what they could make", "MWh that each loses",
    'MWh lost if each roof that follows "solar" faced one way, the same number south, east and west',
    'MWh lost if all that follow "solar" faced south (profile "solar south")', "highest MW into external grids",
  ];

  test("gets its answer for a whole year", () => {
    const text = run({ ...questionWith(["60%", "50%", "60% and batteries"]), overTime: {} });
    const [grid, limits, all] = [tableWith("highest loading %", text), tableWith(LIMIT, text), tableWith("highest MW into them", text)];
    const column = (table: Record<string, Record<string, string>>, name: string): string[] => Object.values(table).map((row) => row[name]);
    // The same in pandapower and power-grid-model, if each roof makes what a separate calculation says that it may.
    expect(column(grid, "highest loading %").map(parseFloat)).toEqual([121.3, 83.5, 69.9, 83.5]);
    expect(column(grid, "hours above 100%")).toEqual(["28.25", "0", "0", "0"]);
    expect(column(grid, "highest voltage pu").map((cell) => (230 * parseFloat(cell)).toFixed(0))).toEqual(["243", "239", "238", "239"]);
    expect(column(grid, "MWh into them")).toEqual(["459.2", "450.1", "428.4", "412.2"]);
    expect(column(all, "highest MW into them")).toEqual([
      "0.4835 on 2019-05-29 13:30", "0.333 on 2019-03-18 13:45", "0.2784 on 2019-02-27 12:15", "0.333 on 2019-05-09 10:45",
    ]);
    // Python gives the same for those that face one way.
    expect(Object.values(limits).map((row) => [LIMIT, HELD, LOST, PERCENT, EACH, MIXED, SOUTH].map((name) => row[name]))).toEqual([
      ["none", "0", "0", "0", "0", "0", "0"],
      ["60% of the size of 57 static generators", "268.75", "9.565", "1.68", "0.1678", "15.67 (2.76%)", "36.98 (5.63%)"],
      ["50% of the size of 57 static generators", "526.5", "32.29", "5.68", "0.5664", "40.21 (7.08%)", "76.64 (11.7%)"],
      ["60% of the size of 57 static generators", "268.75 (64.25 with a battery)", "5.081", "0.894", "0.1678 (0.01319 with a battery)", "9.878 (1.74%)", "24.56 (3.74%)"],
    ]);
  }, 60_000);

  test("where every number about limits follows from all single quarter hours", () => {
    const week = { from: "2019-05-27", to: "2019-06-02" };
    const names = ["60%", "50%", "90%", "60% and batteries"] as const;
    const limits = tableWith(LIMIT, run({ ...questionWith(names), overTime: week }));
    const [facingSouth, ...others] = ["south", "east", "west"].map((way) => tableWith(LIMIT, run({ ...questionWith(names, `solar ${way}`), overTime: week })));
    const start = changeGrid(readGridFile(readFileSync(VILLAGE, "utf8")).grid, homesAndRoofs()).grid;
    const { home, solar } = germany2019.values as Record<"home" | "solar", Float64Array>;
    const perValue = 3.5 / (0.25 * sum(home));

    for (const name of names) {
      const moments: Array<{ step: number; batteriesMw: number }> = [];
      const { heldBack } = runTimeSeries(Network.fromJSON(changeGrid(start, VARIANTS[name]).grid), {
        ...week, profiles: germany2019, enforceReactiveLimits: true,
        onMoment({ step, result }) {
          if (!result.converged) throw new Error(result.reason);
          moments.push({ step, batteriesMw: result.totals.batteriesMw ?? 0 });
        },
      });
      expect([moments.length, heldBack!.length]).toEqual([7 * 96, HOMES]);
      const percent = VARIANTS[name].staticGenerators![0].maxFeedInPercent as number;
      const withBattery = name === "60% and batteries" ? Math.ceil(HOMES / 2) : 0;
      /** What a roof could make, and how much of that is above the limit and what its home and battery draw. */
      const roofWith = (batteryMw: (moment: (typeof moments)[number]) => number) => moments.map((moment) => {
        const [couldMw, drawnMw] = [0.01 * solar[moment.step], perValue * home[moment.step] + batteryMw(moment)];
        const lostMw = Math.max(0, couldMw - Math.max(0, 0.01 * (percent / 100) + drawnMw));
        return { couldMw, lostMw: lostMw < 1e-12 ? 0 : lostMw, backPercent: (100 * (couldMw - drawnMw)) / 0.01 };
      });
      const kinds = [
        { count: HOMES - withBattery, roof: roofWith(() => 0) },
        ...(withBattery === 0 ? [] : [{ count: withBattery, roof: roofWith(({ batteriesMw }) => batteriesMw / withBattery) }]),
      ].map(({ count, roof }) => ({
        count, hours: 0.25 * roof.filter(({ lostMw }) => lostMw > 0).length, lost: 0.25 * sum(roof.map(({ lostMw }) => lostMw)),
        could: 0.25 * sum(roof.map(({ couldMw }) => couldMw)), most: Math.max(...roof.map(({ backPercent }) => backPercent)),
      }));
      const inAll = (field: "lost" | "could"): number => sum(kinds.map((kind) => kind.count * kind[field]));
      const each = (field: "hours" | "lost", write: (value: number) => string): string => {
        const [usual, withOne = usual] = kinds.map((kind) => write(kind[field]));
        return withOne === usual ? usual : `${usual} (${withOne} with a battery)`;
      };
      const never = `0 (at most ${three(kinds[0].most)}% would reach the grid)`;
      expect(limits[name]).toEqual({
        variant: name, [LIMIT]: `${percent}% of the size of ${HOMES} static generators`, [HELD]: name === "90%" ? never : each("hours", String),
        [LOST]: four(inAll("lost")), [PERCENT]: three((100 * inAll("lost")) / inAll("could")), [EACH]: each("lost", four),
        // In a grid in which all of them face south, the usual columns say the same. The mean of all three ways has rounded parts here.
        [SOUTH]: `${facingSouth[name][LOST]} (${facingSouth[name][PERCENT]}%)`, [MIXED]: expect.stringMatching(/^[\d.]+ \([\d.]+%\)$/) as string,
      });
      const mean = sum([facingSouth, ...others].map((way) => Number(way[name][LOST]))) / 3;
      expect(Math.abs(parseFloat(limits[name][MIXED]) / mean - 1)).toBeLessThan(1e-3);
      expect(facingSouth[name]).not.toHaveProperty([SOUTH]);
      expect(facingSouth[name]).not.toHaveProperty([MIXED]);
    }
    expect(limits["90%"][LOST]).toBe("0");
    expect(Number(facingSouth["90%"][LOST])).toBeGreaterThan(0);
    // Without batteries, the same table says what still flows back.
    const without = tableWith(LIMIT, run({ ...questionWith(["60%"]), overTime: week }));
    const back = tableWith("highest MW into them", run({ ...questionWith(names), overTime: week }));
    expect(Object.values(without).map((row) => row[BACK])).toEqual(["0", "60%"].map((name) => back[name]["highest MW into them"]));
  }, 60_000);
});

const HOUSES = ["House 1", "House 2", "House 3"];
const STREET = {
  buses: [{ name: "Grid", vnKv: 20 }, { name: "Station", vnKv: 0.4 }, ...HOUSES.map((name) => ({ name, vnKv: 0.4 }))],
  externalGrids: [{ name: "Net", bus: "Grid" }],
  transformers: [{ name: "Trafo", hvBus: "Grid", lvBus: "Station", stdType: "0.25 MVA 20/0.4 kV" }],
  lines: HOUSES.map((toBus, i) => ({ name: `Cable ${i + 1}`, fromBus: ["Station", ...HOUSES][i], toBus, lengthKm: 0.15, stdType: "NAYY 4x150 SE" })),
  loads: HOUSES.map((bus) => ({ name: `Home at ${bus}`, bus, pMw: 0.001, profile: "home", mwhPerYear: 3 })),
  staticGenerators: HOUSES.map((bus) => ({ name: `Roof at ${bus}`, bus, pMw: 0.01, profile: "solar" })),
} satisfies GridInput;
const DAY = { from: "2019-05-29", to: "2019-05-29" };
const IDLE: GridChanges = { batteries: [{ name: "Battery *", every: 1, capacityMwh: 0.01 }] };

describe("one moment", () => {
  const end =
    "\n\nBefore you answer, calculate this over time too, unless the user only asked about one moment. Over a year, a limit on feed-in " +
    "costs a much smaller share of the solar energy than in the sunniest hour. Send your changes again with overTime {} and a " +
    'profile for everything: "home" with mwhPerYear (3 is usual in Germany) for homes, "solar" for roofs.';

  test("says what is held back, and points to a time", () => {
    const alone = run({ grid: STREET, changes: limit(60) });
    expect(alone).toContain(" Limits on feed-in hold back 0.009 MW.");
    expect(alone.endsWith(end)).toBe(true);
    const compared = run({ grid: STREET, variants: [limit(60), limit(0)] });
    expect(Object.values(tableWith("losses MW", compared)).map((row) => row["held back by limits on feed-in MW"])).toEqual(["0", "0.009", "0.027"]);
    expect(compared.endsWith(end)).toBe(true);
    const off: GridChanges = { staticGenerators: [{ name: "*", maxFeedInPercent: 60, inService: false }] };
    for (const args of [{}, { variants: [{}] }, { changes: off }, { changes: limit(60), overTime: DAY }, { variants: [limit(60)], overTime: DAY }]) {
      expect(run({ grid: STREET, ...args })).not.toContain("Before you answer");
    }
  });

  test("says so only once", () => {
    // Batteries that do nothing need the same, and say it in their own words.
    const withBatteries = run({ grid: STREET, changes: { ...limit(60), ...IDLE } });
    expect(withBatteries.match(/Before you answer/g)).toHaveLength(1);
    expect(withBatteries).toContain("unless the user named a moment in which the batteries do nothing.");
    const unknown = run({ grid: STREET, changes: { staticGenerators: [{ name: "*", maxFeedInPercent: 60, phase: "unknown" }] } });
    expect(unknown).toMatch(/\nThe typical draw in full:\n[^]* Limits on feed-in hold back 0\.009 MW\./);
    expect(unknown.endsWith(end)).toBe(true);
    expect(unknown.match(/Before you answer/g)).toHaveLength(1);
  });
});

describe("details about roofs with a limit", () => {
  const TITLE = "static generator, MWh that it makes, MWh lost to its limit, % of what it could make, hours held back, limit in % of its size, " +
    "highest % that would reach the grid without it, size MW";
  const args = { grid: STREET, changes: { staticGenerators: [{ name: "Roof at House 2", maxFeedInPercent: 50 }] }, overTime: DAY };
  const day = runTimeSeries(Network.fromJSON(changeGrid(STREET, args.changes).grid), { ...DAY, profiles: germany2019 });
  const [{ mwh, couldMwh, percent, hours, highestPercent }] = day.heldBack!;
  const row = ["Roof at House 2", four(couldMwh - mwh), four(mwh), three(percent), String(hours), "50", three(highestPercent!), "0.01"].join(", ");

  test("over time are what it costs them", () => {
    expect(mwh).toBeGreaterThan(0.005);
    const one = run({ ...args, show: ["Roof at House 2"] });
    expect(one).toContain(`\n${row}\n`);
    expect(one.split("\n\nIn the grid:\n")[1]).toBe(
      '{"staticGenerators":[{"name":"Roof at House 2","bus":"House 2","pMw":0.01,"profile":"solar","maxFeedInPercent":50}]}',
    );
    // Asked for all of them, there is only the table with what it costs.
    const all = run({ ...args, show: ["staticGenerators"] });
    expect(all).toContain(`\n${TITLE}\nRoof at House 1, no limit\n${row}\nRoof at House 3, no limit`);
    expect(all).not.toContain("largest first");
    const compared = run({ ...args, variants: [limit(60)], show: ["staticGenerators"] });
    expect(compared).toContain("\nstatic generator: MWh lost to its limit (% of what it could make) | Roof at House 1 | Roof at House 2 | Roof at House 3\n");
    expect(compared).toContain(`\n0 | no limit | ${four(mwh)} (${three(percent)}%) | no limit\n`);
    expect(compared).not.toContain("largest first");
    // That one variant has a limit is enough.
    const onlyThere = run({ grid: STREET, overTime: DAY, variants: [limit(60)], show: ["staticGenerators"] });
    expect(onlyThere).toMatch(/\n0 \| no limit \| no limit \| no limit\n1 \| \S+ \(\S+%\) \| /);
    expect(onlyThere).not.toContain("largest first");
    // Without a limit, nothing has results of its own, so there are the data.
    for (const more of [{}, { variants: [{}] }]) {
      expect(run({ grid: STREET, overTime: DAY, show: ["staticGenerators"], ...more })).toMatch(
        /\nstaticGenerators in the grid(| that all variants start from), largest first:\nname, bus, pMw, profile\nRoof at House 1, House 1, 0\.01, solar\n/,
      );
    }
    // The same if there is one, but no solution.
    const heavy = { ...limit(60), loads: [{ name: "*", pMw: 400, mwhPerYear: null }] };
    for (const [more, title] of [
      [{ changes: heavy }, "in the grid, largest first:\nname, bus, pMw, profile, maxFeedInPercent\nRoof at House 1, House 1, 0.01, solar, 60"],
      [{ variants: [heavy] }, "in the grid that all variants start from, largest first:\nname, bus, pMw, profile\nRoof at House 1, House 1, 0.01, solar"],
    ] as const) {
      const text = run({ grid: STREET, overTime: DAY, show: ["staticGenerators", "lines"], ...more });
      expect(text).toContain("No solution at any time from ");
      expect(text).toContain(`\nstaticGenerators ${title}\n`);
      expect(text).not.toContain("lost to its limit");
      // Without any results, lines only have data too.
      expect(text.includes("\nlines in the grid, longest first:\n")).toBe("changes" in more);
    }
  });

  test("at a time are what they feed in then", () => {
    const time = "2019-05-29 13:00";
    const [, then] = run({ ...args, show: [time, "staticGenerators"] }).split(`\n\nEverything at ${time}:\n`);
    const now = day.resultAt(time);
    if (!now.converged) throw new Error(now.reason);
    const { pMw, heldBackMw } = now.staticGenerator("Roof at House 2");
    expect(heldBackMw).toBeGreaterThan(0.002);
    expect(then).toContain(` Limits on feed-in hold back ${three(heldBackMw!)} MW.`);
    expect(then.split("\n")).toContain(`Roof at House 2, House 2, ${Number(pMw.toPrecision(6))}, 0`);
  });
});

describe("the way to give a limit", () => {
  const { properties } = runPowerFlowTool(store).inputSchema.properties.grid as unknown as {
    properties: { staticGenerators: { items: { properties: { maxFeedInPercent: { type: string; description: string } } } }; batteries: { description: string } };
  };
  /** What flows into the external grid at one moment without any losses, in kW. */
  const back = (changes: GridChanges): number => {
    const short = { ...STREET, transformers: [], lines: [], buses: [{ name: "Grid", vnKv: 0.4 }, { name: "House 1", vnKv: 0.4 }], switches: [{ bus: "Grid", toBus: "House 1" }] };
    const grid = { ...short, loads: STREET.loads.slice(0, 1), staticGenerators: STREET.staticGenerators.slice(0, 1) };
    return 1000 * Number(/External grid "Net" receives (\S+) MW/.exec(run({ grid, changes }))![1]);
  };

  test("is what its description says", () => {
    expect(properties.staticGenerators.items.properties.maxFeedInPercent).toEqual({
      type: "number", description: "Export limit: the most that may reach the grid from its bus, in percent of pMw, such as 60. Loads and batteries there " +
        "come first. The rest is curtailed.",
    });
    expect([back({}), back(limit(60)), back({ ...limit(60), batteries: [{ name: "Battery", bus: "House 1", capacityMwh: 0.01, pMw: 0.002 }] })]).toEqual([9, 6, 6]);
    // A limit for the roof itself would leave 3 kW here.
    expect(back({ ...limit(60), loads: [{ name: "*", pMw: 0.003 }] })).toBe(6);
  });

  test("goes with the batteries that lose less to it", () => {
    expect(properties.batteries.description).toContain('"solar peak", only with its highest part, which eases the grid and loses less to maxFeedInPercent, ');
    const lostWith = (charging: string): number => {
      const text = run({ grid: STREET, changes: { ...limit(60), batteries: [{ name: "Battery *", every: 1, capacityMwh: 0.01, charging }] }, overTime: DAY });
      return Number(/ and lose (\S+) MWh, /.exec(text)?.[1] ?? 0);
    };
    // Both still hold some of the day before. But the first one only takes what would be lost.
    expect(lostWith("solar peak")).toBeLessThan(0.5 * lostWith("own solar"));
  });

  test("says why these do not always lower the highest loading", () => {
    const batteries = (every: number, capacityMwh: number): GridChanges =>
      ({ ...limit(60), batteries: [{ name: "Battery *", every, capacityMwh, charging: "solar peak" }] });
    const loadingWith = (mwhPerYear: number): Record<string, string> => {
      const changes = { ...homesAndRoofs(), loads: [{ name: "*", profile: "home", mwhPerYear }] };
      const variants = { "60%": limit(60), some: batteries(2, 0.01), all: batteries(1, 0.01), large: batteries(1, 0.03) };
      const text = run({
        gridFile: VILLAGE, changes, variants: Object.entries(variants).map(([name, more]) => ({ name, ...more })), overTime: { from: "2019-05-01", to: "2019-05-14" },
      });
      expect(text).toContain("some, all and large: A battery only has room for what it gave its home since it was last full.");
      return Object.fromEntries(Object.entries(tableWith("highest loading %", text)).map(([name, row]) => [name, row["highest loading %"].split(" ")[0]]));
    };
    // At night, these homes use less than what the limit holds back on a sunny day, so neither more nor larger batteries help.
    const usual = loadingWith(3.5);
    expect([usual.some, usual.all, usual.large]).toEqual([usual["60%"], usual["60%"], usual["60%"]]);
    // Homes that use more make more room.
    const needy = loadingWith(8);
    expect(Number(needy.all)).toBeLessThan(Number(needy.some));
    expect(Number(needy.some)).toBeLessThan(Number(needy["60%"]));
  }, 60_000);

  test("is also understood in tables, and mistakes say what to write", () => {
    const tables = (field: string, value: unknown) => ({ gridTables: {
      buses: { columns: ["name", "vnKv"], rows: [["Grid", 0.4]] }, externalGrids: { columns: ["name", "bus"], rows: [["Net", "Grid"]] },
      loads: { columns: ["name", "bus", "pMw"], rows: [["Home", "Grid", 0.001]] },
      staticGenerators: { columns: ["name", "bus", "pMw", field], rows: [["Roof", "Grid", 0.01, value]] },
    } });
    expect(run(tables("maxFeedInPercent", 60))).toContain(" Limits on feed-in hold back 0.003 MW.");
    const write60 = /Static generator "Roof[^"]*": maxFeedInPercent must be (0 or more|a number), got "60%"\. It is in percent, so write 60\./;
    const wrong = (maxFeedInPercent: unknown) => ({ staticGenerators: [{ name: "Roof at House 1", maxFeedInPercent }] });
    expect(() => run(tables("maxFeedInPercent", "60%"))).toThrow(write60);
    expect(() => run({ grid: STREET, changes: wrong("60%") })).toThrow(write60);
    expect(() => run({ grid: STREET, variants: [wrong("60%")] })).toThrow(write60);
    expect(() => run({ grid: STREET, changes: wrong("60%"), overTime: DAY })).toThrow(write60);
    expect(() => run(tables("exportLimitPercent", 60))).toThrow(/ cannot have the columns exportLimitPercent\. Its fields are .*, maxFeedInPercent, /);
    const named = { grid: STREET, changes: { staticGenerators: [{ name: "*", exportLimitPercent: 60 }] } };
    expect(() => run(named)).toThrow(/"exportLimitPercent" is not a field here\. .*\bmaxFeedInPercent\b/);
    const inTheGrid = '"maxFeedInPercent" is not a field of the grid. A limit on feed-in belongs to staticGenerators, as maxFeedInPercent.';
    expect(() => run({ grid: STREET, changes: { maxFeedInPercent: 60 } })).toThrow(inTheGrid);
    expect(() => run({ grid: STREET, variants: [{ maxFeedInPercent: 60 }] })).toThrow(inTheGrid);
    expect(run({ grid: STREET, variants: [{ maxFeedInPercent: 60 }], overTime: DAY })).toContain(`\n\nNot calculated, because of mistakes:\n- 1: ${inTheGrid}`);
  });
});
