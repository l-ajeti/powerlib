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
import { type Factors, withoutZeros, WorstPlace } from "./worst-place.ts";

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

/** How many steps to return for each kind of value. */
export interface MostSteps {
  readonly most: number;
  /**
   * At least so many of them are from steps at which more power comes in than on average, and as many from the others, even if all
   * on one side look worse. Estimates are off in opposite directions there. Those that are far from the worst one do not count.
   */
  readonly ofEachSide: number;
}

/** Estimates are off by more the further a step is from the mean of all, but by less than this share of that. */
const MOST_OFF = 0.25;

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
 *
 * In a town where every home is different, this can take many seconds. So it calls mayStop now and then. An error from that stops it.
 */
export function worstStepsFinder(
  grid: RepeatedGrid, network: Network, powers: readonly PowerOnPhases[], over: ValuesOverTime, most: MostSteps,
  mayStop: () => void = () => {},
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
  const fedIn = powerComingIn(powers, values);
  const average = fedIn.reduce((sum, mw) => sum + mw, 0) / fedIn.length;
  const busiest = [-1, 1].map((sign) => fedIn.reduce((found, mw, i) => (sign * mw > sign * fedIn[found] ? i : found), 0));
  const samples = busiest.map((i) => ({ at: inColumns(values.rows[i], start.length), numbers: new Float64Array(watched.size) }));
  const estimates = KINDS.map((kind) => new Estimate(watched.ranges[kind], values, most));
  near.forEachEffect((effect) => {
    const { number, column, factor, ways, even } = effect;
    addTo(nothing, number === undefined ? ways[0] : even, -factor * start[column]);
    for (const { at, numbers } of samples) addTo(numbers, even, factor * at[column]);
    for (const estimate of estimates) estimate.consider(effect);
  });
  for (const { numbers } of samples) addTo(numbers, nothing, 1);
  for (const estimate of estimates) estimate.select(nothing, samples.map(({ numbers }) => numbers));
  mayStop();
  near.forEachEffect((effect) => {
    for (const estimate of estimates) estimate.add(effect);
  });
  const sunny = new Set(values.steps.filter((_, i) => fedIn[i] > average));
  for (const estimate of estimates) {
    mayStop();
    estimate.finish(sunny);
  }
  return (phases) => Object.fromEntries(KINDS.map((kind, i) => {
    mayStop();
    return [kind, estimates[i].worstSteps(phases)];
  })) as Record<Kind, Candidate[]>;
}

/** Whether the grid has inverters that set their reactive power by the voltage. Estimates leave out what they do. */
export const hasCurves = ({ model }: RepeatedGrid): boolean => model.inverters.some((here) => here !== undefined);

/** What one power, or one step of a tap changer, changes in everything that is watched, per value in a column. */
interface Effect {
  readonly number: number | undefined;
  readonly column: number;
  readonly factor: number;
  /** On L1, L2 and L3 if the phase is unknown. Otherwise, there is only one way. Powers at the same bus have the same ones. */
  readonly ways: Ways;
  /** The same if the power is spread evenly over all three phases. */
  readonly even: Float64Array;
}

type Ways = readonly Float64Array[];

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
        /** What 1 pu more changes: on a phase that nobody knows, on each of them, and if it is spread evenly. */
        const effectsOf = (power: Float64Array) => {
          const unknown: Ways = PHASES.map((_, k) => {
            power[first + k] = 1;
            respond(p, q, moves);
            power[first + k] = 0;
            return watched.numbersFor(moves);
          });
          const even: Ways = [unknown[0].map((one, i) => (one + unknown[1][i] + unknown[2][i]) / 3)];
          return { unknown, on: new Map<Phase | undefined, Ways>([...PHASES.map((phase, k) => [phase, [unknown[k]]] as const), [undefined, even]]) };
        };
        const active = effectsOf(p);
        const reactive = here.some((power) => mvarPerValueOf(power) !== 0) ? effectsOf(q) : undefined;
        for (const power of here) {
          const { list, item, number, column, reactiveColumn, mwPerValue } = power;
          const phase = ("phase" in item ? item.phase : undefined) as Phase | undefined;
          // Powers are in per unit of a third of baseMva.
          const perMw = ((isDrawn(list) ? -1 : 1) * item.scaling * PHASES.length) / baseMva;
          const parts = [[column, mwPerValue, active], [reactiveColumn, mvarPerValueOf(power), reactive]] as const;
          for (const [from, amount, effects] of parts) {
            if (amount === 0 || effects === undefined) continue;
            const ways = number === undefined ? effects.on.get(phase)! : effects.unknown;
            use({ number, column: from, factor: perMw * amount, ways, even: effects.on.get(undefined)![0] });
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

/** The values of all columns at all steps, and then how far each tap changer is from its start. */
interface AllValues {
  readonly steps: Int32Array;
  /** For each step. Row 0 has a 1, for what there is without any power. So each column has the number of its row less 1. */
  readonly rows: readonly Factors[];
  readonly mean: Float64Array;
  readonly highest: Float64Array;
  readonly lowest: Float64Array;
}

function withTaps({ steps, valuesAt, positionsAt }: ValuesOverTime, { tapChangers }: RepeatedGrid): AllValues {
  const count = valuesAt(steps[0]).length;
  const width = count + tapChangers.length;
  const [mean, highest, lowest] = [new Float64Array(width), new Float64Array(width), new Float64Array(width)];
  const all = new Float64Array(1 + width);
  const rows = Array.from(steps, (step) => {
    all[0] = 1;
    all.set(valuesAt(step), 1);
    if (tapChangers.length > 0) all.set(positionsAt(step).map((position, k) => position - tapChangers[k].item.tapPos), 1 + count);
    const factors = withoutZeros(all);
    for (let i = 1; i < factors.rows.length; i++) {
      const [column, value] = [factors.rows[i] - 1, factors.values[i]];
      // Taps are at their start in the state that everything else is added to.
      if (column < count) mean[column] += value / steps.length;
      highest[column] = Math.max(highest[column], value);
      lowest[column] = Math.min(lowest[column], value);
    }
    return factors;
  });
  return { steps, rows, mean, highest, lowest };
}

/** The values in all columns at one step. */
function inColumns({ rows, values }: Factors, width: number): Float64Array {
  const all = new Float64Array(1 + width);
  rows.forEach((row, i) => (all[row] = values[i]));
  return all.subarray(1);
}

/** What all followers together feed in at each step, in MW. It is below 0 where they draw more. */
function powerComingIn(powers: readonly PowerOnPhases[], { rows: all, mean }: AllValues): number[] {
  const mw = new Float64Array(1 + mean.length);
  for (const { list, item, column, mwPerValue } of powers) mw[1 + column] += (isDrawn(list) ? -1 : 1) * mwPerValue * item.scaling;
  return all.map(({ rows, values }) => values.reduce((total, value, i) => total + value * mw[rows[i]], 0));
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
  /** The numbers of all values, with those of neighbours close to each other. */
  readonly inOrder: readonly number[];
}

/** Estimates one kind of value at every step. */
class Estimate {
  readonly #range: Range;
  readonly #values: AllValues;
  readonly #most: MostSteps;
  /** How bad each value can get at most, with everything on its worst phase and at its highest power. */
  readonly #reach: Float64Array;
  /** Those that can be the worst ones. */
  #kept = new Int32Array(0);
  // From here on, only for those. All matrices have the same rows as the values have columns: first what there is without any
  // power, and then what changes with each column of values.
  /** What everything with a known phase changes. */
  #known: Float64Array = new Float64Array(0);
  readonly #unknown: Array<{ readonly number: number; readonly row: number; readonly factor: number; readonly ways: Ways }> = [];
  /** The most that everything together can add for a value above 0, and the same for a value below 0. */
  #above: Float64Array = new Float64Array(0);
  #below: Float64Array = new Float64Array(0);
  /** Steps from the worst one to the best one by that measure, and how bad each of them can get. */
  #order = new Int32Array(0);
  #limits = new Float64Array(0);
  /** Those at which more power comes in than on average, and all others, in the same order. */
  #sides: ReadonlyArray<{ readonly order: Int32Array; has(step: number): boolean }> = [];
  /** What was worked out for the powers at a bus. All of them need the same. */
  readonly #extremes = new WeakMap<Ways, { readonly most: Float64Array; readonly least: Float64Array }>();
  readonly #picked = new WeakMap<Ways, Ways>();

  constructor(range: Range, values: AllValues, most: MostSteps) {
    this.#range = range;
    this.#values = values;
    this.#most = most;
    this.#reach = new Float64Array(range.count);
  }

  /** First round: adds up how much each power can do. */
  consider({ column, factor, ways }: Effect): void {
    const [highest, lowest] = [this.#values.highest[column], this.#values.lowest[column]];
    const [above, below] = this.#extremesOf(ways, factor);
    for (let i = 0; i < this.#reach.length; i++) this.#reach[i] += Math.max(highest * (factor * above[i]), lowest * (factor * below[i]));
  }

  /** Leaves out what can never be the worst. With any phases, something is at least as bad as if everything was spread evenly. */
  select(nothing: Float64Array, evenly: readonly Float64Array[]): void {
    const all = this.#range.inOrder;
    const least = Math.max(...evenly.map((numbers) => Math.max(...all.map((i) => this.#badness(numbers, i)))));
    this.#kept = Int32Array.from(all.filter((i) => this.#badness(nothing, i) + this.#reach[i] > least - 1e-9));
    const rows = 1 + this.#values.mean.length;
    this.#known = new Float64Array(rows * this.#range.parts * this.#kept.length);
    this.#known.set(this.#pick(nothing));
    this.#above = new Float64Array(rows * this.#kept.length);
    this.#above.set(Array.from(this.#kept, (i) => this.#badness(nothing, i)));
    this.#below = this.#above.slice();
  }

  /** Second round: takes what each power does to those that are left. */
  add({ number, column, factor, ways }: Effect): void {
    const row = 1 + column;
    const picked = this.#picked.get(ways) ?? ways.map((way) => this.#pick(way));
    this.#picked.set(ways, picked);
    if (number === undefined) addRow(this.#known, row, picked[0], factor);
    else this.#unknown.push({ number, row, factor, ways: picked });
    const width = this.#kept.length;
    const [above, below] = this.#extremesOf(ways, factor);
    for (let i = 0; i < width; i++) {
      this.#above[row * width + i] += factor * above[this.#kept[i]];
      this.#below[row * width + i] += factor * below[this.#kept[i]];
    }
  }

  /** Finds out how bad each step can get, with everything on the phase that is the worst for a place. */
  finish(sunny: ReadonlySet<number>): void {
    const { steps, rows, mean } = this.#values;
    const places = this.#kept.length === 0 ? undefined : new WorstPlace(1, 1 + mean.length, this.#above, this.#below);
    [this.#above, this.#below] = [new Float64Array(0), new Float64Array(0)];
    this.#limits = Float64Array.from(rows, (factors) => places?.worstWith(factors, -Infinity) ?? -Infinity);
    this.#order = Int32Array.from(steps.keys()).sort((a, b) => this.#limits[b] - this.#limits[a] || a - b);
    this.#sides = [true, false].map((isSunny) => {
      const has = (step: number): boolean => sunny.has(step) === isSunny;
      return { order: this.#order.filter((i) => has(steps[i])), has };
    });
  }

  /** The worst steps with these phases, from the worst one on. */
  worstSteps(phases: ReadonlyArray<Phase | undefined>): Candidate[] {
    if (this.#kept.length === 0) return [];
    const matrix = this.#known.slice();
    for (const { number, row, factor, ways } of this.#unknown) {
      const phase = phases[number];
      if (phase === undefined) for (const way of ways) addRow(matrix, row, way, factor, 1 / ways.length);
      else addRow(matrix, row, ways[PHASES.indexOf(phase)], factor);
    }
    const { mean } = this.#values;
    const places = new WorstPlace(this.#range.parts, 1 + mean.length, matrix);
    const { most, ofEachSide } = this.#most;
    const found = this.#worstOf(this.#order, places, most, -Infinity);
    // If the list is not full, it has all of them.
    if (ofEachSide === 0 || found.length < most) return found;
    const worst = found[0].value;
    const least = worst - MOST_OFF * (worst - places.worstWith(withoutZeros(Float64Array.of(1, ...mean)), -Infinity));
    const more = this.#sides.flatMap(({ order, has }) => {
      const those = found.filter(({ step }) => has(step));
      return those.length >= ofEachSide ? [] : this.#worstOf(order, places, ofEachSide, least).slice(those.length);
    });
    return more.length === 0 ? found : [...found, ...more].sort(fromTheWorst);
  }

  /** The worst ones of these steps, as long as they are worse than least. The steps are in the order of how bad they can get. */
  #worstOf(order: Int32Array, places: WorstPlace, most: number, least: number): Candidate[] {
    const { steps, rows } = this.#values;
    let found: Candidate[] = [];
    const keepTheWorst = (): void => {
      found.sort(fromTheWorst);
      // The same value at two steps means that a day comes up again. The first one is enough then.
      found = found.filter(({ value }, i) => value !== found[i - 1]?.value).slice(0, most);
      // All that are worse than this are among those found so far.
      if (found.length === most) least = found.at(-1)!.value;
    };
    for (const i of order) {
      // All steps after this one are even better.
      if (this.#limits[i] <= least) break;
      const value = places.worstWith(rows[i], least);
      if (value <= least) continue;
      found.push({ step: steps[i], value });
      if (found.length === 2 * most) keepTheWorst();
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

  /** What times the factor is the most that a power can add to each of the values: per value above 0, and per value below 0. */
  #extremesOf(ways: Ways, factor: number): readonly [above: Float64Array, below: Float64Array] {
    let found = this.#extremes.get(ways);
    if (found === undefined) {
      const { count, parts } = this.#range;
      found = { most: new Float64Array(count).fill(-Infinity), least: new Float64Array(count).fill(Infinity) };
      for (const way of ways) {
        for (let i = 0; i < count; i++) {
          const each = this.#badness(way, i);
          found.most[i] = Math.max(found.most[i], each);
          found.least[i] = Math.min(found.least[i], parts === 1 ? each : -each);
        }
      }
      this.#extremes.set(ways, found);
    }
    return factor > 0 ? [found.most, found.least] : [found.least, found.most];
  }

  /** The numbers of those that are left, turned so that more is worse. */
  #pick(numbers: Float64Array): Float64Array {
    const { first, parts, sign } = this.#range;
    const picked = new Float64Array(parts * this.#kept.length);
    for (let i = 0; i < picked.length; i++) picked[i] = sign * numbers[first + parts * this.#kept[Math.floor(i / parts)] + (i % parts)];
    return picked;
  }
}

const fromTheWorst = (one: Candidate, other: Candidate): number => other.value - one.value || one.step - other.step;

function addTo(sums: Float64Array, numbers: Float64Array, factor: number): void {
  for (let i = 0; i < sums.length; i++) sums[i] += factor * numbers[i];
}

function addRow(matrix: Float64Array, row: number, numbers: Float64Array, factor: number, share = 1): void {
  const first = row * numbers.length;
  for (let i = 0; i < numbers.length; i++) matrix[first + i] += share * (factor * numbers[i]);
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

  const positions = alongStreets(model);
  let size = 0;
  /** Takes the position of each value, and its phase or conductor. Values with the same one are more alike. */
  const range = (values: ReadonlyArray<{ position: number; k: number }>, parts: 1 | 2, sign: 1 | -1 = 1): Range => {
    const first = size;
    size += parts * values.length;
    const inOrder = [...values.keys()].sort((a, b) => values[a].k - values[b].k || values[a].position - values[b].position);
    return { first, count: values.length, parts, sign, inOrder };
  };
  const currentsIn = (some: readonly LoadedItem[]) => some.flatMap(({ sides, conductors }) => sides.flatMap(({ parts: [[branch]] }) => {
    const position = Math.max(positions[from[branch]], positions[to[branch]]);
    return conductors.map((_, k) => ({ position, k }));
  }));
  const highestVoltage = range(places.flatMap((place) => PHASES.map((_, k) => ({ position: positions[place], k }))), 1);
  const ranges = {
    highestVoltage, lowestVoltage: { ...highestVoltage, sign: -1 as const },
    highestUnbalance: range(places.map((place) => ({ position: positions[place], k: 0 })), 2),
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

/** Where each place comes on a walk through the grid that follows one street after the other. Neighbours are close to each other. */
function alongStreets({ nodeCount, branches: { from, to, count } }: PhaseModel): Int32Array {
  const next = Array.from({ length: nodeCount / PHASES.length }, (): number[] => []);
  for (let k = 0; k < count; k++) {
    if (from[k] < 0 || to[k] < 0) continue;
    next[from[k]].push(to[k]);
    next[to[k]].push(from[k]);
  }
  const positions = new Int32Array(next.length).fill(-1);
  let passed = 0;
  for (const begin of next.keys()) {
    const ahead = [begin];
    while (ahead.length > 0) {
      const place = ahead.pop()!;
      if (positions[place] >= 0) continue;
      positions[place] = passed++;
      ahead.push(...next[place]);
    }
  }
  return positions;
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
