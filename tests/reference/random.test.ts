import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildNetwork, type GridFile, worstDeviations } from "./grid-file.ts";

/** Random grids with every kind of equipment, solved by pandapower. Written by tools/reference/random_grids.py. */
const file = new URL("./random.json", import.meta.url);
const grids = JSON.parse(readFileSync(file, "utf8")) as GridFile[];

test.each(grids)("$name matches pandapower", (grid) => {
  const { network, options } = buildNetwork(grid);
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  expect(worstDeviations(grid, result).filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  expect(result.buses.map(({ energised }) => energised)).toEqual(grid.expected.buses.map(({ vmPu }) => vmPu !== null));
});
