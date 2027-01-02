import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changeGrid, type GridChanges, type GridInput, Network, readGridFile, runTimeSeries } from "powerlib";
import { germany2019 } from "powerlib/profiles";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GridStore } from "../src/grid-store.ts";
import { runPowerFlowTool } from "../src/run-power-flow.ts";
import { runShortCircuitTool } from "../src/run-short-circuit.ts";
import { slowClock } from "./slow-clock.ts";

beforeEach(() => void slowClock(0));
afterEach(() => vi.restoreAllMocks());
const store = new GridStore();
const run = (args: Record<string, unknown>): string => runPowerFlowTool(store).run(args);

const VILLAGE = fileURLToPath(new URL("../evals/files/village.json", import.meta.url));
const HOMES = 57;
/** Homes with 3.5 MWh a year, and a roof with 4.6 kW on each. */
const HOMES_AND_ROOFS: GridChanges = {
  loads: [{ name: "*", profile: "home", mwhPerYear: 3.5 }],
  staticGenerators: [{ name: "Roof *", every: 1, pMw: 0.0046, profile: "solar" }],
};
/** 10 kWh at every second home, or at every one. */
const batteries = (more: object = {}): GridChanges => ({ batteries: [{ name: "Battery *", every: 2, capacityMwh: 0.01, ...more }] });
const VARIANTS = {
  Batteries: batteries(), "Solar peak": batteries({ charging: "solar peak" }), "Cheap hours": batteries({ charging: "00:00-05:00" }),
  "Cheap everywhere": batteries({ every: 1, charging: "00:00-05:00" }),
};
const questionWith = (names: ReadonlyArray<keyof typeof VARIANTS>) =>
  ({ gridFile: VILLAGE, changes: HOMES_AND_ROOFS, variants: names.map((name) => ({ name, ...VARIANTS[name] })) });

/** The cells of each row in the table with this column, by the name of the variant and by the column. */
function tableWith(column: string, text: string): Record<string, Record<string, string>> {
  const [title, ...rows] = text.split("\n\n").find((part) => part.startsWith("variant | ") && part.includes(column))!.split("\n");
  const columns = title.split(" | ");
  return Object.fromEntries(rows.map((row) => row.split(" | ")).map((cells) => [cells[0], Object.fromEntries(cells.map((cell, i) => [columns[i], cell]))]));
}

describe("a village in which every second home gets a battery", () => {
  const [VOLTAGE, BACK, ENERGY_BACK, USED, AT_NOON] = [
    "highest voltage pu", "highest MW into them", "MWh into them", "% of their solar power that homes use themselves", "batteries at the highest loading",
  ];

  test("gets its answer for a whole year", () => {
    const text = run({ ...questionWith(["Batteries", "Solar peak", "Cheap everywhere"]), overTime: {} });
    const [grid, all] = [tableWith("highest loading %", text), tableWith(BACK, text)];
    const loading = (variant: string): string => grid[variant]["highest loading %"];
    // The same in pandapower and power-grid-model, if a battery is a load with what a separate calculation says that it does.
    expect(loading("0")).toBe('54.2 Transformer "trafo 1" on 2019-05-29 13:30');
    expect(loading("Batteries")).toBe(loading("0"));
    expect(loading("Solar peak")).toBe('42.4 Transformer "trafo 1" on 2019-05-29 13:30');
    expect(loading("Cheap everywhere")).toBe('80.4 Transformer "trafo 1" on 2019-01-01 00:00');
    expect(["0", "Batteries", "Solar peak"].map((name) => (230 * parseFloat(grid[name][VOLTAGE])).toFixed(1))).toEqual(["236.1", "236.1", "234.9"]);
    expect(Object.values(grid).map((row) => row[ENERGY_BACK])).toEqual(["171.8", "137.3", "137.4", "156.9"]);
    expect(Object.values(all).map((row) => row[BACK])).toEqual(
      ["0.2159", "0.2159", "0.1685", "0.2159"].map((mw) => `${mw} on 2019-05-29 13:30`),
    );
    expect(Object.values(all).map((row) => row[USED])).toEqual(["32.8", "46.1 (58.9 with a battery)", "46.1 (58.9 with a battery)", "38.8"]);
    expect(Object.values(all).map((row) => row[AT_NOON])).toEqual([
      "-", "do nothing (full since 10:00)", "draw 0.04868 MW (85.5% full)", "draw 0.285 MW (19.6% full)",
    ]);
    expect(text).toContain('- Variant Batteries: With "own solar", batteries fill up as soon as there is solar power to spare. With "solar peak", ');
    expect(text).toMatch(/\n- Variant Solar peak: With "solar peak", batteries know .* so this is the best case\./);
  }, 60_000);

  test("where every number about batteries follows from all single quarter hours", () => {
    const week = { from: "2019-05-27", to: "2019-06-02" };
    const rows = tableWith(BACK, run({ ...questionWith(["Batteries", "Solar peak", "Cheap hours", "Cheap everywhere"]), overTime: week }));
    const start = changeGrid(readGridFile(readFileSync(VILLAGE, "utf8")).grid, HOMES_AND_ROOFS).grid;
    const { home, solar } = germany2019.values as Record<"home" | "solar", Float64Array>;
    const sum = (values: Iterable<number>): number => Array.from(values).reduce((total, value) => total + value, 0);
    const hours = 0.25;
    const perValue = 3.5 / (hours * sum(home));
    const four = (value: number): string => String(Number(value.toPrecision(4)));

    for (const [name, changes] of Object.entries({ 0: {}, ...VARIANTS })) {
      const moments: Array<{ step: number; time: string; gridMw: number; batteriesMw: number; loading: number; lowest: number; highest: number }> = [];
      const count = { 0: 0, "Cheap everywhere": HOMES }[name] ?? Math.ceil(HOMES / 2);
      runTimeSeries(Network.fromJSON(changeGrid(start, changes).grid), {
        ...week, profiles: germany2019, enforceReactiveLimits: true,
        onMoment({ step, time, result }) {
          if (!result.converged) throw new Error(result.reason);
          const voltages = result.buses.map(({ vmPu }) => vmPu);
          moments.push({
            step, time, gridMw: result.externalGrids[0].pMw, batteriesMw: result.totals.batteriesMw ?? 0,
            loading: Math.max(...[...result.lines, ...result.transformers].map(({ loadingPercent }) => loadingPercent ?? 0)),
            lowest: Math.min(...voltages), highest: Math.max(...voltages),
          });
        },
      });
      expect(moments).toHaveLength(7 * 96);
      const most = (valueOf: (moment: (typeof moments)[number]) => number) =>
        moments.reduce((best, moment) => (valueOf(moment) > valueOf(best) * (1 + 1e-7) ? moment : best));
      const [from, into] = [most(({ gridMw }) => gridMw), most(({ gridMw }) => -gridMw)];
      expect(rows[name]["highest MW from external grids"]).toBe(`${four(from.gridMw)} on ${from.time}`);
      expect(rows[name][BACK]).toBe(`${four(-into.gridMw)} on ${into.time}`);

      // What a home uses of its roof is all that does not flow back.
      const usedWith = (battery: (i: number) => number): number =>
        sum(moments.map(({ step }, i) => Math.min(0.0046 * solar[step], perValue * home[step] + battery(i))));
      const made = sum(moments.map(({ step }) => 0.0046 * solar[step]));
      const [without, own] = [usedWith(() => 0), count === 0 ? 0 : usedWith((i) => moments[i].batteriesMw / count)];
      const percent = (used: number): string => String(Number(((100 * used) / made).toPrecision(3)));
      const all = percent((own * count + without * (HOMES - count)) / HOMES);
      expect(rows[name][USED]).toBe(count === 0 || count === HOMES ? all : `${all} (${percent(own)} with a battery)`);

      const kinds = { "highest loading": most(({ loading }) => loading), "lowest voltage": most(({ lowest }) => -lowest), "highest voltage": most(({ highest }) => highest) };
      const cells = Object.keys(kinds).map((kind) => rows[name][`batteries at the ${kind}`]);
      if (count === 0) {
        expect([rows[name]["MWh into batteries"], rows[name]["MWh out of them"], ...cells]).toEqual(["-", "-", "-", "-", "-"]);
        continue;
      }
      expect(rows[name]["MWh into batteries"]).toBe(four(hours * sum(moments.map(({ batteriesMw }) => Math.max(0, batteriesMw)))));
      expect(rows[name]["MWh out of them"]).toBe(four(hours * sum(moments.map(({ batteriesMw }) => Math.max(0, -batteriesMw)))));
      // How much they hold follows from what they draw. In this week, they get full at least once.
      const levels = [0];
      for (const { batteriesMw: mw } of moments) levels.push(levels.at(-1)! + hours * mw * (mw > 0 ? Math.sqrt(0.9) : 1 / Math.sqrt(0.9)));
      const [full, capacity] = [Math.max(...levels), 0.01 * count];
      const shareAt = (i: number): number => 1 - (full - levels[i]) / capacity;
      expect(Object.values(kinds).map((moment) => {
        const i = moments.indexOf(moment);
        const does = Math.abs(moment.batteriesMw) < 1e-9 ? "do nothing" : `${moment.batteriesMw > 0 ? "draw" : "feed in"} ${four(Math.abs(moment.batteriesMw))} MW`;
        let first = i;
        while (first > 0 && shareAt(first - 1) > 1 - 1e-9) first--;
        const share = Number((100 * shareAt(i)).toPrecision(3));
        if (shareAt(i) > 1 - 1e-9) return `${does} (full since ${moments[first].time.slice(0, 10) === moment.time.slice(0, 10) ? moments[first].time.slice(-5) : moments[first].time})`;
        return `${does} (${Math.abs(shareAt(i)) < 1e-9 ? "empty" : `${share}% full`})`;
      })).toEqual(cells);
    }
  });
});

/** A street with homes that have a roof and a battery each. */
const streetWith = (count: number): GridInput => {
  const houses = Array.from({ length: count }, (_, i) => `House ${i + 1}`);
  return {
    buses: [{ name: "Grid", vnKv: 20 }, { name: "Station", vnKv: 0.4 }, ...houses.map((name) => ({ name, vnKv: 0.4 }))],
    externalGrids: [{ name: "Net", bus: "Grid", sScMaxMva: 250, rxMax: 0.1, ik1MaxKa: 0 }],
    transformers: [{ name: "Trafo", hvBus: "Grid", lvBus: "Station", stdType: "0.25 MVA 20/0.4 kV" }],
    lines: houses.map((toBus, i) => ({ name: `Cable ${i + 1}`, fromBus: ["Station", ...houses][i], toBus, lengthKm: 0.5 / count, stdType: "NAYY 4x150 SE" })),
    loads: houses.map((bus) => ({ name: `Home at ${bus}`, bus, pMw: 0.002, profile: "home", mwhPerYear: 3 })),
    staticGenerators: houses.map((bus) => ({ name: `Roof at ${bus}`, bus, pMw: 0.005, profile: "solar" })),
  };
};
const STREET = streetWith(3);
const BATTERIES: GridChanges = { batteries: [{ name: "Battery *", every: 1, capacityMwh: 0.01 }, { name: "Battery House 3", capacityMwh: 0.02 }] };
const DAY = { from: "2019-05-29", to: "2019-05-29" };

describe("the description of batteries", () => {
  const { properties } = runPowerFlowTool(store).inputSchema.properties.grid as { properties: { batteries: { description: string } } };
  const { description } = properties.batteries;
  const overDay = (battery: object): string => run({ grid: STREET, changes: { batteries: [{ name: "Battery *", every: 1, ...battery }] }, overTime: DAY });

  test("only names what works, and the values that are used", () => {
    const named = [...description.matchAll(/"([^"]+)"/g)].map(([, name]) => name);
    expect(named).toEqual(["own solar", "solar peak", "00:00-05:00", "all"]);
    const [usual, peak, cheap] = named.slice(0, 3).map((charging) => overDay({ capacityMwh: 0.01, charging }));
    expect(new Set([usual, peak, cheap].map((text) => text.split("\nBatteries: ")[1].split("\n")[0])).size).toBe(3);
    // All that it leaves to the usual values gives the same as naming them.
    const figures = (text: string): string => text.split("\nAssumed about")[0].split("\n").slice(3).join("\n");
    expect(description).toMatch(/"own solar" \(default\).* snMva \(highest power, default capacityMwh \/ 2\), efficiencyPercent \(default 90\)/);
    expect(figures(overDay({ capacityMwh: 0.01, charging: "own solar", snMva: 0.005, efficiencyPercent: 90 }))).toBe(figures(overDay({ capacityMwh: 0.01 })));
    expect(figures(overDay({ capacityMwh: 0.01, efficiencyPercent: 95 }))).not.toBe(figures(overDay({ capacityMwh: 0.01 })));
  });

  test("says on which phase they are", () => {
    expect(description).toContain('phase (or "all", default that of the solar)');
    const onPhases = (battery: object): string =>
      run({ grid: STREET, changes: { staticGenerators: [{ name: "*", phase: "L2" }], batteries: [{ name: "Battery *", every: 1, capacityMwh: 0.01, ...battery }] }, overTime: DAY });
    const figures = (battery: object): string => onPhases(battery).split("\nVoltage: ")[1].split("\nAssumed about")[0];
    expect(figures({ phase: "L2" })).toBe(figures({}));
    expect(new Set([{}, { phase: "L1" }, { phase: "all" }].map(figures)).size).toBe(3);
  });
});

describe("one moment", () => {
  const end =
    "\n\nBefore you answer, calculate this over time too, unless the user named a moment in which the batteries do nothing. Without " +
    "pMw, they always do nothing in one moment, so it does not show what they change. Send your changes again with overTime {} " +
    'and a profile for everything at their buses: "home" with mwhPerYear (3 is usual in Germany) for homes, "solar" for roofs.';
  const withPower: GridChanges = { batteries: BATTERIES.batteries!.map((battery) => ({ ...battery, pMw: 0 })) };

  test("points to a time if batteries do nothing, because nobody says what they do", () => {
    expect(run({ grid: STREET, changes: BATTERIES }).endsWith(end)).toBe(true);
    expect(run({ grid: STREET, variants: [BATTERIES] }).endsWith(end)).toBe(true);
    for (const args of [
      { changes: withPower }, { variants: [withPower] }, { changes: BATTERIES, overTime: DAY }, { variants: [BATTERIES], overTime: DAY },
      { changes: { batteries: [...BATTERIES.batteries!, { name: "*", inService: false }] } }, {},
    ]) expect(run({ grid: STREET, ...args })).not.toContain("Before you answer");
  });

  test("says so once if the phases are unknown too", () => {
    const unknown: GridChanges = { ...BATTERIES, staticGenerators: [{ name: "*", phase: "unknown" }] };
    const few = run({ grid: STREET, changes: unknown });
    expect(few).toContain("\nThis is one moment, in which every load and generator has its pMw at once.\n\n");
    expect(few.endsWith(end)).toBe(true);
    const many = run({ grid: streetWith(20), changes: unknown });
    expect(many.match(/Before you answer/g)).toHaveLength(1);
    expect(many).toContain("Before you answer, calculate a whole year too, unless the user named such a moment.");
  });
});

describe("details about batteries", () => {
  test("in one moment and in short circuits are what the grid says", () => {
    const rows = "\nname, capacityMwh, bus\nBattery House 3, 0.02, House 3\nBattery House 1, 0.01, House 1\nBattery House 2, 0.01, House 2";
    const args = { grid: STREET, changes: BATTERIES, show: ["batteries"] };
    for (const text of [run(args), run({ ...args, variants: [{}] }), runShortCircuitTool(store).run(args)]) {
      expect(text).toMatch(/\nbatteries in the grid(| that all variants start from), largest first:\n/);
      expect(text).toContain(rows);
      expect(text).not.toContain("There is no");
    }
    const one = { ...args, show: ["Battery House 3"] };
    for (const text of [run(one), runShortCircuitTool(store).run(one)]) {
      expect(text).toContain('\n\nIn the grid:\n{"batteries":[{"name":"Battery House 3","capacityMwh":0.02,"bus":"House 3"}]}');
      expect(text).not.toContain("There is no");
    }
  });

  test("over time are what they do, and at a time what they draw and hold", () => {
    const args = { grid: STREET, changes: BATTERIES, overTime: DAY };
    const day = runTimeSeries(Network.fromJSON(changeGrid(STREET, BATTERIES).grid), { ...DAY, profiles: germany2019 });
    const text = run({ ...args, show: ["Battery House 3"] });
    const { chargedMwh, dischargedMwh } = day.battery("Battery House 3");
    expect(text).toContain(`\nBattery House 3, ${Number(chargedMwh.toPrecision(4))}, ${Number(dischargedMwh.toPrecision(4))}, 1\n`);
    expect(text).toContain('\n\nIn the grid:\n{"batteries":[{"name":"Battery House 3","capacityMwh":0.02,"bus":"House 3"}]}');

    // Asked for all of them, there is only the table with what they do.
    const all = run({ ...args, show: ["batteries"] });
    expect(all).toMatch(/\nbattery, MWh into it, MWh out of it, days on which it is full\nBattery House 1, /);
    expect(all).not.toContain("largest first");

    const time = "2019-05-29 09:00";
    const [, then] = run({ ...args, show: [time, "batteries"] }).split(`\n\nEverything at ${time}:\n`);
    const now = day.networkAt(time).batteries;
    const content = [...now].reduce((sum, { id }) => sum + day.battery(id).contentAt(time)!, 0);
    expect(then).toMatch(new RegExp(`^Batteries hold ${Number(content.toPrecision(4))} of 0\\.04 MWh\\.\nSolved, no warnings\\.\n`));
    expect(content).toBeGreaterThan(0.01);
    expect(then).toContain(`\nBattery House 3, 0.02, House 3, ${Number(now.get("Battery House 3").pMw!.toPrecision(6))}, 0\n`);
    // Nobody knows what one holds that follows values of its own.
    const plan = { profiles: { plan: Array.from({ length: 24 }, (_, hour) => (hour < 12 ? 0.5 : -0.5)) } };
    const overPlan = (changes: GridChanges): string => run({ ...args, changes, overTime: { ...DAY, ...plan }, show: [time] });
    expect(overPlan({ batteries: [...BATTERIES.batteries!, { name: "Battery House 3", profile: "plan" }] })).toContain(" of 0.02 MWh.\nSolved, no warnings.");
    expect(overPlan({ batteries: [...BATTERIES.batteries!, { name: "*", profile: "plan" }] })).not.toContain("Batteries hold");
    // Nothing of this for a grid without batteries.
    expect(run({ grid: STREET, overTime: DAY, show: [time] })).not.toMatch(/batter/i);
  });

  test("come in a table if the grid is too large to show in full", () => {
    const large = streetWith(150);
    const hint = (changes: GridChanges): string => run({ grid: large, changes, show: ["grid"] }).split("\n").at(-1)!;
    expect(hint({})).toBe(
      'The grid is too large to show in full. Put "loads", "motors", "staticGenerators", "shunts" or "switches" in show for a table of them, ' +
        "or names of buses, lines and transformers for their data.",
    );
    expect(hint(batteries({ pMw: 0 }))).toContain('"staticGenerators", "batteries", "shunts" or "switches" in show');
  });
});
