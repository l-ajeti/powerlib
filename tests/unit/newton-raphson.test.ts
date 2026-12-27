import { expect, test } from "vitest";
import { Network } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { PowerFlowEquations } from "../../src/solver/equations.ts";
import { solveNewtonRaphson } from "../../src/solver/newton-raphson.ts";

// -1 pu at 0 degrees is the same voltage as 1 pu at 180 degrees, and the iteration can end on either form.
test.each([0.1, 4])("reports positive voltages within 180 degrees, wherever it starts (%d MW load)", (pMw) => {
  const net = new Network();
  const from = net.addBus({ vnKv: 20 });
  const to = net.addBus({ vnKv: 20 });
  net.addExternalGrid({ bus: from });
  net.addLine({ fromBus: from, toBus: to, lengthKm: 6, rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250 });
  net.addLoad({ bus: to, pMw, qMvar: 0.3 * pMw });

  for (let start = 0.02; start < 3; start += 0.02) {
    const model = buildGridModel(net);
    model.vmStart[to] = start;
    const { status, vm, va } = solveNewtonRaphson(model, 1e-8, 30);
    if (Math.abs(start - 0.5) < 0.01) {
      // Halfway between the two solutions, the first step goes so far astray that the solver gives up.
      expect(status).toBe("diverged");
      continue;
    }
    // From a bad start the iteration can end at the second solution, near 0 pu. The status has to say so.
    expect(status).toBe(vm[to] > 0.5 ? "converged" : "unusable");
    expect(vm[to]).toBeGreaterThan(0);
    expect(Math.abs(va[to])).toBeLessThanOrEqual(Math.PI);

    // The reported voltages still have to solve the equations.
    const equations = new PowerFlowEquations(model);
    equations.evaluate(vm, va);
    expect(equations.worst().mismatch).toBeLessThan(1e-6);
  }
});
