import { type GridModel, knownQ, PQ, PV } from "../model/grid-model.ts";
import { type Solution, solveNewtonRaphson } from "./newton-raphson.ts";
import { atShare, isNext, type OperatingPoint, raiseLoad } from "./raise-load.ts";

export interface LimitedSolution extends Solution {
  /** 1 at nodes where the generators run at their upper reactive limit, -1 at their lower one, 0 at all others. */
  readonly limit: Int8Array;
}

export const hasLimits = ({ type, qMin, qMax }: GridModel): boolean =>
  type.some((kind, i) => kind === PV && (qMin[i] > -Infinity || qMax[i] < Infinity));

/** The model in which generators at a limit no longer hold their voltage. */
export const withoutLimited = (model: GridModel, limit: Int8Array): GridModel => ({
  ...model,
  type: model.type.map((kind, i) => (limit[i] === 0 ? kind : PQ)),
});

/**
 * With more nodes than this, tightening the limits in small steps takes seconds. It rarely leads any further, so it is
 * only worth that for the question whether there is a solution at all.
 */
const LARGE = 200;

/**
 * Finds the highest share of the load that the grid can carry with its generators inside their limits, starting from the
 * points that raiseLoad found without limits. If the last of them is known to lead to a certain solution, or to none, it
 * can start from that.
 *
 * It searches from the top. With less load there can be none again, because generators at their lower limit then push
 * the voltage up too far.
 */
export function highestWithLimits(
  model: GridModel, path: readonly OperatingPoint[], tolerance: number, maxIterations: number, atTop?: LimitedSolution,
): OperatingPoint<LimitedSolution> {
  const solveAt = (share: number): OperatingPoint<LimitedSolution> => {
    const { solution: start } = path.filter((point) => point.share <= share).at(-1)!;
    const loaded = atShare(model, share, start);
    const free = solveNewtonRaphson(loaded, tolerance, maxIterations);
    return { share, solution: applyLimits(loaded, free, tolerance, maxIterations, isLarge && share < 1 ? 1 : undefined) };
  };
  const isLarge = model.nodeCount > LARGE;
  const top = path.at(-1)!.share;
  let best = atTop ? { share: top, solution: atTop } : solveAt(top);
  let tooHigh = top;
  for (const part of [63 / 64, 31 / 32, 15 / 16, 7 / 8, 3 / 4, 1 / 2, 1 / 4, 1 / 8, 1 / 16, 0]) {
    if (best.solution.status === "converged" || top === 0) break;
    tooHigh = best.share;
    best = solveAt(top * part);
  }
  if (best.solution.status !== "converged") return best;

  // Going on from there with the same generators at their limits can lead further than starting over.
  const goOn = (share: number): OperatingPoint<LimitedSolution> | undefined => {
    const { solution: last } = best;
    // Generators that hold their voltage again have to get back to the one they should hold, not to the last one.
    const loaded = atShare(model, share, { vm: model.vmStart, va: last.va });
    const solution = settle(loaded, last, tolerance, maxIterations);
    return isNext(model, solution, last) ? { share, solution } : undefined;
  };
  if (best.share < top) best = goOn(top) ?? best;
  while (best.share < top && tooHigh - best.share > Math.max(best.share / 100, 1e-8)) {
    const share = (tooHigh + best.share) / 2;
    const next = goOn(share) ?? (isLarge ? undefined : solveAt(share));
    if (next?.solution.status === "converged") best = next;
    else tooHigh = share;
  }

  // Generators that hold their voltage at any cost can strain a grid more than those that stop at their limits.
  let step = best.share === top && hasLimits(model) ? 1 - top : 0;
  while (best.share < 1 && step > best.share / 100) {
    const next = goOn(Math.min(1, best.share + step));
    if (next) best = next;
    else step = isLarge ? 0 : step / 2;
  }
  return best;
}

/**
 * Takes a solution in which generators hold their voltage at any cost, and stops those that would need more reactive
 * power than their limits allow. They run at the limit instead, and the voltage at their node follows.
 */
export function applyLimits(
  model: GridModel, free: Solution, tolerance: number, maxIterations: number, smallestStep = 1 / 16,
): LimitedSolution {
  const { qMin, qMax } = model;
  let solution: LimitedSolution = { ...free, limit: new Int8Array(model.nodeCount) };
  if (!hasLimits(model) || free.status !== "converged") return solution;

  // Going straight to the limits can end where there is no solution, although there is one. Then they are tightened bit
  // by bit, starting from what each generator needs without them.
  const needed = free.q.map((flowing, i) => flowing - knownQ(model, i, free.vm[i]));
  const tightened = (share: number): GridModel => ({
    ...model,
    qMin: qMin.map((limit, i) => (needed[i] < limit ? limit + (1 - share) * (needed[i] - limit) : limit)),
    qMax: qMax.map((limit, i) => (needed[i] > limit ? limit + (1 - share) * (needed[i] - limit) : limit)),
  });
  let share = 0;
  let next = solution;
  for (let step = 1; share < 1 && step >= smallestStep; ) {
    const target = Math.min(1, share + step);
    next = settle(tightened(target), solution, tolerance, maxIterations);
    if (next.status === "converged") [share, solution] = [target, next];
    else step /= 2;
  }
  return next;
}

/** How far off its set value a voltage can be before it counts as different, in per unit. */
const VOLTAGE_MARGIN = 1e-8;
const MOST_ROUNDS = 100;

/** A generator node that should run at another limit, or at none, and by how much it is off, in per unit. */
type Correction = { readonly node: number; readonly limit: number; readonly by: number };

/**
 * Finds the generators that run at the wrong limit in a solution, or wrongly at none.
 *
 * At the upper limit the voltage has to end up below the one that the generator should hold, and at the lower limit
 * above it. Otherwise the generator could still hold it, so it goes back to that.
 */
export function correctionsFor(
  model: GridModel, limit: Int8Array, { vm, q: flowing }: Pick<Solution, "vm" | "q">, tolerance: number,
): Correction[] {
  const { type, vmStart: held, qMin, qMax } = model;
  const corrections: Correction[] = [];
  type.forEach((kind, node) => {
    if (kind !== PV) return;
    if (limit[node] !== 0) {
      // Holding a voltage 0.01 pu away takes in the order of 0.1 pu of reactive power, hence the factor.
      const off = (vm[node] - held[node]) * limit[node];
      if (off > VOLTAGE_MARGIN) corrections.push({ node, limit: 0, by: 10 * off });
      return;
    }
    const needed = flowing[node] - knownQ(model, node, vm[node]);
    const [above, below] = [needed - qMax[node], qMin[node] - needed];
    if (above > 10 * tolerance) corrections.push({ node, limit: 1, by: above });
    else if (below > 10 * tolerance) corrections.push({ node, limit: -1, by: below });
  });
  return corrections;
}

/** Makes corrections that are at least this large. */
export function correct(limit: Int8Array, corrections: readonly Correction[], least: number): void {
  for (const { node, limit: newLimit, by } of corrections) if (by >= least) limit[node] = newLimit;
}

/**
 * Far from the solution, changing all generators at once can go too far. Correcting those that are at least half as far
 * off as the worst often settles the others.
 */
export const halfOfWorst = (corrections: readonly Correction[]): number =>
  corrections.reduce((largest, { by }) => Math.max(largest, by), 0) / 2;

/**
 * Finds out which generators have to run at a limit. It starts from the voltages and limits of another solution.
 *
 * If the start is close to the solution, a single step already shows which generators have to change, which takes about
 * a third fewer steps in all. That can go round in circles, though, so only the first rounds can be quick.
 */
export function settle(
  model: GridModel, start: Pick<LimitedSolution, "vm" | "va" | "limit" | "iterations">, tolerance: number,
  maxIterations: number, quickRounds = 0,
): LimitedSolution {
  const { type, q, vmStart: held, qMin, qMax } = model;
  const isLarge = model.nodeCount > LARGE;
  const limit = start.limit.slice();
  let { vm, va, iterations } = start;
  let isQuick = quickRounds > 0;
  const seen = new Set<string>();
  for (let round = 1; ; round++) {
    const current: GridModel = {
      ...withoutLimited(model, limit),
      q: q.map((known, i) => (limit[i] === 0 ? known : known + (limit[i] > 0 ? qMax[i] : qMin[i]))),
      vmStart: vm.map((value, i) => (type[i] === PV && limit[i] === 0 ? held[i] : value)),
      vaStart: va,
    };
    let solution = solveNewtonRaphson(current, tolerance, isQuick ? 1 : maxIterations);
    iterations += solution.iterations;
    const isUnderWay = isQuick && solution.status === "max-iterations";
    if (solution.status !== "converged" && !isUnderWay && limit.includes(-1)) {
      // Generators at their lower limit can push the voltage up so far that the solver does not get there by itself.
      const { share, solution: raised } = raiseLoad(current, tolerance, maxIterations, isLarge ? 0.1 : undefined).at(-1)!;
      if (share === 1) solution = raised;
    }
    if (solution.status !== "converged" && !isUnderWay) return { ...solution, iterations, limit };
    const corrections = correctionsFor(model, limit, solution, tolerance);
    if (corrections.length === 0 && !isUnderWay) return { ...solution, iterations, limit };
    // The same limits lead to the same solution, so from here on it would only go round in circles.
    const isCircle = !isQuick && seen.size === seen.add(limit.join()).size;
    if (isCircle || round === MOST_ROUNDS) return { ...solution, status: "max-iterations", iterations, limit };

    correct(limit, corrections, isQuick ? 0 : halfOfWorst(corrections));
    // Once nothing changes any more, it goes straight to the solution.
    isQuick = round < quickRounds && corrections.length > 0;
    ({ vm, va } = solution);
  }
}
