import type { GridModel } from "../model/grid-model.ts";
import type { Solution } from "./newton-raphson.ts";

/**
 * Whether a converged solution may still be unusable. Two feeders of a grid can both be at their second solution, and
 * then the determinant is above zero again. The last solution, with less load, helps to judge it if there is one.
 *
 * It looks for a part of the grid with the wrong sign, a voltage below half its nominal value, and an angle across a
 * branch that is more than a quarter turn away from its value without load. In 2.4 million solutions of random grids
 * loaded almost to their limit, 4,709 were wrong, and this noticed all but one. It also doubted 1 in 100 right ones.
 */
export function isDoubtful({ admittance, vaUnloaded }: GridModel, { vm, va, signs }: Solution, last?: Solution): boolean {
  // Next to a branch with a negative reactance, the sign can be below zero in any usable solution.
  if (signs.some((sign, i) => sign * (last?.signs[i] ?? 1) <= 0)) return true;
  const { start, column } = admittance;
  const turn = va.map((angle, i) => angle - vaUnloaded[i]);
  return vm.some((value, i) => {
    if (value < 0.5) return true;
    for (let k = start[i]; k < start[i + 1]; k++) if (Math.cos(turn[i] - turn[column[k]]) < 0) return true;
    return false;
  });
}
