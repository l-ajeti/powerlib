import { solveSparse } from "../linalg/solve-sparse.ts";
import { type GridModel, PQ, SLACK } from "../model/grid-model.ts";
import { withoutLeap } from "../model/q-curve.ts";
import { PowerFlowEquations } from "./equations.ts";

export interface Solution {
  /**
   * Unusable means that the equations are solved, but not in a way that a real grid can run. They have a second solution
   * with lower voltages, where more load would raise the voltage. The determinant of the Jacobian is below zero there,
   * and passes zero at the highest load that the grid can carry.
   */
  readonly status: "converged" | "unusable" | "max-iterations" | "diverged" | "singular";
  /**
   * The sign of the determinant for each node together with all nodes before it in the elimination order. 0 is unknown.
   * Nodes with a fixed voltage have 1.
   */
  readonly signs: Int8Array;
  readonly iterations: number;
  /** Largest power mismatch in per unit, and the node where it occurs. */
  readonly mismatch: number;
  readonly worstNode: number;
  /** Voltage magnitude in per unit, never negative, and angle in radians, from -pi to pi. */
  readonly vm: Float64Array;
  readonly va: Float64Array;
  /** Power flowing from each node into the branches and shunts, per unit. */
  readonly p: Float64Array;
  readonly q: Float64Array;
}

/**
 * How far the mismatch may rise above its lowest value so far. In thousands of runs that ended at a solution it never rose
 * more than 30 times. Runs that go astray soon pass a million, and each of their steps takes longer.
 */
const LARGEST_RISE = 1000;

/** Without a largest step, each one goes as far as it should if the equations were linear. */
export function solveNewtonRaphson(
  model: GridModel, tolerance: number, maxIterations: number, largestStep = Infinity,
): Solution {
  const equations = new PowerFlowEquations(model);
  const vm = model.vmStart.slice();
  const va = model.vaStart.slice();
  const signs = new Int8Array(model.nodeCount).fill(1);
  let isUsable = true;
  let lowest = Infinity;

  for (let iterations = 0; ; iterations++) {
    equations.evaluate(vm, va);
    const { node: worstNode, mismatch } = equations.worst();
    const finish = (status: Solution["status"]): Solution => {
      makeStandard(vm, va);
      return { status, signs, iterations, mismatch, worstNode, vm, va, p: equations.p, q: equations.q };
    };
    if (!Number.isFinite(mismatch) || mismatch > LARGEST_RISE * lowest) return finish("diverged");
    lowest = Math.min(lowest, mismatch);
    // Each step also shows whether the solution is usable, so there is always at least one.
    if (iterations > 0 && equations.isBalanced(tolerance)) return finish(isUsable ? "converged" : "unusable");
    if (iterations >= maxIterations) return finish("max-iterations");

    const solved = solveSparse(equations.jacobian, equations.mismatch);
    if (solved === undefined) return finish("singular");
    const { x: step } = solved;
    isUsable = !(solved.signs[step.length - 1] < 0);
    const part = Math.min(1, largestStep / step.reduce((largest, change) => Math.max(largest, Math.abs(change)), 0));
    for (let i = 0; i < model.nodeCount; i++) {
      if (model.type[i] === SLACK) continue;
      va[i] += part * step[equations.angleIndex[i]];
      if (model.type[i] === PQ) {
        const next = vm[i] * (1 + part * step[equations.voltageIndex[i]]);
        const stop = withoutLeap(model.inverters[i], vm[i], next);
        // Next to nodes that do not stop, that can raise the mismatch a lot for a while.
        if (stop !== next) lowest = Infinity;
        vm[i] = stop;
      }
      signs[i] = solved.signs[Math.max(equations.angleIndex[i], equations.voltageIndex[i])];
    }
  }
}

/** A step can carry a magnitude below zero or an angle past half a turn. This writes the same voltages the usual way. */
export function makeStandard(vm: Float64Array, va: Float64Array): void {
  for (let i = 0; i < vm.length; i++) {
    if (vm[i] < 0) {
      vm[i] = -vm[i];
      va[i] += Math.PI;
    }
    if (Math.abs(va[i]) > Math.PI) va[i] -= 2 * Math.PI * Math.round(va[i] / (2 * Math.PI));
  }
}
