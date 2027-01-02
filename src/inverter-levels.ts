import { pointsOf } from "./model/q-curve.ts";
import { ratedMvaOf } from "./model/rated-power.ts";
import type { RepeatedGrid } from "./moments.ts";
import type { StaticGenerator } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import { isDrawn } from "./profiles/followers.ts";
import type { LimitedSolution } from "./solver/reactive-limits.ts";
import type { Moves, Respond } from "./solver/repeated-solver.ts";
import type { PowerOnPhases, ValuesOverTime } from "./worst-steps.ts";

/** From the most power that the grid draws to the most that it feeds in, there are so many parts, with a level at each end. */
const PARTS = 4;
/** All levels together. */
const MOST_LEVELS = 16;
/**
 * Steps count for what is typical at a level by how close they are, to the power of this. At the lowest and the highest level of a
 * group, all steps are on the same side. So if those further away counted nearly as much, it would be too far from the worst steps.
 */
const CLOSENESS = 4;

/**
 * What inverters do that go by the voltage is not in proportion to any power. They start at one voltage, give all they can at
 * another one, and do nothing while they are off. But close to one moment, it nearly is in proportion. So each draw calculates
 * typical moments at a few levels, and estimates start from the one or two levels next to a step.
 *
 * Steps with the same inverters on belong together, such as all nights, or evenings when only roofs that face west have sun. Each
 * of these groups has levels of its own: one at its lowest power, one at its highest, and some in between if that is far apart.
 */
export interface InverterLevels {
  readonly count: number;
  /** Where each step is: 2.7 is between level 2 and level 3, and closer to level 3. */
  readonly at: Float64Array;
  /** The mean of some numbers for all steps near each level. The closer a step is to it, the more it counts. Some have none. */
  meansOf(numbersAt: (i: number) => Float64Array): Array<Float64Array | undefined>;
  /**
   * Calculates what is typical for a level, which is the mean of all steps near it, with the phases that the grid follows at
   * present. Until the next solution, respond says what a little more power changes there. Undefined if there is no such step or
   * no solution.
   */
  calculate(level: number): { readonly voltages: Moves; readonly respond: Respond } | undefined;
  /** Solves the grid as usual, but can also start from the last solution at each level. */
  readonly solve: RepeatedGrid["solve"];
}

/** Takes the grid with its curves, all powers that follow values, and the values. */
export function inverterLevels(repeated: RepeatedGrid, powers: readonly PowerOnPhases[], over: ValuesOverTime): InverterLevels {
  const { solver } = repeated;
  const { steps, valuesAt, positionsAt } = over;
  const { count, placeOf } = findLevels(powers, over);
  const places = Array.from(steps, (step) => placeOf(valuesAt(step)));
  const meansOf: InverterLevels["meansOf"] = (numbersAt) => {
    const sums = Array.from({ length: count }, () => ({ weight: 0, numbers: new Float64Array(numbersAt(0).length) }));
    for (const [i, { at, isTypical }] of places.entries()) {
      if (!isTypical) continue;
      const numbers = numbersAt(i);
      const { level, share } = levelBelow(at);
      for (const [near, part] of [[level, 1 - share], [level + 1, share]]) {
        if (part === 0) continue;
        const weight = part ** CLOSENESS;
        sums[near].weight += weight;
        for (let k = 0; k < numbers.length; k++) sums[near].numbers[k] += weight * numbers[k];
      }
    }
    return sums.map(({ weight, numbers }) => (weight === 0 ? undefined : numbers.map((sum) => sum / weight)));
  };
  const width = valuesAt(steps[0]).length;
  const typical = meansOf((i) => Float64Array.of(...valuesAt(steps[i]), ...positionsAt(steps[i])));

  // If most inverters were at another place of their curves, the quick solver often gets nowhere from there. Then, the careful
  // one has to start from nothing, which takes many times longer. So this keeps the last solution at each level.
  const solutions = new Map<number, LimitedSolution>();
  let last: number | undefined;
  const startNear = (values: Float64Array): void => {
    const next = Math.round(placeOf(values).at);
    if (last !== undefined && last !== next && solver.hasSolution) {
      solutions.set(last, solver.solution);
      const known = solutions.get(next);
      if (known !== undefined) solver.startFrom(known);
    }
    last = next;
  };
  /** From the closest level on. */
  const others = (): LimitedSolution[] =>
    [...solutions].sort(([a], [b]) => Math.abs(a - last!) - Math.abs(b - last!)).map(([, solution]) => solution);
  return {
    count, meansOf, at: Float64Array.from(places, ({ at }) => at),
    calculate(level) {
      const mean = typical[level];
      if (mean === undefined) return undefined;
      const values = mean.subarray(0, width);
      startNear(values);
      const failure = repeated.solveAt(values, Array.from(mean.subarray(width), Math.round), others());
      const respond = failure === undefined ? solver.linearise() : undefined;
      return respond && { voltages: solver, respond };
    },
    solve(values, positions) {
      startNear(Float64Array.from(values));
      return repeated.solve(values, positions, others());
    },
  };
}

/** The level below a step, and how much the next one counts. */
export function levelBelow(at: number): { readonly level: number; readonly share: number } {
  const level = Math.floor(at);
  return { level, share: at - level };
}

/** All steps with the same inverters on. */
interface Group {
  /** The columns of those inverters. */
  readonly on: readonly number[];
  steps: number;
  /** All power together at the step that draws the most, and at the one that feeds in the most. */
  lowest: number;
  highest: number;
  /** Its first level, and how many parts there are up to its last one. */
  first: number;
  parts: number;
}

/** Finds out which levels there are, and returns a function that says where some values are, and if they are typical for that. */
function findLevels(
  powers: readonly PowerOnPhases[], { steps, valuesAt }: ValuesOverTime,
): { count: number; placeOf: (values: Float64Array) => { readonly at: number; readonly isTypical: boolean } } {
  const mwPerValue = new Float64Array(valuesAt(steps[0]).length);
  const mvarOf = new Map<number, number>();
  for (const { list, item, column, mwPerValue: mw } of powers) {
    mwPerValue[column] += (isDrawn(list) ? -1 : 1) * mw * item.scaling;
    const mvar = list === "staticGenerators" && mw !== 0 ? mostMvarOf(item as StaticGenerator) : 0;
    if (mvar > 0) mvarOf.set(column, (mvarOf.get(column) ?? 0) + mvar);
  }
  const columns = [...mvarOf.keys()];
  const mwWith = (values: Float64Array): number => mwPerValue.reduce((sum, mw, column) => sum + mw * values[column], 0);
  const onWith = (values: Float64Array): number[] => columns.filter((column) => values[column] !== 0);
  const nameOf = (on: readonly number[]): string => (on.length === columns.length ? "all" : on.join());

  const groups = new Map<string, Group>();
  for (const step of steps) {
    const [on, mw] = [onWith(valuesAt(step)), mwWith(valuesAt(step))];
    const group = groups.get(nameOf(on)) ?? { on, steps: 0, lowest: mw, highest: mw, first: 0, parts: 0 };
    groups.set(nameOf(on), group);
    group.steps++;
    [group.lowest, group.highest] = [Math.min(group.lowest, mw), Math.max(group.highest, mw)];
  }
  const all = [...groups.values()].sort((a, b) => b.steps - a.steps);
  const part = (Math.max(...all.map(({ highest }) => highest)) - Math.min(...all.map(({ lowest }) => lowest))) / PARTS;
  let count = 0;
  const withLevels = all.filter((group) => {
    const parts = part > 0 ? Math.round((group.highest - group.lowest) / part) : 0;
    if (count > 0 && count + parts + 1 > MOST_LEVELS) return false;
    [group.first, group.parts] = [count, parts];
    count += parts + 1;
    return true;
  });

  /** The one where the fewest inverters are on that are off here, or the other way round. */
  const mostSimilarTo = (on: readonly number[]): Group => {
    const differenceTo = (other: Group): number =>
      columns.reduce((sum, column) => sum + (on.includes(column) === other.on.includes(column) ? 0 : mvarOf.get(column)!), 0);
    return withLevels.reduce((found, other) => (differenceTo(other) < differenceTo(found) ? other : found));
  };
  const levelsFor = new Map(withLevels.map((group) => [nameOf(group.on), { group, isTypical: true }]));
  return {
    count,
    placeOf(values) {
      const on = onWith(values);
      const found = levelsFor.get(nameOf(on)) ?? { group: mostSimilarTo(on), isTypical: false };
      levelsFor.set(nameOf(on), found);
      const { lowest, highest, first, parts } = found.group;
      const share = parts === 0 ? 0 : Math.max(0, Math.min(1, (mwWith(values) - lowest) / (highest - lowest)));
      return { at: first + parts * share, isTypical: found.isTypical };
    },
  };
}

const goesByVoltage = (generator: StaticGenerator): boolean => generator.inService && pointsOf(generator) !== undefined;

/** The most reactive power that an inverter feeds in or draws as soon as it is on. 0 if it does not go by the voltage. */
export const mostMvarOf = (generator: StaticGenerator): number =>
  goesByVoltage(generator) ? ratedMvaOf(generator) * Math.max(...pointsOf(generator)!.map(([, share]) => Math.abs(share))) : 0;

/** The same grid and powers as if no inverter went by the voltage. Only says what those that do can feed in or draw at most. */
export function withoutCurves(
  grid: Network, powers: readonly PowerOnPhases[],
): { readonly grid: Network; readonly powers: PowerOnPhases[] } {
  const list = "staticGenerators";
  const plain = grid.copy();
  const all = [...powers];
  const following = new Set<unknown>(powers.flatMap((power) => (power.list === list ? [power.item.id] : [])));
  for (const item of grid.staticGenerators) {
    if (!goesByVoltage(item)) continue;
    plain.staticGenerators.update(item.id, { qCurve: undefined, qMvar: 0 });
    // Its power is always the same, but what it does for the voltage is not.
    const nothing = { number: undefined, column: 0, reactiveColumn: 0, mwPerValue: 0, mvarPerValue: 0, mvarAlways: 0 };
    if (!following.has(item.id)) all.push({ ...nothing, list, item, size: "pMw" });
  }
  return {
    grid: plain,
    powers: all.map((power) => {
      const mostMvar = power.list === list ? mostMvarOf(power.item as StaticGenerator) : 0;
      if (mostMvar === 0) return power;
      return { ...power, item: { ...power.item, qCurve: undefined } as StaticGenerator, mvarPerValue: 0, mostMvar };
    }),
  };
}
