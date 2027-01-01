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
import { WorstPlace } from "./worst-place.ts";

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
  const samples = busiestSteps(powers, values).map((i) => ({ at: values.at(i), numbers: new Float64Array(watched.size) }));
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

/** The values of all columns at all steps, and then how far each tap changer is from its start. */
interface AllValues {
  readonly steps: Int32Array;
  /** One row for each step. It starts with a 1, for what there is without any power. */
  readonly rows: Float64Array;
  /** The values in the row with this number. */
  at(i: number): Float64Array;
  readonly mean: Float64Array;
  readonly highest: Float64Array;
  readonly lowest: Float64Array;
}

function withTaps({ steps, valuesAt, positionsAt }: ValuesOverTime, { tapChangers }: RepeatedGrid): AllValues {
  const count = valuesAt(steps[0]).length;
  const width = count + tapChangers.length;
  const rows = new Float64Array(steps.length * (1 + width));
  const [mean, highest, lowest] = [new Float64Array(width), new Float64Array(width), new Float64Array(width)];
  for (let i = 0, at = 0; i < steps.length; i++) {
    const taps = tapChangers.length === 0 ? [] : positionsAt(steps[i]).map((position, k) => position - tapChangers[k].item.tapPos);
    rows[at++] = 1;
    for (const [column, value] of [...valuesAt(steps[i]), ...taps].entries()) {
      rows[at++] = value;
      // Taps are at their start in the state that everything else is added to.
      if (column < count) mean[column] += value / steps.length;
      highest[column] = Math.max(highest[column], value);
      lowest[column] = Math.min(lowest[column], value);
    }
  }
  return { steps, rows, at: (i) => rows.subarray(i * (1 + width) + 1, (i + 1) * (1 + width)), mean, highest, lowest };
}

/** Two rows: where the followers draw the most together, and where they feed in the most. */
function busiestSteps(powers: readonly PowerOnPhases[], { steps, at, mean }: AllValues): number[] {
  const mw = new Float64Array(mean.length);
  for (const { list, item, column, mwPerValue } of powers) mw[column] += (isDrawn(list) ? -1 : 1) * mwPerValue * item.scaling;
  let [drawn, fedIn] = [{ row: 0, mw: Infinity }, { row: 0, mw: -Infinity }];
  for (const row of steps.keys()) {
    const sum = at(row).reduce((total, value, column) => total + value * mw[column], 0);
    if (sum < drawn.mw) drawn = { row, mw: sum };
    if (sum > fedIn.mw) fedIn = { row, mw: sum };
  }
  return [drawn.row, fedIn.row];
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
  readonly #mostCandidates: number;
  /** How bad each value can get at most, with everything on its worst phase and at its highest power. */
  readonly #reach: Float64Array;
  /** Those that can be the worst ones. */
  #kept = new Int32Array(0);
  // From here on, only for those. All matrices have the same rows as the values have columns: first what there is without any
  // power, and then what changes with each column of values.
  /** What everything with a known phase changes. */
  #known: Float64Array = new Float64Array(0);
  readonly #unknown: Array<{ readonly number: number; readonly row: number; readonly ways: Float64Array[] }> = [];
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
    const all = this.#range.inOrder;
    const least = Math.max(...evenly.map((numbers) => Math.max(...all.map((i) => this.#badness(numbers, i)))));
    this.#kept = Int32Array.from(all.filter((i) => this.#badness(nothing, i) + this.#reach[i] > least - 1e-9));
    const rows = 1 + this.#values.mean.length;
    this.#known = new Float64Array(rows * this.#range.parts * this.#kept.length);
    this.#known.set(this.#pick(nothing, 1));
    this.#above = new Float64Array(rows * this.#kept.length);
    this.#above.set(Array.from(this.#kept, (i) => this.#badness(nothing, i)));
    this.#below = this.#above.slice();
  }

  /** Second round: takes what each power does to those that are left. */
  add({ number, column, factor, ways }: Effect): void {
    const row = 1 + column;
    if (number === undefined) addRow(this.#known, row, this.#pick(ways[0], factor), 1);
    else this.#unknown.push({ number, row, ways: ways.map((way) => this.#pick(way, factor)) });
    const width = this.#kept.length;
    for (let i = 0; i < width; i++) {
      const [above, below] = this.#most(ways, factor, this.#kept[i]);
      this.#above[row * width + i] += above;
      this.#below[row * width + i] += below;
    }
  }

  /** Finds out how bad each step can get. That is quick, because it only takes the worst place for each row. */
  finish(): void {
    const { steps, rows, mean } = this.#values;
    const [count, width] = [1 + mean.length, this.#kept.length];
    const rowsOf = (matrix: Float64Array): Float64Array[] =>
      Array.from({ length: count }, (_, row) => matrix.subarray(row * width, (row + 1) * width));
    const above = rowsOf(this.#above).map((row) => row.reduce((a, b) => Math.max(a, b), -Infinity));
    const below = rowsOf(this.#below).map((row) => row.reduce((a, b) => Math.min(a, b), Infinity));
    [this.#above, this.#below] = [new Float64Array(0), new Float64Array(0)];
    this.#limits = Float64Array.from(steps, (_, i) => {
      let limit = 0;
      for (let row = 0, at = i * count; row < count; row++, at++) limit += rows[at] * (rows[at] > 0 ? above[row] : below[row]);
      return limit;
    });
    this.#order = Int32Array.from(steps.keys()).sort((a, b) => this.#limits[b] - this.#limits[a] || a - b);
  }

  /** The worst steps with these phases, from the worst one on. */
  worstSteps(phases: ReadonlyArray<Phase | undefined>): Candidate[] {
    let found: Candidate[] = [];
    if (this.#kept.length === 0) return found;
    const matrix = this.#known.slice();
    for (const { number, row, ways } of this.#unknown) {
      const phase = phases[number];
      if (phase === undefined) for (const way of ways) addRow(matrix, row, way, 1 / ways.length);
      else addRow(matrix, row, ways[PHASES.indexOf(phase)], 1);
    }
    const { steps, rows, mean } = this.#values;
    const count = 1 + mean.length;
    const places = new WorstPlace(this.#range.parts, count, matrix);
    /** All steps that are worse than this are among those found so far. */
    let least = -Infinity;
    const keepTheWorst = (): void => {
      found.sort((a, b) => b.value - a.value || a.step - b.step);
      // The same value at two steps means that a day comes up again. The first one is enough then.
      found = found.filter(({ value }, i) => value !== found[i - 1]?.value).slice(0, this.#mostCandidates);
      if (found.length === this.#mostCandidates) least = found.at(-1)!.value;
    };
    for (const i of this.#order) {
      // All steps after this one are even better.
      if (this.#limits[i] <= least) break;
      const value = places.worstWith(rows, i * count, least);
      if (value <= least) continue;
      found.push({ step: steps[i], value });
      if (found.length === 2 * this.#mostCandidates) keepTheWorst();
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

function addTo(sums: Float64Array, numbers: Float64Array, factor: number): void {
  for (let i = 0; i < sums.length; i++) sums[i] += factor * numbers[i];
}

function addRow(matrix: Float64Array, row: number, numbers: Float64Array, factor: number): void {
  const first = row * numbers.length;
  for (let i = 0; i < numbers.length; i++) matrix[first + i] += factor * numbers[i];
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
