import { expect, test } from "vitest";
import { type Network, type PowerFlowOptions, runPowerFlow, type TransformerModel } from "../../src/index.ts";
import { buildNetwork, type GridFile, readGrid, worstDeviations } from "./grid-file.ts";
import { type AddedData, read, readRandomGrids, withData } from "./short-circuit-data.ts";

/** Random grids with loads whose power depends on the voltage. Written by tools/reference/more_equipment.py. */
interface Case {
  grid: string;
  data: AddedData;
  expected: { vmPu: Array<number | null>; vaDegree: Array<number | null>; loads: Array<{ id: number; pMw?: number; qMvar?: number }> };
}
const random = read<Case[]>("random-loads.json");
const grids = readRandomGrids();

/** Other grids, also with several of these loads at a bus, from power-grid-model. Written by tools/reference/independent.py. */
const independent = Object.entries(
  read<Record<string, { loads: unknown; expected: GridFile["expected"] }>>("power-grid-model-loads.json"),
);

function compare(name: string, network: Network, options: PowerFlowOptions, expected: GridFile["expected"]): void {
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  const deviations = worstDeviations({ name, expected }, result);
  expect(deviations.length).toBeGreaterThanOrEqual(2);
  expect(deviations.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  expect(result.buses.map(({ energised }) => energised)).toEqual(expected.buses.map(({ vmPu }) => vmPu !== null));
}

test.each(random)("$grid: loads that depend on the voltage match pandapower", ({ grid, data, expected }) => {
  const file = grids.get(grid)!;
  const { network, options } = buildNetwork(file);
  const { vmPu, vaDegree, loads } = expected;
  compare(grid, withData(file, data), options, {
    buses: vmPu.map((vm, id) => ({ id, vmPu: vm, vaDegree: vaDegree[id] })),
    loads: [...network.loads].map(({ id }) => ({ id, ...loads.find((load) => load.id === id) })),
  });
});

test.each(independent)("%s: loads that depend on the voltage match power-grid-model", (title, { loads, expected }) => {
  const [name, transformerModel] = title.split(" ") as [string, TransformerModel];
  compare(name, buildNetwork({ ...readGrid(name), loads }).network, { transformerModel }, expected);
});

test("many of these loads draw at least 1% more or less than at 1 pu", () => {
  const changes = random.flatMap(({ grid, expected: { loads } }) => {
    const given = grids.get(grid)!.loads as Array<{ id: number; pMw: number; scaling?: number }>;
    return loads.flatMap(({ id, pMw }) => {
      const load = given.find((other) => other.id === id)!;
      return pMw === undefined ? [] : [Math.abs(pMw / (load.pMw * (load.scaling ?? 1)) - 1)];
    });
  });
  expect(changes.length).toBeGreaterThan(500);
  expect(changes.filter((change) => change > 0.01).length / changes.length).toBeGreaterThan(0.3);
});
