import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { runPowerFlow, type TransformerModel } from "../../src/index.ts";
import { buildNetwork, type GridFile, readGrid, worstDeviations } from "./grid-file.ts";

/** What power-grid-model calculates for the same grids. tools/reference/independent.py says how. */
const file = new URL("./power-grid-model.json", import.meta.url);
const results = Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, GridFile["expected"]>);

test.each(results)("%s: the results match power-grid-model", (title, expected) => {
  const [name, transformerModel] = title.split(" ") as [string, TransformerModel];
  const result = runPowerFlow(buildNetwork(readGrid(name)).network, { transformerModel });
  if (!result.converged) throw new Error(result.reason);
  const deviations = worstDeviations({ name, expected }, result);
  expect(deviations.length).toBeGreaterThanOrEqual(10);
  expect(deviations.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  expect(result.buses.map(({ energised }) => energised)).toEqual(expected.buses.map(({ vmPu }) => vmPu !== null));
});
