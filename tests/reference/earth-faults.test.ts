import { describe, expect, test } from "vitest";
import { type Network, runShortCircuit } from "../../src/index.ts";
import { type GridFile, readGrid } from "./grid-file.ts";
import { type AddedData, read, readRandomGrids, withData, withoutInverters } from "./short-circuit-data.ts";

/** What tools/reference/earth_faults.py adds to a grid with data for short circuits, and what pandapower calculates for it. */
interface EarthFaults {
  data: AddedData;
  runs: Run[];
  /** Positions of buses that are not compared. */
  left_out: number[];
}
interface Run {
  case: "max" | "min";
  lv_tol_percent: 6 | 10;
  /** Null where nothing feeds a fault, and 0 where nothing leads to earth. */
  ikss_ka: Array<number | null>;
  rk0_ohm: Array<number | null>;
  xk0_ohm: Array<number | null>;
}

/** What tools/reference/independent_earth_faults.py makes: other transformers for the known grids, and the currents in kA. */
interface Independent {
  transformers: AddedData[string];
  runs: Array<Pick<Run, "case" | "lv_tol_percent"> & Record<"one_line" | "two_lines" | "two_lines_in_earth", Array<number | null>>>;
}

/** The currents in kA if one phase touches the earth in its power flow, with and without the solar plants of a 20 kV grid. */
type NextToSolarPlants = Pick<Independent, "transformers"> & Record<"with" | "without", Array<number | null>>;

type Files = Record<string, { data: AddedData }>;
const randomGrids = readRandomGrids();
const ALLOWED = 1e-9;
const CASES: Array<[string, string, string, (name: string) => GridFile]> = [
  ["known", "earth-faults.json", "short-circuits.json", readGrid],
  ["random", "random-earth-faults.json", "random-short-circuits.json", (name) => randomGrids.get(name)!],
];

/** With onlyUnearthed, it leaves out the buses where a fault to earth is a short circuit. */
function expectSameCurrents(
  network: Network, { case: extreme, lv_tol_percent: lvTolPercent, ...expected }: Run, leftOut: number[], onlyUnearthed = false,
) {
  const { buses, missing, assumptions } = runShortCircuit(network, { fault: "1ph", case: extreme, lvTolPercent });
  // The made-up data is complete. Only star points without an impedance have nothing that says so.
  expect([missing, assumptions.filter((text) => !/star point|K_T/.test(text))]).toEqual([[], []]);
  let compared = 0;
  buses.forEach(({ energised, ikssKa, rk0Ohm, xk0Ohm, isUnearthed }, i) => {
    const ikss = expected.ikss_ka[i];
    expect(energised, `bus ${i}`).toBe(ikss !== null);
    if (ikss === null || leftOut.includes(i) || (onlyUnearthed && !isUnearthed)) return;
    if (ikss === 0) {
      expect([ikssKa, rk0Ohm, xk0Ohm], `bus ${i}`).toEqual([0, Infinity, Infinity]);
      return;
    }
    const [r0, x0] = [expected.rk0_ohm[i]!, expected.xk0_ohm[i]!];
    expect(Math.abs(ikssKa / ikss - 1), `ikssKa at bus ${i}`).toBeLessThan(ALLOWED);
    expect(Math.hypot(rk0Ohm! - r0, xk0Ohm! - x0) / Math.hypot(r0, x0), `impedance at bus ${i}`).toBeLessThan(ALLOWED);
    compared++;
  });
  return compared;
}

for (const [kind, file, sources, gridOf] of CASES) {
  const added = read<Files>(sources);
  const found = Object.entries(read<Record<string, EarthFaults>>(file));

  test.each(found)("%s: faults to earth match pandapower", (name, { data, runs, left_out }) => {
    const network = withData(gridOf(name), added[name].data, data);
    // They are out of service in pandapower, which makes no difference where no star point is earthed.
    for (const run of runs) expectSameCurrents(network, run, left_out, true);
    withoutInverters(network);
    for (const run of runs) expectSameCurrents(network, run, left_out);
  });

  test(`the ${kind} grids have many faults to earth`, () => {
    const currents = found.flatMap(([, { runs, left_out }]) =>
      runs.flatMap(({ ikss_ka }) => ikss_ka.filter((ka, i) => ka !== null && ka > 0 && !left_out.includes(i))),
    );
    expect(currents.length).toBeGreaterThan(kind === "known" ? 1500 : 1000);
  });
}

describe("power-grid-model", () => {
  const [sources, others] = [read<Files>("short-circuits.json"), read<Files>("earth-faults.json")];
  const found = Object.entries(read<Record<string, Independent>>("power-grid-model-earth-faults.json"));

  test.each(found)("%s: faults to earth match", (name, { transformers, runs }) => {
    const { transformers: _, ...data } = others[name].data;
    const network = withoutInverters(withData(readGrid(name), sources[name].data, data, { transformers }));
    const leftOut = (others[name] as unknown as EarthFaults).left_out;
    let compared = 0;
    const compare = (what: string, ours: ReadonlyArray<number | undefined>, theirs: ReadonlyArray<number | null>) =>
      theirs.forEach((ka, i) => {
        // It lets a tiny current through where a winding should not let any in.
        if (ka === null || leftOut.includes(i) || Math.max(ka, ours[i]!) < 1e-3) return;
        expect(Math.abs(ours[i]! / ka - 1), `${what} at bus ${i}`).toBeLessThan(1e-4);
        compared++;
      });
    for (const { case: extreme, lv_tol_percent: lvTolPercent, ...expected } of runs) {
      const one = runShortCircuit(network, { fault: "1ph", case: extreme, lvTolPercent });
      const two = runShortCircuit(network, { fault: "2ph-earth", case: extreme, lvTolPercent });
      expect([one.missing, two.missing]).toEqual([[], []]);
      compare("one line", one.buses.map(({ ikssKa }) => ikssKa), expected.one_line);
      compare("two lines", two.buses.map(({ ikssKa }) => ikssKa), expected.two_lines);
      compare("two lines, in the earth", two.buses.map(({ ikEarthKa }) => ikEarthKa), expected.two_lines_in_earth);
    }
    expect(compared).toBeGreaterThan(0);
  });

  // Its short circuits leave out inverters, so this is an ordinary power flow. No star point is earthed there.
  test.each(["with", "without"] as const)("one phase at earth has the same current %s solar plants nearby", (plants) => {
    const { transformers, ...expected } = read<NextToSolarPlants>("power-grid-model-solar-plants.json");
    const { motors: _, ...usual } = sources.mv_oberrhein.data;
    const network = withData(readGrid("mv_oberrhein"), usual, { ...others.mv_oberrhein.data, transformers });
    if (plants === "without") withoutInverters(network);
    const { buses } = runShortCircuit(network, { fault: "1ph" });
    const ratios = expected[plants].flatMap((ka, i) => (ka === null ? [] : [buses[i].ikssKa / ka]));
    expect(ratios).toHaveLength(177);
    for (const ratio of ratios) expect(Math.abs(ratio - 1)).toBeLessThan(1e-3);
  });
});
