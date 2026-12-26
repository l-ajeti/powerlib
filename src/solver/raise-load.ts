import { solveDense } from "../linalg/dense.ts";
import { fromEntries } from "../linalg/sparse.ts";
import { type GridModel, PQ } from "../model/grid-model.ts";
import { PowerFlowEquations } from "./equations.ts";
import { type Solution, solveNewtonRaphson } from "./newton-raphson.ts";

/** The operating point of a grid with a share of its loads and generation, from 0 to 1. */
export interface OperatingPoint<Found = Solution> {
  readonly share: number;
  readonly solution: Found;
}

/**
 * Follows the operating point from an unloaded grid up to the given load, or as far as the grid can carry it. Returns the
 * points on the way, the highest share last. If the first one has not converged, there is no solution at any share.
 *
 * This takes longer than solving at the full load directly, but it cannot end at a solution that a real grid would
 * never reach.
 */
export function raiseLoad(model: GridModel, tolerance: number, maxIterations: number): OperatingPoint[] {
  const solveAt = (share: number, start: Voltages): OperatingPoint => {
    return { share, solution: solveNewtonRaphson(atShare(model, share, start), tolerance, maxIterations) };
  };
  let highest = solveAt(0, unloadedVoltages(model));
  const path = [highest];
  for (let step = 1; highest.share < 1 && step > highest.share / 100 && step > 1e-8; ) {
    if (highest.solution.status !== "converged") break;
    const next = solveAt(Math.min(1, highest.share + step), highest.solution);
    if (next.solution.status === "converged") path.push((highest = next));
    else step /= 2;
  }
  return path;
}

type Voltages = { readonly vm: Float64Array; readonly va: Float64Array };

/** The grid with a share of its loads and generation, to be solved from these voltages. */
export const atShare = (model: GridModel, share: number, { vm, va }: Voltages): GridModel => ({
  ...model,
  p: model.p.map((value) => value * share),
  q: model.q.map((value) => value * share),
  vmStart: vm,
  vaStart: va,
});

/** The node whose voltage changes fastest while the load grows. That is where the grid gives out first. */
export function weakestNode(model: GridModel, { vm, va }: Voltages): number {
  const equations = new PowerFlowEquations(model);
  equations.evaluate(vm, va);
  const { jacobian, angleIndex, voltageIndex } = equations;
  const growth = new Float64Array(jacobian.size);
  for (let i = 0; i < model.nodeCount; i++) {
    if (angleIndex[i] >= 0) growth[angleIndex[i]] = model.p[i];
    if (voltageIndex[i] >= 0) growth[voltageIndex[i]] = model.q[i];
  }
  const relative = solveDense(jacobian, growth)?.x;
  const change = vm.map((value, i) => (relative && voltageIndex[i] >= 0 ? Math.abs(relative[voltageIndex[i]] * value) : 0));
  return change.indexOf(Math.max(...change));
}

/** Without load the voltages follow directly from the nodes that hold theirs, so no iteration can go astray. */
function unloadedVoltages({ nodeCount, type, admittance, vmStart, vaStart }: GridModel): Voltages {
  const { start, column, g, b } = admittance;
  const index = new Int32Array(nodeCount).fill(-1);
  let size = 0;
  for (let i = 0; i < nodeCount; i++) if (type[i] === PQ) index[i] = 2 * size++;

  // No current flows into any of these nodes. The real and imaginary part of that give two rows per node.
  const entries: Array<[row: number, column: number, value: number]> = [];
  const rhs = new Float64Array(2 * size);
  for (let i = 0; i < nodeCount; i++) {
    const row = index[i];
    if (row < 0) continue;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const j = column[k];
      const col = index[j];
      if (col >= 0) {
        entries.push([row, col, g[k]], [row, col + 1, -b[k]], [row + 1, col, b[k]], [row + 1, col + 1, g[k]]);
      } else {
        const real = vmStart[j] * Math.cos(vaStart[j]);
        const imaginary = vmStart[j] * Math.sin(vaStart[j]);
        rhs[row] -= g[k] * real - b[k] * imaginary;
        rhs[row + 1] -= b[k] * real + g[k] * imaginary;
      }
    }
  }
  const v = solveDense(fromEntries(2 * size, entries), rhs)?.x;
  if (v === undefined) return { vm: vmStart, va: vaStart };
  const at = (i: number): [real: number, imaginary: number] => [v[index[i]], v[index[i] + 1]];
  return {
    vm: vmStart.map((held, i) => (index[i] < 0 ? held : Math.hypot(...at(i)))),
    va: vaStart.map((held, i) => (index[i] < 0 ? held : Math.atan2(at(i)[1], at(i)[0]))),
  };
}
