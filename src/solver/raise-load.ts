import { solveDense } from "../linalg/dense.ts";
import { fromEntries } from "../linalg/sparse.ts";
import { type GridModel, PQ } from "../model/grid-model.ts";
import { type Solution, solveNewtonRaphson } from "./newton-raphson.ts";

export interface RaisedLoad {
  /** How much of all loads and generation the grid can carry, from 0 to 1. */
  readonly share: number;
  /** The operating point at that share. It has not converged if there is no solution even without load. */
  readonly solution: Solution;
  /** The operating point without any load or generation. */
  readonly unloaded: Solution;
}

/**
 * Follows the operating point from an unloaded grid up to the given load, or as far as the grid can carry it.
 *
 * This takes longer than solving at the full load directly, but it cannot end at a solution that a real grid would
 * never reach.
 */
export function raiseLoad(model: GridModel, tolerance: number, maxIterations: number): RaisedLoad {
  const solveAt = (share: number, from: Voltages): Solution => {
    const [p, q] = [model.p, model.q].map((power) => power.map((value) => value * share));
    return solveNewtonRaphson({ ...model, p, q, vmStart: from.vm, vaStart: from.va }, tolerance, maxIterations);
  };
  const unloaded = solveAt(0, unloadedVoltages(model));
  if (unloaded.status !== "converged") return { share: 0, solution: unloaded, unloaded };

  let share = 0;
  let solution = unloaded;
  for (let step = 1; share < 1 && step > share / 100 && step > 1e-5; ) {
    const target = Math.min(1, share + step);
    const next = solveAt(target, solution);
    if (next.status === "converged") [share, solution] = [target, next];
    else step /= 2;
  }
  return { share, solution, unloaded };
}

type Voltages = { readonly vm: Float64Array; readonly va: Float64Array };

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
