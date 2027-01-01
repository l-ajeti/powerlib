import { describe, expect, test } from "vitest";
import { type GridFile, Network, readGridFile, runTimeSeries } from "../../src/index.ts";
import { pandapowerFile, type Row } from "../files/pandapower-file.ts";

const object = (kind: string, content: unknown): object => ({ _class: kind, _object: JSON.stringify(content) });
/** A table the way that pandas saves it. */
const frame = (columns: Record<string, readonly unknown[]>, index?: readonly unknown[]): object => {
  const lists = Object.values(columns);
  const data = lists[0].map((_, line) => lists.map((list) => list[line]));
  return object("DataFrame", { columns: Object.keys(columns), index: index ?? [...data.keys()], data });
};
/** A controller that sets the power of load 0 from a table, if nothing else is said. */
const control = (df: object, state: object = {}): Row => {
  const usual = { element: "load", variable: "p_mw", element_index: 0, profile_name: "Shop", scale_factor: 1 };
  return { object: object("ConstControl", { ...usual, data_source: object("DFData", { df }), ...state }), in_service: true };
};
function open(tables: Record<string, Row[]>, more: object = {}): GridFile {
  const line = { from_bus: 0, to_bus: 1, length_km: 3, r_ohm_per_km: 0.2, x_ohm_per_km: 0.1, c_nf_per_km: 200, name: "Cable" };
  return readGridFile(pandapowerFile({
    bus: [{ vn_kv: 20, name: "A" }, { vn_kv: 20, name: "B" }], ext_grid: [{ bus: 0, vm_pu: 1, name: "Grid" }], line: [line],
    load: [{ bus: 1, p_mw: 1, q_mvar: 0, name: "Shop" }, { bus: 1, p_mw: 2, q_mvar: 0, name: "Mill" }], ...tables,
  }, more));
}
const count = (length: number): number[] => Array.from({ length }, (_, i) => i / 100);

describe("controllers with a table of values (ConstControl)", () => {
  test.each<[string, number, number, string]>([
    ["a day", 24, 60, "Its 24 values in a row count as a day in steps of 60 minutes."],
    ["a year", 35_040, 15, "Its 35,040 values in a row count as a year from 1 January in steps of 15 minutes."],
    ["anything else", 10, 15, "Its 10 values in a row count as steps of 15 minutes."],
  ])("without times, the number of steps says how long each is: %s", (_, length, stepMinutes, note) => {
    const { grid, profiles, notes } = open({ controller: [control(frame({ Shop: count(length) }))] });
    expect(grid.loads![0].profile).toBe("Shop");
    expect(profiles).toMatchObject([{ stepMinutes, start: undefined, notes: [`The file has no times. ${note}`] }]);
    expect(Array.from(profiles[0].values["Shop (MW)"])).toEqual(count(length));
    expect(notes).toEqual([`The file also has values over time, in steps of ${stepMinutes} minutes.`]);
  });

  test("times can be milliseconds or text", () => {
    const start = Date.UTC(2025, 5, 1, 12) - 7_200_000;
    for (const index of [[0, 1, 2].map((i) => start + i * 900_000), ["2025-06-01 10:00:00", "2025-06-01 10:15:00", "2025-06-01 10:30:00"]]) {
      const { profiles, notes } = open({ controller: [control(frame({ Shop: [1, 2, 3] }, index))] });
      expect(profiles).toMatchObject([{ stepMinutes: 15, start: "2025-06-01 10:00", notes: [] }]);
      expect(notes).toEqual(["The file also has values over time, in steps of 15 minutes from 2025-06-01 10:00 on."]);
    }
  });

  test("missing values stay missing", () => {
    const { profiles } = open({ controller: [control(frame({ Shop: [1, null, 3, true] }))] });
    expect(Array.from(profiles[0].values["Shop (MW)"])).toEqual([1, NaN, 3, NaN]);
  });

  test("a unit in the name of a column does not count, because pandapower has none there", () => {
    const { grid, profiles } = open({ controller: [control(frame({ "Shop (kW)": [1, 2] }), { profile_name: "Shop (kW)", scale_factor: 0.001 })] });
    expect(grid.loads![0].profile).toBe("Shop");
    const { networkAt } = runTimeSeries(Network.fromJSON(grid), { profiles });
    expect(networkAt(1).loads.get("Shop").pMw).toBeCloseTo(0.002, 12);
  });

  test("what cannot be used is named, and the rest still counts", () => {
    const hours = [0, 1, 2, 3].map((i) => 1.75e12 + i * 3_600_000);
    const table = frame({ Shop: [1, 2, 3, 4] }, hours);
    const { grid, profiles, notes } = open({
      controller: [
        control(table),
        control(table, { element_index: 1, profile_name: "Mill" }),
        control(frame({ Shop: [1, 2, 3, 4] }, [0, 60, 90, 171].map((minutes) => 1.75e12 + minutes * 60_000)), { element_index: 1 }),
        control(frame({ Shop: [1, 2, 3, 4, 5] }), { element_index: 1 }),
        control(object("DataFrame", { Shop: { 0: 1, 1: 2 } }), { element_index: 1 }),
        control(table, { element: "trafo", variable: "tap_pos" }),
        control(table, { data_source: null }),
        { ...control(table, { element_index: 1 }), in_service: false },
        // Of something that is not in the grid.
        control(table, { element_index: 99 }),
      ],
    });
    expect(grid.loads!.map(({ profile }) => profile)).toEqual(["Shop", undefined]);
    expect(profiles.map(({ values }) => Object.keys(values))).toEqual([["Shop (MW)"]]);
    expect(notes.slice(0, -1)).toEqual([
      'controller 1: left out. Its table has no column "Mill".',
      expect.stringMatching(/^controller 2: left out\. The times in the file are not evenly spaced\./),
      "controller 3: left out. Its values are for other times than those of the controllers before.",
      "controller 4: left out. Its values are in a layout that powerlib does not know.",
      expect.stringMatching(/^controller 5 and controller 6: left out, because powerlib only knows/),
    ]);
  });
});

describe("batteries", () => {
  const table = frame({ Shop: [1, 2], Share: [0.25, 1.5] });
  const [power, reactive, scaling] = [{}, { variable: "q_mvar", scale_factor: 0.1 }, { variable: "scaling", profile_name: "Share" }];

  test.each<[string, number, object[], Array<[pMw: number, qMvar: number]>]>([
    ["their power", 0.5, [power], [[0.5, 0.05], [1, 0.05]]],
    ["both of their powers", 0.5, [power, reactive], [[0.5, 0.05], [1, 0.1]]],
    ["their reactive power", 0.5, [reactive], [[0.2, 0.05], [0.2, 0.1]]],
    ["their scaling", 0.5, [scaling], [[0.1, 0.025], [0.6, 0.15]]],
    ["their scaling and power", 0.5, [scaling, power], [[0.25, 0.025], [3, 0.15]]],
    ["a scaling that is 0 in the file", 0, [scaling], [[0.1, 0.025], [0.6, 0.15]]],
  ])("follow values for %s in the same way as a load", (_, factor, states, expected) => {
    for (const max_e_mwh of [2, null]) {
      const { grid, profiles, notes } = open({
        storage: [{ bus: 1, p_mw: 0.4, q_mvar: 0.1, scaling: factor, max_e_mwh, name: "Battery" }],
        controller: states.map((state) => control(table, { element: "storage", ...state })),
      });
      const { networkAt } = runTimeSeries(Network.fromJSON(grid), { profiles });
      const drawn = [0, 1].map((step) => {
        const { loads, batteries } = networkAt(step);
        const { pMw = NaN, qMvar, scaling = 1 }: { pMw?: number | undefined; qMvar: number; scaling?: number } =
          max_e_mwh === null ? loads.get("Battery") : batteries.get("Battery");
        return [pMw * scaling, qMvar * scaling];
      });
      expect(drawn).toEqual(expected.map((values) => values.map((value) => expect.closeTo(value, 12))));
      const what = max_e_mwh === null ? /^storage "Battery": calculated as a load, / : /^storage "Battery": calculated as a battery, which follows the values in the file over time\. /;
      expect(notes[0]).toMatch(what);
    }
  });

  test("each have their own scaling, also if they follow the same values", () => {
    const { grid, profiles } = open({
      storage: [0.5, 0.25, 0.5].map((factor) => ({ bus: 1, p_mw: 0.4, q_mvar: 0, scaling: factor, max_e_mwh: 2 })),
      controller: [control(table, { element: "storage", element_index: [0, 1, 2], profile_name: ["Shop", "Shop", "Shop"] })],
    });
    const { networkAt } = runTimeSeries(Network.fromJSON(grid), { profiles });
    expect([0, 1].map((step) => Array.from(networkAt(step).batteries, ({ pMw }) => pMw))).toEqual([[0.5, 0.25, 0.5], [1, 0.5, 1]]);
    expect(new Set(grid.batteries!.map(({ profile }) => profile)).size).toBe(2);
  });
});

describe("tables of shares, as SimBench saves them", () => {
  const load = [{ bus: 1, p_mw: 1, q_mvar: 0.5, name: "Shop", profile: "G1" }, { bus: 1, p_mw: 2, q_mvar: 0, name: "Mill" }];
  const time = ["01.01.2016 00:00", "01.01.2016 00:15", "01.01.2016 00:30"];
  const shares = { G1_pload: [0.1, 0.2, 0.3], G1_qload: [0.3, 0.2, 0.1] };

  test("the column profile says what follows which of them", () => {
    const { grid, profiles, notes } = open({ load }, { profiles: { load: frame({ time, ...shares }) } });
    expect(grid.loads).toMatchObject([{ name: "Shop", profile: "G1" }, { name: "Mill" }]);
    expect(notes).toEqual(["The file also has values over time, in steps of 15 minutes from 2016-01-01 00:00 on."]);
    const { networkAt, assumptions } = runTimeSeries(Network.fromJSON(grid), { profiles });
    expect(networkAt("2016-01-01 00:30").loads.get("Shop")).toMatchObject({ pMw: 0.3, qMvar: 0.05 });
    expect(assumptions).toEqual(['There are no values for Load "Mill", so the power stays the same all the time.']);
  });

  test("without any values, the names mean nothing", () => {
    const { grid, profiles, notes } = open({ load });
    expect([grid.loads![0].profile, profiles, notes]).toEqual([undefined, [], []]);
  });

  test("times with a gap in the wrong place are refused, but the grid still opens", () => {
    const uneven = ["01.01.2016 00:00", "01.01.2016 00:15", "03.01.2016 00:20"];
    const { grid, profiles, notes } = open({ load }, { profiles: { load: frame({ time: uneven, ...shares }) } });
    expect([grid.loads![0].profile, profiles]).toEqual([undefined, []]);
    expect(notes).toEqual([expect.stringMatching(/^The values over time in the file are left out\. The times in the file are not evenly/)]);
  });
});
