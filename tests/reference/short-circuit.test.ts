import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type MotorInput, type Network, runShortCircuit, type ShortCircuitBusResult } from "../../src/index.ts";
import { buildNetwork, type GridFile, readGrid } from "./grid-file.ts";

/** What tools/reference/short_circuits.py adds to a grid, and what pandapower calculates for it. */
interface ShortCircuits {
  data: Record<string, Array<{ id: number } & Record<string, unknown>>>;
  runs: Run[];
}
interface Run {
  fault: "3ph" | "2ph";
  case: "max" | "min";
  tk_s: number;
  lv_tol_percent: 6 | 10;
  ikss_ka: Array<number | null>;
  ip_ka: Array<number | null>;
  ith_ka: Array<number | null>;
  rk_ohm: Array<number | null>;
  xk_ohm: Array<number | null>;
}

const read = <T>(file: string): T => JSON.parse(readFileSync(new URL(`./${file}`, import.meta.url), "utf8")) as T;
const known = Object.entries(read<Record<string, ShortCircuits>>("short-circuits.json"));
const random = Object.entries(read<Record<string, ShortCircuits>>("random-short-circuits.json"));
/** ikssKa of the known grids from power-grid-model. tools/reference/independent_short_circuits.py says how. */
const independent = Object.entries(read<Record<string, Array<Array<number | null>>>>("power-grid-model-short-circuits.json"));
const randomGrids = new Map(read<GridFile[]>("random.json").map((grid) => [grid.name, grid]));

function withData(file: GridFile, { motors = [], ...data }: ShortCircuits["data"]): Network {
  const { network, idsOf } = buildNetwork(file);
  for (const [list, rows] of Object.entries(data)) {
    for (const { id, ...values } of rows) {
      const trafo = values.powerStationTrafo;
      const input = trafo === undefined ? values : { ...values, powerStationTrafo: idsOf.transformers.get(trafo as number) };
      network[list as "lines"].update(idsOf[list].get(id) as never, input);
    }
  }
  for (const { id, ...motor } of motors) {
    network.addMotor({ ...motor, bus: idsOf.buses.get(motor.bus as number) } as unknown as MotorInput);
  }
  return network;
}

/** The largest relative differences between powerlib and the expected results. */
function differences(network: Network, { fault, case: extreme, tk_s: tkS, lv_tol_percent: lvTolPercent, ...expected }: Run) {
  const { buses } = runShortCircuit(network, { fault, case: extreme, tkS, lvTolPercent });
  expect(buses.map(({ energised }) => energised)).toEqual(expected.ikss_ka.map((value) => value !== null));
  const largest = (field: keyof ShortCircuitBusResult, values: Array<number | null>, sizes = values): number =>
    Math.max(0, ...buses.map((bus, i) => (values[i] === null ? 0 : Math.abs((bus[field] as number) - values[i]) / sizes[i]!)));
  const impedances = expected.rk_ohm.map((r, i) => (r === null ? null : Math.hypot(r, expected.xk_ohm[i]!)));
  return {
    ikssKa: largest("ikssKa", expected.ikss_ka),
    ipKa: largest("ipKa", expected.ip_ka),
    ithKa: largest("ithKa", expected.ith_ka),
    rkOhm: largest("rkOhm", expected.rk_ohm, impedances),
    xkOhm: largest("xkOhm", expected.xk_ohm, impedances),
  };
}

/** pandapower's results have twelve digits, and its data for random grids has ten. */
const ALLOWED = 1e-9;
const tooLarge = (largest: Record<string, number>) => Object.entries(largest).filter(([, error]) => !(error <= ALLOWED));

test.each(known)("%s: short circuits match pandapower", (name, { data, runs }) => {
  const network = withData(readGrid(name), data);
  for (const run of runs) expect(tooLarge(differences(network, run))).toEqual([]);
});

test.each(random)("%s: short circuits match pandapower", (name, { data, runs }) => {
  const network = withData(randomGrids.get(name)!, data);
  for (const run of runs) expect(tooLarge(differences(network, run))).toEqual([]);
});

test.each(independent)("%s: short circuits match power-grid-model", (name, expected) => {
  const { data, runs } = known.find(([other]) => other === name)![1];
  const network = withData(readGrid(name), data);
  // It leaves out inverters.
  for (const { id } of network.staticGenerators) network.staticGenerators.update(id, { inService: false });
  runs.forEach((run, i) => {
    const { ikssKa } = differences(network, { ...run, ikss_ka: expected[i] });
    expect(ikssKa).toBeLessThan(ALLOWED);
  });
});
