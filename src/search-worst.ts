import type { WorstValues } from "./results/unknown-phases-types.ts";
import { badness, type Kind, KINDS, worse } from "./results/worst-values.ts";
import type { Candidate } from "./worst-steps.ts";

/** For each kind of value, at least this many steps get calculated. */
const FEWEST_STEPS = 8;
/** If the estimates are rough, this many more get calculated first, spread evenly from the worst candidate to the best one. */
const MORE_STEPS = 30;

/**
 * Calculates the candidates that can be the worst ones, until no other looks any worse. Two steps with similar powers have a
 * similar error in their estimates. So each estimate gets corrected by the error at the most similar step that is calculated.
 */
export function searchWorst(
  candidates: Record<Kind, readonly Candidate[]>, isRough: boolean, powersAt: (step: number) => Float64Array,
  calculateAt: (step: number) => WorstValues,
): WorstValues | undefined {
  const calculated = new Map<number, WorstValues>();
  let worst: WorstValues | undefined;
  for (const kind of KINDS) {
    const all = candidates[kind].map(({ step, value }) => {
      return { step, value, corrected: value, powers: powersAt(step), distance: Infinity };
    });
    const left = new Set(all);
    const calculate = (one: (typeof all)[number]): void => {
      const exact = calculated.get(one.step) ?? calculateAt(one.step);
      calculated.set(one.step, exact);
      left.delete(one);
      worst = worst === undefined ? exact : worse(worst, exact);
      const error = badness(kind, exact) - one.value;
      for (const other of left) {
        const distance = squaredDistance(one.powers, other.powers);
        if (distance > other.distance) continue;
        other.distance = distance;
        other.corrected = other.value + error;
      }
    };
    const apart = Math.ceil(all.length / MORE_STEPS);
    for (const [i, one] of all.entries()) if (calculated.has(one.step) || (isRough && i % apart === 0)) calculate(one);
    for (let count = 0; worst?.converged !== false; count++) {
      let next: (typeof all)[number] | undefined;
      for (const one of left) if (next === undefined || one.corrected > next.corrected) next = one;
      if (next === undefined || (count >= FEWEST_STEPS && next.corrected <= badness(kind, worst!))) break;
      calculate(next);
    }
    if (worst?.converged === false) break;
  }
  return worst;
}

function squaredDistance(one: Float64Array, other: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < one.length; i++) sum += (one[i] - other[i]) ** 2;
  return sum;
}
