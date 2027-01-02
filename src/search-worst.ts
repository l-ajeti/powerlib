import type { WorstValues } from "./results/unknown-phases-types.ts";
import { badness, type Kind, KINDS, worse } from "./results/worst-values.ts";
import type { Candidate, MostSteps } from "./worst-steps.ts";

/** Steps can be this many times as surprising as those before them. */
const MORE_SURPRISING = 2;
/** Less than this is only rounding, such as the unbalance if everything is spread evenly. */
const ROUNDING = 1e-7;

/** How closely to look for the worst step, for each kind of value. */
export interface Care {
  /** How many steps are worth a look. */
  readonly candidates: MostSteps;
  /** They get divided into so many parts, from the worst one to the best one. One step of each part gets calculated first. */
  readonly first: number;
  /** Then this many that have the least in common with all before, such as nights if those were days. */
  readonly unlike: number;
  /** After that, at least this many get calculated. */
  readonly fewest: number;
  /** Goes on until no other step can be worse, even if its estimate is off by more than those of the steps before. */
  readonly expectsSurprises: boolean;
}

/**
 * Estimates are rough if inverters go by the voltage, because they leave that out. With limits on the feed-in, they are as good as
 * without. But then, many steps are nearly equally bad, and one at noon can look worse than one at night, although it is not.
 */
export function careFor({ hasCurves, hasLimits }: { hasCurves: boolean; hasLimits: boolean }): Care {
  const first = hasCurves ? 30 : 0;
  return hasLimits
    ? { candidates: { most: 1000, ofEachSide: 100 }, first: Math.max(first, 8), unlike: 2, fewest: 4, expectsSurprises: true }
    : { candidates: { most: hasCurves ? 300 : 100, ofEachSide: 0 }, first, unlike: 0, fewest: 8, expectsSurprises: false };
}

/**
 * Calculates the candidates that can be the worst ones, until no other looks any worse. Two steps with similar powers have a
 * similar error in their estimates. So each estimate gets corrected by the error at the most similar step that is calculated. How
 * much it can still be off shows at the steps before, which also had an estimate that was corrected like that.
 */
export function searchWorst(
  candidates: Record<Kind, readonly Candidate[]>, { first, unlike, fewest, expectsSurprises }: Care,
  powersAt: (step: number) => Float64Array, calculateAt: (step: number) => WorstValues,
): WorstValues | undefined {
  const calculated = new Map<number, WorstValues>();
  let worst: WorstValues | undefined;
  for (const kind of KINDS) {
    const all = candidates[kind].map(({ step, value }) => {
      return { step, value, corrected: value, powers: powersAt(step), distance: Infinity };
    });
    const left = new Set(all);
    /** Steps that were worse than they looked: by how much, and how different they were from the most similar one before. */
    const surprises: Array<{ readonly by: number; readonly distance: number }> = [];
    /** How much worse a step can be. The more similar it is to one that is calculated, the less. */
    const surpriseAt = (distance: number): number => {
      let most = 0;
      for (const one of surprises) most = Math.max(most, distance < one.distance ? one.by * Math.sqrt(distance / one.distance) : one.by);
      return most;
    };
    const calculate = (one: (typeof all)[number]): void => {
      const exact = calculated.get(one.step) ?? calculateAt(one.step);
      calculated.set(one.step, exact);
      left.delete(one);
      worst = worst === undefined ? exact : worse(worst, exact);
      const by = badness(kind, exact) - one.corrected;
      if (expectsSurprises && one.distance < Infinity && by > surpriseAt(one.distance)) surprises.push({ by, distance: one.distance });
      const error = badness(kind, exact) - one.value;
      for (const other of left) {
        const distance = squaredDistance(one.powers, other.powers);
        if (distance > other.distance) continue;
        other.distance = distance;
        other.corrected = other.value + error;
      }
    };
    const length = Math.ceil(all.length / first);
    const known = new Set(all.flatMap(({ step }, i) => (expectsSurprises && calculated.has(step) ? [Math.floor(i / length)] : [])));
    for (const [i, one] of all.entries()) {
      if (calculated.has(one.step) || (first > 0 && i % length === 0 && (i === 0 || !known.has(i / length)))) calculate(one);
    }
    for (let count = 0; count < unlike && left.size > 0; count++) calculate(highest(left, ({ distance }) => distance)!.one);
    const couldBe = ({ corrected, distance }: (typeof all)[number]): number =>
      corrected + (expectsSurprises ? MORE_SURPRISING * surpriseAt(distance) - ROUNDING : 0);
    for (let count = 0; worst?.converged !== false; count++) {
      const next = highest(left, couldBe);
      if (next === undefined || (count >= fewest && next.value <= badness(kind, worst!))) break;
      calculate(next.one);
    }
    if (worst?.converged === false) break;
  }
  return worst;
}

/** The first one with the highest value. */
function highest<One>(all: Iterable<One>, valueOf: (one: One) => number): { one: One; value: number } | undefined {
  let found: { one: One; value: number } | undefined;
  for (const one of all) {
    const value = valueOf(one);
    if (found === undefined || value > found.value) found = { one, value };
  }
  return found;
}

function squaredDistance(one: Float64Array, other: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < one.length; i++) sum += (one[i] - other[i]) ** 2;
  return sum;
}
