import { loadsAndBatteries } from "./model/batteries.ts";
import { PHASES } from "./model/phases.ts";
import type { RepeatedGrid } from "./moments.ts";
import type { BusId, Phase, StaticGenerator } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import { type Follower, isDrawn } from "./profiles/followers.ts";
import { limitedIn } from "./results/collect-over-time.ts";
import { type LoadedItem, loadedItems } from "./results/measure-moment.ts";
import { PhaseFlows, type PhaseModel } from "./results/phase-flows.ts";
import { type Kind, KINDS } from "./results/worst-values.ts";
import type { Moves } from "./solver/repeated-solver.ts";

/** How many steps are worth a closer look for each kind of value, without and with inverters that go by the voltage. */
const MOST_CANDIDATES = 100;
const MOST_WITH_CURVES = 300;

/** A step at which something can be worst, and how bad it is there by the estimate. More is worse, as in badness. */
export interface Candidate {
  readonly step: number;
  readonly value: number;
}

/** What the followers of a grid do over time. */
export interface ValuesOverTime {
  /** The steps that have values. */
  readonly steps: Int32Array;
  /** The value in each column. The next call overwrites the array. */
  valuesAt(step: number): Float64Array;
  /** Where the taps that move by themselves are at that step. */
  positionsAt(step: number): readonly number[];
}

/** A power that follows values. If its phase is unknown, number says which of the phases that come later is for it. */
export interface PowerOnPhases extends Follower {
  readonly number: number | undefined;
}

/**
 * Returns a function that takes the phase of everything unknown, and finds the few steps that can be the worst ones then. So
 * nobody has to calculate a whole year to find out how bad it gets. Undefined stands for all three phases.
 *
 * Close to one solution, each voltage and each current changes in proportion to each power. So one calculation for every place
 * and phase is enough to estimate all steps by adding up. Returns undefined if there is no such solution.
 */
export function worstStepsFinder(
  grid: RepeatedGrid, network: Network, powers: readonly PowerOnPhases[], over: ValuesOverTime,
): ((phases: ReadonlyArray<Phase | undefined>) => Record<Kind, Candidate[]>) | undefined {
  const watched = whatToWatch(grid.model as PhaseModel, network);
  const values = withTaps(over, grid);
  let near: Linearised | undefined;
  // The best place to start from is the mean of all values. If that is too much for the grid, there may be a solution with less.
  for (const share of [1, 0.5, 0]) near ??= linearise(grid, powers, watched, values.mean.map((value) => share * value));
  if (near === undefined) return undefined;

  // Everything that is watched as it would be without any power, and at two steps with a lot of it.
  const { state, at: start } = near;
  const nothing = state.slice();
  const samples = busiestSteps(powers, values).map((step) => ({ at: values.valuesAt(step).slice(), numbers: new Float64Array(watched.size) }));
  const most = hasCurves(grid) ? MOST_WITH_CURVES : MOST_CANDIDATES;
  const estimates = KINDS.map((kind) => new Estimate(watched.ranges[kind], values, most));
  near.forEachEffect((effect) => {
    const { number, column, factor, ways, even } = effect;
    addTo(nothing, number === undefined ? ways[0] : even, -factor * start[column]);
    for (const { at, numbers } of samples) addTo(numbers, even, factor * at[column]);
    for (const estimate of estimates) estimate.consider(effect);
  });
  for (const { numbers } of samples) addTo(numbers, nothing, 1);
  for (const estimate of estimates) estimate.select(nothing, samples.map(({ numbers }) => numbers));
  near.forEachEffect((effect) => {
    for (const estimate of estimates) estimate.add(effect);
  });
  for (const estimate of estimates) estimate.finish();
  return (phases) => Object.fromEntries(KINDS.map((kind, i) => [kind, estimates[i].worstSteps(phases)])) as Record<Kind, Candidate[]>;
}

/** Whether the grid has inverters that set their reactive power by the voltage. Estimates leave out what they do. */
export const hasCurves = ({ model }: RepeatedGrid): boolean => model.inverters.some((here) => here !== undefined);

/** What one power, or one step of a tap changer, changes in everything that is watched, per value in a column. */
interface Effect {
  readonly number: number | undefined;
  readonly column: number;
  readonly factor: number;
  /** On L1, L2 and L3 if the phase is unknown. Otherwise, there is only one way. */
  readonly ways: readonly Float64Array[];
  /** The same if the power is spread evenly over all three phases. */
  readonly even: Float64Array;
}

interface Linearised {
  /** The value in each column. */
  readonly at: Float64Array;
  /** Everything that is watched with these values. What is unknown is spread evenly there. */
  readonly state: Float64Array;
  /** Calculates one effect after the other, because all of them together can be large. */
  forEachEffect(use: (effect: Effect) => void): void;
}

function linearise(
  grid: RepeatedGrid, powers: readonly PowerOnPhases[], watched: Watched, at: Float64Array,
): Linearised | undefined {
  const { solver, tapChangers, model: { nodeOfBus, nodeCount, baseMva } } = grid;
  grid.follow(powers);
  const start = tapChangers.map(({ item }) => item.tapPos);
  const stateAt = (positions: readonly number[]): Float64Array | undefined =>
    grid.solveAt(at, positions) === undefined ? watched.numbersFor(solver) : undefined;
  const moved = tapChangers.map(({ item: { tapPos, tapMax } }, i) => {
    const direction = tapPos < tapMax! ? 1 : -1;
    return { direction, state: stateAt(start.map((position, k) => (k === i ? position + direction : position))) };
  });
  const state = stateAt(start);
  const respond = state && solver.linearise();
  if (state === undefined || respond === undefined) return undefined;

  const moves: Moves = { vm: new Float64Array(nodeCount), re: new Float64Array(nodeCount), im: new Float64Array(nodeCount) };
  const [p, q] = [new Float64Array(nodeCount), new Float64Array(nodeCount)];
  const placed = new Map<number, PowerOnPhases[]>();
  for (const power of powers) {
    const first = nodeOfBus[power.item.bus];
    placed.set(first, [...(placed.get(first) ?? []), power]);
  }
  return {
    at, state,
    forEachEffect(use) {
      for (const [first, here] of placed) {
        if (first < 0) continue;
        /** What 1 pu more changes on each phase, and then the same if it is spread evenly. */
        const effectsOf = (power: Float64Array): Float64Array[] => {
          const onPhases = PHASES.map((_, k) => {
            power[first + k] = 1;
            respond(p, q, moves);
            power[first + k] = 0;
            return watched.numbersFor(moves);
          });
          return [...onPhases, onPhases[0].map((one, i) => (one + onPhases[1][i] + onPhases[2][i]) / 3)];
        };
        const [active, reactive] = [effectsOf(p), here.some((power) => mvarPerValueOf(power) !== 0) ? effectsOf(q) : []];
        for (const power of here) {
          const { list, item, number, column, reactiveColumn, mwPerValue } = power;
          const phase = "phase" in item ? item.phase : undefined;
          // Powers are in per unit of a third of baseMva.
          const perMw = ((isDrawn(list) ? -1 : 1) * item.scaling * PHASES.length) / baseMva;
          const parts = [[column, mwPerValue, active], [reactiveColumn, mvarPerValueOf(power), reactive]] as const;
          for (const [from, amount, effects] of parts) {
            if (amount === 0) continue;
            const even = effects[PHASES.length];
            const ways = number !== undefined ? effects.slice(0, PHASES.length) : [phase === undefined ? even : effects[PHASES.indexOf(phase as Phase)]];
            use({ number, column: from, factor: perMw * amount, ways, even });
          }
        }
      }
      moved.forEach(({ direction, state: other }, i) => {
        if (other === undefined) return;
        const even = other.map((value, k) => direction * (value - state[k]));
        use({ number: undefined, column: at.length - moved.length + i, factor: 1, ways: [even], even });
      });
    },
  };
}

/** An inverter that goes by the voltage has no reactive power that is known in advance. */
const mvarPerValueOf = ({ list, item, mvarPerValue }: Follower): number =>
  list === "staticGenerators" && (item as StaticGenerator).qCurve !== undefined ? 0 : mvarPerValue;

/** The values of all columns, and then how far each tap changer is from its start. */
interface AllValues {
  readonly steps: Int32Array;
  /** The next call overwrites the array. */
  valuesAt(step: number): Float64Array;
  readonly mean: Float64Array;
  readonly highest: Float64Array;
  readonly lowest: Float64Array;
}

function withTaps({ steps, valuesAt, positionsAt }: ValuesOverTime, { tapChangers }: RepeatedGrid): AllValues {
  const count = valuesAt(steps[0]).length;
  const all = new Float64Array(count + tapChangers.length);
  const allAt = (step: number): Float64Array => {
    all.set(valuesAt(step));
    if (tapChangers.length > 0) positionsAt(step).forEach((position, i) => void (all[count + i] = position - tapChangers[i].item.tapPos));
    return all;
  };
  const [mean, highest, lowest] = [new Float64Array(all.length), new Float64Array(all.length), new Float64Array(all.length)];
  for (const step of steps) {
    allAt(step).forEach((value, i) => {
      // Taps are at their start in the state that everything else is added to.
      if (i < count) mean[i] += value / steps.length;
      highest[i] = Math.max(highest[i], value);
      lowest[i] = Math.min(lowest[i], value);
    });
  }
  return { steps, valuesAt: allAt, mean, highest, lowest };
}

/** The step at which the followers draw the most together, and the one at which they feed in the most. */
function busiestSteps(powers: readonly PowerOnPhases[], { steps, valuesAt }: AllValues): number[] {
  const mw = new Float64Array(valuesAt(steps[0]).length);
  for (const { list, item, column, mwPerValue } of powers) mw[column] += (isDrawn(list) ? -1 : 1) * mwPerValue * item.scaling;
  let [drawn, fedIn] = [{ step: steps[0], mw: Infinity }, { step: steps[0], mw: -Infinity }];
  for (const step of steps) {
    const sum = valuesAt(step).reduce((total, value, i) => total + value * mw[i], 0);
    if (sum < drawn.mw) drawn = { step, mw: sum };
    if (sum > fedIn.mw) fedIn = { step, mw: sum };
  }
  return [drawn.step, fedIn.step];
}

/** Some of the numbers that are watched, which belong to one kind of value. */
interface Range {
  readonly first: number;
  /** How many values there are. */
  readonly count: number;
  /** 2 if each value has a real and an imaginary part, one after the other. Then, its size matters. */
  readonly parts: 1 | 2;
  /** -1 if low values are the bad ones. */
  readonly sign: 1 | -1;
}

/** Estimates one kind of value at every step. */
class Estimate {
  readonly #range: Range;
  readonly #values: AllValues;
  readonly #mostCandidates: number;
  /** How bad each value can get at most, with everything on its worst phase and at its highest power. */
  readonly #reach: Float64Array;
  /** Those that can be the worst ones. */
  #kept = new Int32Array(0);
  // From here on, only for those. All matrices have one row for each column of values.
  /** Without any power. */
  #nothing: Float64Array = new Float64Array(0);
  /** What everything with a known phase changes. */
  #known: Float64Array = new Float64Array(0);
  readonly #unknown: Array<{ readonly number: number; readonly column: number; readonly ways: Float64Array[] }> = [];
  /** The most that everything together can add for a value above 0, and the same for a value below 0. */
  #above: Float64Array = new Float64Array(0);
  #below: Float64Array = new Float64Array(0);
  /** Steps from the worst one to the best one by that measure, and how bad each of them can get. */
  #order = new Int32Array(0);
  #limits = new Float64Array(0);

  constructor(range: Range, values: AllValues, mostCandidates: number) {
    this.#range = range;
    this.#values = values;
    this.#mostCandidates = mostCandidates;
    this.#reach = new Float64Array(range.count);
  }

  /** First round: adds up how much each power can do. */
  consider({ column, factor, ways }: Effect): void {
    const { highest, lowest } = this.#values;
    for (let i = 0; i < this.#reach.length; i++) {
      const [above, below] = this.#most(ways, factor, i);
      this.#reach[i] += Math.max(highest[column] * above, lowest[column] * below);
    }
  }

  /** Leaves out what can never be the worst. With any phases, something is at least as bad as if everything was spread evenly. */
  select(nothing: Float64Array, evenly: readonly Float64Array[]): void {
    const all = [...Array(this.#range.count).keys()];
    const least = Math.max(...evenly.map((numbers) => Math.max(...all.map((i) => this.#badness(numbers, i)))));
    this.#kept = Int32Array.from(all.filter((i) => this.#badness(nothing, i) + this.#reach[i] > least - 1e-9));
    this.#nothing = this.#pick(nothing, 1);
    const width = this.#values.mean.length;
    this.#known = new Float64Array(width * this.#nothing.length);
    this.#above = new Float64Array(width * this.#kept.length);
    this.#below = new Float64Array(width * this.#kept.length);
  }

  /** Second round: takes what each power does to those that are left. */
  add({ number, column, factor, ways }: Effect): void {
    if (number === undefined) addRow(this.#known, column, this.#pick(ways[0], factor), 1);
    else this.#unknown.push({ number, column, ways: ways.map((way) => this.#pick(way, factor)) });
    const width = this.#kept.length;
    for (let i = 0; i < width; i++) {
      const [above, below] = this.#most(ways, factor, this.#kept[i]);
      this.#above[column * width + i] += above;
      this.#below[column * width + i] += below;
    }
  }

  /** Finds out how bad each step can get. */
  finish(): void {
    const { steps, valuesAt } = this.#values;
    const nothing = Float64Array.from(this.#kept, (_, i) => {
      return this.#range.parts === 1 ? this.#nothing[i] : Math.hypot(this.#nothing[2 * i], this.#nothing[2 * i + 1]);
    });
    const sums = new Float64Array(nothing.length);
    this.#limits = Float64Array.from(steps, (step) => {
      const values = valuesAt(step);
      sums.set(nothing);
      for (let column = 0; column < values.length; column++) {
        if (values[column] !== 0) addTimesRow(sums, values[column] > 0 ? this.#above : this.#below, column, values[column]);
      }
      return highestOf(sums);
    });
    this.#order = Int32Array.from(steps.keys()).sort((a, b) => this.#limits[b] - this.#limits[a] || a - b);
  }

  /** The worst steps with these phases, from the worst one on. */
  worstSteps(phases: ReadonlyArray<Phase | undefined>): Candidate[] {
    let found: Candidate[] = [];
    if (this.#kept.length === 0) return found;
    const matrix = this.#known.slice();
    for (const { number, column, ways } of this.#unknown) {
      const phase = phases[number];
      if (phase === undefined) for (const way of ways) addRow(matrix, column, way, 1 / ways.length);
      else addRow(matrix, column, ways[PHASES.indexOf(phase)], 1);
    }
    /** All steps that are worse than this are among those found so far. */
    let least = -Infinity;
    const keepTheWorst = (): void => {
      found.sort((a, b) => b.value - a.value || a.step - b.step);
      // The same value at two steps means that a day comes up again. The first one is enough then.
      found = found.filter(({ value }, i) => value !== found[i - 1]?.value).slice(0, this.#mostCandidates);
      if (found.length === this.#mostCandidates) least = found.at(-1)!.value;
    };
    let places = new Places(this.#range.parts, this.#values, this.#nothing, matrix);
    for (const place of this.#order) {
      // All steps after this one are even better.
      if (this.#limits[place] <= least) break;
      const step = this.#values.steps[place];
      const values = this.#values.valuesAt(step);
      if (places.limitWith(values) <= least) continue;
      const value = places.worstWith(values);
      if (value <= least) continue;
      found.push({ step, value });
      if (found.length < 2 * this.#mostCandidates) continue;
      keepTheWorst();
      places = places.asBadAs(least);
    }
    keepTheWorst();
    return found;
  }

  /** How bad one of the values is, given everything that is watched. */
  #badness(numbers: Float64Array, i: number): number {
    const { first, parts, sign } = this.#range;
    const at = first + parts * i;
    return parts === 1 ? sign * numbers[at] : Math.hypot(numbers[at], numbers[at + 1]);
  }

  /** The most that a power can add to one of the values per value above 0, and per value below 0. */
  #most(ways: readonly Float64Array[], factor: number, i: number): [above: number, below: number] {
    let [most, least] = [-Infinity, Infinity];
    for (const way of ways) {
      const each = this.#range.parts === 1 ? factor * this.#badness(way, i) : Math.abs(factor) * this.#badness(way, i);
      most = Math.max(most, each);
      least = Math.min(least, this.#range.parts === 1 ? each : -each);
    }
    return [most, least];
  }

  /** The numbers of those that are left, turned so that more is worse. */
  #pick(numbers: Float64Array, factor: number): Float64Array {
    const { first, parts, sign } = this.#range;
    const picked = new Float64Array(parts * this.#kept.length);
    for (let i = 0; i < picked.length; i++) {
      const at = first + parts * this.#kept[Math.floor(i / parts)] + (i % parts);
      picked[i] = sign * factor * numbers[at];
    }
    return picked;
  }
}

/** The places that can be the worst once the phases are known. Finds out how bad the worst one of them is at each step. */
class Places {
  readonly #parts: Range["parts"];
  readonly #values: AllValues;
  /** What is watched at each place without any power, and how much 1 in each column of values adds, with a row for each column. */
  readonly #nothing: Float64Array;
  readonly #matrix: Float64Array;
  readonly #sums: Float64Array;
  /** The same for the worst place in each row, for values above 0 and for values below 0. */
  readonly #without: number;
  readonly #above: Float64Array;
  readonly #below: Float64Array;

  constructor(parts: Range["parts"], values: AllValues, nothing: Float64Array, matrix: Float64Array) {
    [this.#parts, this.#values, this.#nothing, this.#matrix] = [parts, values, nothing, matrix];
    this.#sums = new Float64Array(nothing.length);
    const rows = Array.from(values.mean, (_, column) => matrix.subarray(column * nothing.length, (column + 1) * nothing.length));
    this.#without = this.#worstOf(nothing);
    this.#above = Float64Array.from(rows, (row) => this.#worstOf(row));
    this.#below = Float64Array.from(rows, (row, i) => (parts === 1 ? -highestOf(row.map((value) => -value)) : -this.#above[i]));
  }

  /** No place is worse than this. It is quick to find, because it only needs one number for each column. */
  limitWith(values: Float64Array): number {
    let limit = this.#without;
    for (let i = 0; i < values.length; i++) limit += values[i] * (values[i] > 0 ? this.#above[i] : this.#below[i]);
    return limit;
  }

  worstWith(values: Float64Array): number {
    this.#sums.set(this.#nothing);
    addTimesRows(this.#sums, this.#matrix, values);
    return this.#worstOf(this.#sums);
  }

  /** Leaves out the places that are never this bad, whatever the values are. With many columns, that saves most of the time. */
  asBadAs(least: number): Places {
    const [parts, width] = [this.#parts, this.#nothing.length];
    const { highest, lowest } = this.#values;
    const sizeAt = (numbers: Float64Array, at: number): number =>
      parts === 1 ? numbers[at] : Math.sqrt(numbers[at] * numbers[at] + numbers[at + 1] * numbers[at + 1]);
    const left: number[] = [];
    for (let at = 0; at < width; at += parts) {
      let most = sizeAt(this.#nothing, at);
      for (let i = 0; i < highest.length; i++) {
        const each = sizeAt(this.#matrix, i * width + at);
        most += Math.max(highest[i] * each, lowest[i] * (parts === 1 ? each : -each));
      }
      // Rounding can make a place look a little better than it is.
      if (most > least - 1e-12 * Math.abs(least)) left.push(at);
    }
    if (left.length * parts === width) return this;
    const pick = (numbers: Float64Array): Float64Array => {
      const picked = new Float64Array((numbers.length / width) * parts * left.length);
      let count = 0;
      for (let row = 0; row < numbers.length; row += width) {
        for (const at of left) for (let part = 0; part < parts; part++) picked[count++] = numbers[row + at + part];
      }
      return picked;
    };
    return new Places(parts, this.#values, pick(this.#nothing), pick(this.#matrix));
  }

  #worstOf(numbers: Float64Array): number {
    return this.#parts === 1 ? highestOf(numbers) : Math.sqrt(largestSquare(numbers));
  }
}

function addTo(sums: Float64Array, numbers: Float64Array, factor: number): void {
  for (let i = 0; i < sums.length; i++) sums[i] += factor * numbers[i];
}

function addRow(matrix: Float64Array, row: number, numbers: Float64Array, factor: number): void {
  const first = row * numbers.length;
  for (let i = 0; i < numbers.length; i++) matrix[first + i] += factor * numbers[i];
}

function addTimesRow(sums: Float64Array, matrix: Float64Array, row: number, factor: number): void {
  const first = row * sums.length;
  for (let i = 0; i < sums.length; i++) sums[i] += factor * matrix[first + i];
}

/**
 * Adds each row times its own factor. Four rows at once take much less time if there are many, such as one for each battery.
 * They are added in the same order as one by one, so every digit is the same.
 */
function addTimesRows(sums: Float64Array, matrix: Float64Array, factors: Float64Array): void {
  const [width, count] = [sums.length, factors.length];
  const nextFrom = (row: number): number => {
    while (row < count && factors[row] === 0) row++;
    return row;
  };
  for (let a = nextFrom(0); a < count; ) {
    const b = nextFrom(a + 1);
    const c = nextFrom(b + 1);
    const d = nextFrom(c + 1);
    if (d >= count) {
      for (const row of [a, b, c]) if (row < count) addTimesRow(sums, matrix, row, factors[row]);
      return;
    }
    const [byA, byB, byC, byD] = [factors[a], factors[b], factors[c], factors[d]];
    const [atA, atB, atC, atD] = [a * width, b * width, c * width, d * width];
    for (let i = 0; i < width; i++) {
      sums[i] = sums[i] + byA * matrix[atA + i] + byB * matrix[atB + i] + byC * matrix[atC + i] + byD * matrix[atD + i];
    }
    a = nextFrom(d + 1);
  }
}

function highestOf(numbers: Float64Array): number {
  let highest = -Infinity;
  for (let i = 0; i < numbers.length; i++) if (numbers[i] > highest) highest = numbers[i];
  return highest;
}

/** The square of the largest size, given real and imaginary parts one after the other. */
function largestSquare(numbers: Float64Array): number {
  let largest = 0;
  for (let i = 0; i < numbers.length; i += 2) {
    const square = numbers[i] * numbers[i] + numbers[i + 1] * numbers[i + 1];
    if (square > largest) largest = square;
  }
  return largest;
}

/** Everything that can be the worst, as numbers that change in proportion to the voltages. */
interface Watched {
  readonly size: number;
  readonly ranges: Record<Kind, Range>;
  /** These numbers for some voltages, or what a small change of all voltages does to them. */
  numbersFor(voltages: Moves): Float64Array;
}

/**
 * Watches the voltages where anything is connected, because those in between are never the lowest or the highest ones. And
 * the currents of transformers and of all lines that can be the busiest.
 */
function whatToWatch(model: PhaseModel, network: Network): Watched {
  const { nodeOfBus, branches: { count, from, to } } = model;
  const { lines, staticGenerators, generators, externalGrids, shunts } = network;
  const placeOf = (bus: BusId): number => nodeOfBus[bus] / PHASES.length;
  const all = [...loadsAndBatteries(network), ...staticGenerators, ...generators, ...externalGrids, ...shunts];
  const used = new Set(all.map(({ bus }) => placeOf(bus)));
  const atTransformers = Array.from({ length: count - lines.size }, (_, i) => [from[lines.size + i], to[lines.size + i]]).flat();
  const places = [...new Set([...used, ...atTransformers])].filter((place) => place >= 0);

  const [items, isLimited] = [loadedItems(network), limitedIn(network)];
  const ofLines = linesThatMatter(model, lines.size, used, items, isLimited).map((i) => ({ ...items[i], sides: items[i].sides.slice(0, 1) }));
  const ofTransformers = items.filter((_, i) => i >= lines.size && isLimited[i] === 1);
  const currentsIn = (some: readonly LoadedItem[]): number => some.reduce((sum, { sides, conductors }) => sum + sides.length * conductors.length, 0);

  let size = 0;
  const range = (values: number, parts: 1 | 2, sign: 1 | -1 = 1): Range => {
    const first = size;
    size += parts * values;
    return { first, count: values, parts, sign };
  };
  const highestVoltage = range(PHASES.length * places.length, 1);
  const ranges = {
    highestVoltage, lowestVoltage: { ...highestVoltage, sign: -1 as const }, highestUnbalance: range(places.length, 2),
    busiestLine: range(currentsIn(ofLines), 2), busiestTransformer: range(currentsIn(ofTransformers), 2),
  };
  const flows = new PhaseFlows(model);
  return {
    size, ranges,
    numbersFor({ vm, re, im }) {
      const numbers = new Float64Array(size);
      let at = 0;
      for (const place of places) for (let k = 0; k < PHASES.length; k++) numbers[at++] = vm[PHASES.length * place + k];
      flows.setVoltages(re, im);
      // In percent of a voltage of 1 pu, which is close enough here.
      for (const place of places) for (const part of [4, 5]) numbers[at++] = 100 * flows.voltages[6 * place + part];
      for (const { sides, conductors } of [...ofLines, ...ofTransformers]) {
        for (const { parts, perPu } of sides) {
          flows.clear();
          for (const [branch, end] of parts) flows.add(branch, end);
          flows.toPhases();
          conductors.forEach((square, k) => {
            const percentPerPu = Math.sqrt(square * perPu);
            numbers[at++] = percentPerPu * flows.currents[2 * k];
            numbers[at++] = percentPerPu * flows.currents[2 * k + 1];
          });
        }
      }
      return numbers;
    },
  };
}

/**
 * Two lines have the same current if nothing else is connected where they meet. So of all lines that follow each other like
 * that, only the one with the lowest limit matters, and the one with the lowest limit for its neutral.
 */
function linesThatMatter(
  { branches: { from, to, count } }: PhaseModel, lineCount: number, used: ReadonlySet<number>, items: readonly LoadedItem[],
  isLimited: Uint8Array,
): number[] {
  const branchesAt = new Map<number, number[]>();
  for (let k = 0; k < count; k++) for (const place of [from[k], to[k]]) branchesAt.set(place, [...(branchesAt.get(place) ?? []), k]);
  const goOn = (place: number): readonly number[] => {
    const here = branchesAt.get(place)!;
    return !used.has(place) && here.length === 2 && here.every((k) => k < lineCount) ? here : [];
  };
  const seen = new Set<number>();
  const found: number[] = [];
  for (let line = 0; line < lineCount; line++) {
    if (from[line] < 0 || seen.has(line)) continue;
    const row = new Set([line]);
    for (const k of row) for (const next of [...goOn(from[k]), ...goOn(to[k])]) row.add(next);
    for (const k of row) seen.add(k);
    const limited = [...row].filter((k) => isLimited[k] === 1);
    if (limited.length === 0) continue;
    const busiestIf = (conductor: number): number => {
      const square = (k: number): number => items[k].sides[0].perPu * items[k].conductors[conductor];
      return limited.reduce((a, b) => (square(b) > square(a) ? b : a));
    };
    found.push(...new Set([busiestIf(0), busiestIf(PHASES.length)]));
  }
  return found;
}
