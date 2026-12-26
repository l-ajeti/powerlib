import { describe, expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { buildNetwork, readGrid, worstDeviations } from "./grid-file.ts";
import { READY } from "./ready.ts";

describe.each(READY)("%s", (name) => {
  const file = readGrid(name);

  test("the admittance matrix matches pandapower", () => {
    const { network, busOf, options } = buildNetwork(file);
    const { admittance, nodeOfBus } = buildGridModel(network, options.transformerModel);
    const theirs = file.admittance!;
    const nodes = theirs.buses.map(([bus]) => nodeOfBus[busOf.get(bus)!]);
    const ours = new Map<string, [number, number]>();
    for (let i = 0; i < admittance.size; i++) {
      for (let k = admittance.start[i]; k < admittance.start[i + 1]; k++) {
        ours.set(`${i},${admittance.column[k]}`, [admittance.g[k], admittance.b[k]]);
      }
    }
    expect(admittance.size).toBe(theirs.buses.length);
    let largest = 0;
    theirs.row.forEach((row, k) => {
      const key = `${nodes[row]},${nodes[theirs.col[k]]}`;
      const [g, b] = ours.get(key) ?? [0, 0];
      const size = Math.hypot(theirs.g[k], theirs.b[k]);
      largest = Math.max(largest, Math.hypot(g - theirs.g[k], b - theirs.b[k]) / size);
      ours.delete(key);
    });
    const leftOver = [...ours.values()].filter(([g, b]) => Math.hypot(g, b) > 1e-9);
    expect(largest).toBeLessThan(1e-9);
    expect(leftOver).toEqual([]);
  });

  test("the results match pandapower", () => {
    const { network, options } = buildNetwork(file);
    const result = runPowerFlow(network, options);
    if (!result.converged) throw new Error(result.reason);
    const deviations = worstDeviations(file, result);
    expect(deviations.length).toBeGreaterThanOrEqual(12);
    expect(deviations.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
    expect(result.buses.map(({ energised }) => energised)).toEqual(file.expected.buses.map(({ vmPu }) => vmPu !== null));
  });
});
