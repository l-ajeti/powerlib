import { expect, test } from "vitest";
import { type GridInput, Network, runPowerFlow } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { isDoubtful } from "../../src/solver/is-doubtful.ts";
import { solveNewtonRaphson } from "../../src/solver/newton-raphson.ts";
import { raiseLoad } from "../../src/solver/raise-load.ts";

const cable = { rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250 };

/** A shunt that draws far more than the cables can bring, with a power plant next to it. */
const grid = (share: number): GridInput => ({
  buses: ["Grid", "Solar park", "Plant"].map((name) => ({ name, vnKv: 20 })),
  externalGrids: [{ bus: "Grid", vmPu: 1.1 }],
  lines: [
    { ...cable, fromBus: "Grid", toBus: "Solar park", lengthKm: 9.9 },
    { ...cable, fromBus: "Solar park", toBus: "Plant", lengthKm: 8.5 },
  ],
  staticGenerators: [{ bus: "Solar park", pMw: 100 * share, qMvar: -80 * share }],
  generators: [{ bus: "Plant", pMw: 370 * share, vmPu: 1 }],
  shunts: [{ bus: "Plant", pMw: 330 * share, qMvar: 0 }],
});

test("a grid without a solution at part of its load, and too far from the usual start", () => {
  const model = buildGridModel(Network.fromJSON(grid(1)));
  const direct = solveNewtonRaphson(model, 1e-10, 30);
  expect(direct.status === "converged" && !isDoubtful(model, direct)).toBe(false);
  expect(raiseLoad(model, 1e-10, 10).at(-1)!.share).toBe(0);

  // If the shunt grows as well, small steps lead from the grid without load to the solution that a real one reaches.
  let last = solveNewtonRaphson(buildGridModel(Network.fromJSON(grid(0))), 1e-10, 10);
  for (let step = 1; step <= 256; step++) {
    const part = buildGridModel(Network.fromJSON(grid(step / 256)));
    last = solveNewtonRaphson({ ...part, vmStart: last.vm, vaStart: last.va }, 1e-10, 10);
    expect(last.status).toBe("converged");
  }
  const result = runPowerFlow(Network.fromJSON(grid(1)), { checks: false });
  if (!result.converged) throw new Error(result.reason);
  result.buses.forEach(({ id, vmPu, vaDegree }) => {
    expect(vmPu).toBeCloseTo(last.vm[model.nodeOfBus[id]], 8);
    expect(vaDegree).toBeCloseTo((last.va[model.nodeOfBus[id]] * 180) / Math.PI, 6);
  });
});
