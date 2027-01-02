import { expect, test } from "vitest";
import { Network } from "../../src/index.ts";
import { repeatedGrid } from "../../src/moments.ts";

test("it says if voltages were too low for the quick way, because then another start would not help", () => {
  const network = new Network();
  for (const name of ["Village", "Mill"]) network.addBus({ name, vnKv: 0.4 });
  network.addExternalGrid({ bus: "Village" });
  network.addLine({ fromBus: "Village", toBus: "Mill", lengthKm: 0.3, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27 });
  const item = network.loads.get(network.addLoad({ bus: "Mill", pMw: 0.01 }));
  const { solver, solveAt, follow } = repeatedGrid(network, {});
  follow([{ list: "loads", item, column: 0, reactiveColumn: 0, size: "pMw", mwPerValue: 0.01, mvarPerValue: 0, mvarAlways: 0 }]);
  const lowestWith = (value: number): number => {
    // There always is a solution, if only by the careful way.
    expect(solveAt([value], [])).toBeUndefined();
    return Math.min(...solver.vm);
  };
  expect(lowestWith(1)).toBeGreaterThan(0.99);
  expect(solver.isLow).toBe(false);
  expect(lowestWith(50)).toBeLessThan(0.8);
  expect(solver.isLow).toBe(true);
  expect(lowestWith(2)).toBeGreaterThan(0.98);
  expect(solver.isLow).toBe(false);
});
