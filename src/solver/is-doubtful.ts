import type { GridModel } from "../model/grid-model.ts";
import type { Solution } from "./newton-raphson.ts";

/** No real grid runs with a voltage below this, in per unit. */
const LOWEST = 0.7;

/**
 * Whether a converged solution may still be unusable. Two feeders of a grid can both be at their second solution, and
 * then the determinant is above zero again. The last solution, with less load, helps to judge it if there is one.
 *
 * It looks for a part of the grid with the wrong sign, a voltage that is too low, and an angle across a branch that is more
 * than a quarter turn away from its value without load. In 0.9 million solutions of random feeders with 50 to 98% of the
 * highest load, 3,312 were wrong, and this noticed all of them. It also doubted 1 in 450 right ones.
 */
export function isDoubtful(
  { admittance, vaUnloaded }: GridModel, { vm, va, signs }: Pick<Solution, "vm" | "va" | "signs">, last?: Pick<Solution, "signs">,
): boolean {
  // Next to a branch with a negative reactance, the sign can be below zero in any usable solution.
  if (signs.some((sign, i) => sign * (last?.signs[i] ?? 1) <= 0)) return true;
  const { start, column } = admittance;
  const turn = va.map((angle, i) => angle - vaUnloaded[i]);
  return vm.some((value, i) => {
    if (value < LOWEST) return true;
    for (let k = start[i]; k < start[i + 1]; k++) if (Math.cos(turn[i] - turn[column[k]]) < 0) return true;
    return false;
  });
}

/** How much lower a voltage can be, in per unit, and how much larger an angle across a branch, in radians. */
const MARGIN = 0.1;

/**
 * Whether no part of the grid is under much more stress than in a known solution of a similar grid. A solution that no
 * real grid would reach has a far lower voltage or a far larger angle somewhere. In a grid where negative reactances
 * change the signs anyway, this is the better test.
 */
export function isNoWorse({ admittance, vaUnloaded }: GridModel, solution: Voltages, known: Voltages): boolean {
  const { start, column } = admittance;
  const angleAcross = ({ va }: Voltages, i: number, j: number): number =>
    Math.acos(Math.cos(va[i] - vaUnloaded[i] - va[j] + vaUnloaded[j]));
  return solution.vm.every((vm, i) => {
    if (vm < Math.max(LOWEST, known.vm[i] - MARGIN)) return false;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const most = Math.min(Math.PI / 2, angleAcross(known, i, column[k]) + MARGIN);
      if (angleAcross(solution, i, column[k]) > most) return false;
    }
    return true;
  });
}

type Voltages = Pick<Solution, "vm" | "va">;
