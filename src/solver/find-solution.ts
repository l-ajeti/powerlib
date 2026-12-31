import type { GridModel } from "../model/grid-model.ts";
import { isDoubtful } from "./is-doubtful.ts";
import { type Solution, solveNewtonRaphson } from "./newton-raphson.ts";
import { type OperatingPoint, raiseLoad } from "./raise-load.ts";
import { applyLimits, hasLimits, highestWithLimits, type LimitedSolution, settle } from "./reactive-limits.ts";
import { solveCarefully } from "./solve-carefully.ts";

/** What is known about a grid without a solution at its full load. */
export interface NoSolution {
  /** The highest share of the load that the grid can carry. */
  readonly top: OperatingPoint<LimitedSolution>;
  /** The same if generators hold their voltage at any cost. */
  readonly shareWithoutLimits: number;
}

/**
 * Finds the solution that a real grid would run at. It tries the fast ways first, and then follows the grid from no load up
 * to its full load.
 */
export function findSolution(
  model: GridModel, tolerance: number, maxIterations: number,
): { readonly solution: LimitedSolution } | NoSolution {
  const limited = (free: Solution): LimitedSolution => applyLimits(model, free, tolerance, maxIterations);
  /** Whether a real grid could run like that. */
  const isUsable = (solution: LimitedSolution): boolean => solution.status === "converged" && !isDoubtful(model, solution);
  const free = solveNewtonRaphson(model, tolerance, maxIterations);
  const direct = limited(free);
  if (isUsable(direct)) return { solution: direct };
  if (hasLimits(model)) {
    // Generators that stop at their limits from the first step on can lead to a solution that is hard to reach otherwise.
    const { vmStart: vm, vaStart: va, nodeCount } = model;
    const solution = settle(model, { vm, va, limit: new Int8Array(nodeCount), iterations: 0 }, tolerance, maxIterations, 20);
    if (isUsable(solution) && highest(solution) < HIGH_PU) return { solution };
  }

  const mostIterations = Math.min(maxIterations, 10);
  const path = raiseLoad(model, tolerance, mostIterations);
  if (path.at(-1)!.share < 1) {
    const careful = limited(solveCarefully(model, tolerance, maxIterations));
    if (isUsable(careful)) return { solution: careful };
  }
  const { share, solution } = path.at(-1)!;
  const isSame = share === 1 && free.status === "converged" && isClose(free.vm, solution.vm) && isClose(free.va, solution.va);
  const top = highestWithLimits(model, path, tolerance, mostIterations, isSame ? direct : undefined);
  if (top.share === 1 && top.solution.status === "converged") return { solution: top.solution };
  return { top, shareWithoutLimits: share };
}

const isClose = (a: Float64Array, b: Float64Array): boolean => a.every((value, i) => Math.abs(value - b[i]) < 1e-6);

/**
 * No real grid runs above this voltage, in per unit. With all generators at their lower limits, the equations can still
 * have a solution up there, next to a normal one.
 */
export const HIGH_PU = 1.2;
export const highest = ({ vm }: Pick<Solution, "vm">): number => vm.reduce((most, value) => Math.max(most, value), 0);
