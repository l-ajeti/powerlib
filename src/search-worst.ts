import type { WorstValues } from "./results/unknown-phases-types.ts";
import { badness, type Kind, KINDS, worse } from "./results/worst-values.ts";
import type { Candidate, MostSteps } from "./worst-steps.ts";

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
  /**
   * Goes on until no other step can be worse, even if its estimate is off by so many times as much as those of the steps before. With
   * 0, it does not expect any surprises.
   */
  readonly moreSurprising: number;
  /** Whether steps that were better than they looked also show how far estimates can be off. */
  readonly bothWays: boolean;
}

/**
 * With limits on the feed-in, or with inverters that hold down the voltage, many steps are nearly equally bad. One at noon can look
 * worse than one at night then, although it is not. With such inverters, estimates are also less exact, and by something else at
 * each level. So each level has candidates of its own.
 */
export function careFor({ hasCurves, hasLimits }: { hasCurves: boolean; hasLimits: boolean }): Care {
  if (hasCurves) {
    const candidates = { most: 300, ofEachSide: 0, ofEachLevel: 50 };
    return { candidates, first: 0, unlike: 0, fewest: 4, moreSurprising: 2.5, bothWays: true };
  }
  if (hasLimits) {
    return { candidates: { most: 1000, ofEachSide: 100 }, first: 8, unlike: 2, fewest: 4, moreSurprising: 2, bothWays: false };
  }
  return { candidates: { most: 100, ofEachSide: 0 }, first: 0, unlike: 0, fewest: 8, moreSurprising: 0, bothWays: false };
}

/**
 * Calculates the candidates that can be the worst ones, until no other looks any worse. Two steps with similar powers have a
 * similar error in their estimates. So each estimate gets corrected by the error at the most similar step that is calculated. How
 * much it can still be off shows at the steps before, which also had an estimate that was corrected like that.
 *
 * If the estimates are from several levels, it begins with three candidates of each: the two worst ones, and the one that has the
 * least in common with those.
 */
export function searchWorst(
  candidates: Record<Kind, readonly Candidate[]>, { first, unlike, fewest, moreSurprising, bothWays }: Care,
  powersAt: (step: number) => Float64Array, calculateAt: (step: number) => WorstValues,
): WorstValues | undefined {
  const calculated = new Map<number, WorstValues>();
  let worst: WorstValues | undefined;
  for (const kind of KINDS) {
    const all = candidates[kind].map(({ step, value, level }) => {
      return { step, value, level, corrected: value, powers: powersAt(step), distance: Infinity };
    });
    const left = new Set(all);
    /** Steps that were not as bad as they looked, or worse: by how much, and how different from the most similar one before. */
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
      const more = badness(kind, exact) - one.corrected;
      const by = bothWays ? Math.abs(more) : more;
      if (moreSurprising > 0 && one.distance < Infinity && by > surpriseAt(one.distance)) surprises.push({ by, distance: one.distance });
      const error = badness(kind, exact) - one.value;
      for (const other of left) {
        const distance = squaredDistance(one.powers, other.powers);
        if (distance > other.distance) continue;
        other.distance = distance;
        other.corrected = other.value + error;
      }
    };
    const length = Math.ceil(all.length / first);
    const known = new Set(all.flatMap(({ step }, i) => (moreSurprising > 0 && calculated.has(step) ? [Math.floor(i / length)] : [])));
    for (const [i, one] of all.entries()) {
      if (calculated.has(one.step) || (first > 0 && i % length === 0 && (i === 0 || !known.has(i / length)))) calculate(one);
    }
    const leastAlike = (some: Iterable<(typeof all)[number]>) => highest(some, ({ distance }) => distance)!.one;
    for (const level of new Set(all.flatMap((one) => one.level ?? []))) {
      const here = all.filter((one) => one.level === level);
      if (left.has(here[0])) calculate(here[0]);
      // Some are known already from other kinds of values.
      for (const [count, choose] of [[2, (some: typeof all) => some[0]], [3, leastAlike]] as const) {
        const others = here.filter((one) => left.has(one));
        if (others.length > 0 && here.length - others.length < count) calculate(choose(others));
      }
    }
    for (let count = 0; count < unlike && left.size > 0; count++) calculate(leastAlike(left));
    const couldBe = ({ corrected, distance }: (typeof all)[number]): number =>
      corrected + (moreSurprising > 0 ? moreSurprising * surpriseAt(distance) - ROUNDING : 0);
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
