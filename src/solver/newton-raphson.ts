import { solveDense } from "../linalg/dense.ts";
import { type GridModel, PQ, SLACK } from "../model/grid-model.ts";
import { PowerFlowEquations } from "./equations.ts";

export interface Solution {
  readonly status: "converged" | "max-iterations" | "diverged" | "singular";
  readonly iterations: number;
  /** Largest power mismatch in per unit, and the node where it occurs. */
  readonly mismatch: number;
  readonly worstNode: number;
  /** Voltage magnitude in per unit and angle in radians. */
  readonly vm: Float64Array;
  readonly va: Float64Array;
  /** Power flowing from each node into the branches and shunts, per unit. */
  readonly p: Float64Array;
  readonly q: Float64Array;
}

export function solveNewtonRaphson(model: GridModel, tolerance: number, maxIterations: number): Solution {
  const equations = new PowerFlowEquations(model);
  const vm = model.vmSet.slice();
  const va = new Float64Array(model.nodeCount).fill(model.vaSet[model.type.indexOf(SLACK)]);
  for (let i = 0; i < model.nodeCount; i++) if (model.type[i] === SLACK) va[i] = model.vaSet[i];

  for (let iterations = 0; ; iterations++) {
    equations.evaluate(vm, va);
    const { node: worstNode, mismatch } = equations.worst();
    const finish = (status: Solution["status"]): Solution => ({
      status, iterations, mismatch, worstNode, vm, va, p: equations.p, q: equations.q,
    });
    if (!Number.isFinite(mismatch)) return finish("diverged");
    if (mismatch <= tolerance) return finish("converged");
    if (iterations >= maxIterations) return finish("max-iterations");

    const step = solveDense(equations.jacobian, equations.mismatch);
    if (step === undefined) return finish("singular");
    for (let i = 0; i < model.nodeCount; i++) {
      if (model.type[i] !== SLACK) va[i] += step[equations.angleIndex[i]];
      if (model.type[i] === PQ) vm[i] *= 1 + step[equations.voltageIndex[i]];
    }
  }
}
