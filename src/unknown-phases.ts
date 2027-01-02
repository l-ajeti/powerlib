import { checkGrid } from "./checks/check-grid.ts";
import { assumedForPhases, ON_PHASES, onUnknownPhases, type OnUnknownPhase } from "./checks/check-phases.ts";
import { shortList } from "./checks/findings.ts";
import { type PowerFlowOptions, runPowerFlow } from "./engine.ts";
import { inverterLevels, mostMvarOf, withoutCurves } from "./inverter-levels.ts";
import { phasesByChance, phasesInTurn } from "./model/arrange-phases.ts";
import { batteriesAsLoads, commonPhase } from "./model/batteries.ts";
import { atLimits } from "./model/feed-in-limits.ts";
import { PHASES } from "./model/phases.ts";
import { mvarByPower } from "./model/q-curve.ts";
import { ratedMvaOf } from "./model/rated-power.ts";
import { quickly, type RepeatedGrid, repeatedGrid } from "./moments.ts";
import type { Load, Phase, StaticGenerator } from "./network/equipment.ts";
import { NetworkError } from "./network/errors.ts";
import { tableOf } from "./network/grid-json.ts";
import { quoted } from "./network/names.ts";
import type { Network } from "./network/network.ts";
import type { Profiles } from "./profiles/profiles.ts";
import { buildTimetable, gapsIn, type Timetable } from "./profiles/timetable.ts";
import { emptyMoment } from "./results/collect-over-time.ts";
import { watchPhases } from "./results/measure-moment.ts";
import type { PhaseModel } from "./results/phase-flows.ts";
import type { TimeSeriesLimits } from "./results/time-series-types.ts";
import type { Arrangement, UnknownPhasesResult, WorstValues } from "./results/unknown-phases-types.ts";
import { badness, type Kind, KINDS, NO_SOLUTION, worse, worstFinder } from "./results/worst-values.ts";
import { careFor, searchWorst } from "./search-worst.ts";
import { shareColumns } from "./shared-columns.ts";
import { checkOverTime, readLimits, type TimeSeriesOptions } from "./time-series.ts";
import { hasCurves, type PowerOnPhases, type ValuesOverTime, worstStepsFinder } from "./worst-steps.ts";

export interface UnknownPhasesOptions extends Omit<PowerFlowOptions, "engine">, Pick<TimeSeriesOptions, "from" | "to" | "limits"> {
  /** How many times the phases are drawn. Default: 1000 for one moment, and 100 over time. */
  draws?: number | undefined;
  /** Values over time, as for runTimeSeries. Default: none, which calculates one moment. */
  profiles?: Profiles | readonly Profiles[] | undefined;
  /** If all draws would take longer than this, there are fewer of them, but at least 20. Default: no limit. */
  longestMs?: number | undefined;
  /**
   * Called before each draw with how many are done, and in between if one can take long. What comes first counts too: an even
   * spread, phases in turn, and all on the same one. An error from it stops the calculation. Default: nothing.
   */
  onDraw?: ((done: number) => void) | undefined;
}

/** With fewer, nothing could be said about 95 of 100. */
const FEWEST_DRAWS = 20;
/** Up to so many steps, such as the quarter hours of a day, all of them get calculated. */
const FEW_STEPS = 100;

/** The phase of each thing whose phase is unknown. Undefined stands for all three. */
type Phases = ReadonlyArray<Phase | undefined>;

/**
 * Finds out what equipment on an unknown phase can lead to. It draws the phases by chance many times, and also takes them in
 * turn along each street, and puts everything on the same one.
 *
 * Over time, it estimates every step of every draw, and only calculates those that can be the worst ones.
 */
export function runUnknownPhases(network: Network, options: UnknownPhasesOptions = {}): UnknownPhasesResult {
  const { draws: wanted, profiles, from, to, limits: given, longestMs = Infinity, onDraw, ...single } = options;
  const begin = Date.now();
  const limits = readLimits(given);
  const count = wanted ?? (profiles === undefined ? 1000 : 100);
  if (!(Number.isInteger(count) && count > 0)) throw new NetworkError(`draws must be a whole number above 0, got ${quoted(count)}.`);
  const original = network.copy();
  // At one moment, a limit on the feed-in only leaves a part of the power. Which part that is does not depend on any phase.
  const grid = profiles === undefined ? atLimits(original).grid : original;
  const unknown = onUnknownPhases(grid);
  if (unknown.length === 0) {
    throw new NetworkError('Nothing in service has "unknown" as its phase, so there is nothing to draw. runPowerFlow and runTimeSeries calculate such a grid.');
  }

  const sources = profiles === undefined ? [] : [profiles].flat();
  const timetable = profiles === undefined ? undefined : buildTimetable(grid, sources, { from, to });
  const known = single.checks === false ? undefined : checkGrid(timetable?.rest ?? grid);
  const sharing = sharingPhases(grid, unknown);
  const { rest, powers, columns } = splitPowers(grid, [...unknown, ...sharing], timetable);
  const repeated = repeatedGrid(rest, single);
  const start = repeated.tapChangers.map(({ item }) => item.tapPos);
  const positionsAt = timetable === undefined || start.length === 0 ? () => start : tapsOverTime(grid, sources, options);
  const over = valuesIn(timetable, columns, positionsAt);
  const draws: Arrangement[] = [];
  const mayStop = (): void => onDraw?.(draws.length);
  const worstWithAll = calculatorFor(repeated, rest, powers, over, timetable, single, mayStop);
  const worstWith = (phases: Phases): WorstValues => {
    mayStop();
    return worstWithAll([...phases, ...sharing.map(({ phaseWith }) => phaseWith(phases))]);
  };

  const arrange = (phases: Phases, worst: WorstValues): Arrangement => {
    let own: Network | undefined;
    return { ...worst, get network() { return (own ??= withPhases(original, unknown, phases)); } };
  };
  const spread = unknown.map(() => undefined);
  const evenly = arrange(spread, worstWith(spread));
  // Nothing is easier on a grid than an even spread. Without a solution for that, there is no need to search for others.
  const calculate = evenly.converged ? worstWith : () => NO_SOLUTION;
  const turns = inTurnAlongStreets(repeated.model as PhaseModel, rest, unknown, powers, timetable);
  const inTurn = arrange(turns, calculate(turns));
  const allOnOne = onOnePhase(grid, unknown).map(calculate).reduce(worse);
  const byChance = phasesByChance(unknown.map(({ list, item: { id, name } }) => `${list} ${name ?? id}`));
  const phasesOf: Phases[] = [];
  while (draws.length < count && (draws.length < FEWEST_DRAWS || Date.now() - begin < longestMs)) {
    const phases = byChance(draws.length);
    phasesOf.push(phases);
    draws.push(arrange(phases, calculate(phases)));
  }

  const aboutTime = (worst: WorstValues, phases: Phases): Pick<UnknownPhasesResult, "warnings" | "assumptions"> => {
    const steps = KINDS.map((kind) => worst[kind]?.step);
    const resultAt = (step: number) => runPowerFlow(withPhases(timetable!.networkAt(step), unknown, phases), single);
    return {
      warnings: known ? checkOverTime(grid, sources, timetable!, known, steps, resultAt).warnings : [],
      assumptions: [...assumedForPhases(grid, repeated.model), ...timetable!.assumptions],
    };
  };
  const resultOf = (those: readonly Arrangement[]): UnknownPhasesResult => {
    const middle = theMiddleOf(those);
    const typical = those[middle];
    const { warnings, assumptions } = timetable === undefined
      ? { assumptions: [], ...runPowerFlow(typical.network, single) }
      : aboutTime(typical, phasesOf[middle]);
    const result: UnknownPhasesResult = {
      network: original, limits, draws: those, typical, in95Of100: betterThan(those, 0.95), worst: betterThan(those, 1), inTurn, allOnOne,
      evenly, ...countBeyond(those, limits), warnings, assumptions,
      firstDraws: (most) => (most >= those.length ? result : resultOf(those.slice(0, Math.max(1, most)))),
    };
    return result;
  };
  return resultOf(draws);
}

const keyOf = ({ list, item }: { readonly list: string; readonly item: { readonly id: number } }): string => `${list} ${item.id}`;

/** Something on the phase of static generators at its bus. */
interface Sharing extends OnUnknownPhase {
  /** Where it is, given the phases of everything that is unknown. */
  phaseWith(phases: Phases): Phase | undefined;
}

/** All batteries whose phase depends on a draw, because they share it with static generators. */
function sharingPhases(grid: Network, unknown: readonly OnUnknownPhase[]): Sharing[] {
  const numberOf = new Map(unknown.map((each, number) => [keyOf(each), number]));
  return batteriesAsLoads(grid).filter(({ inService }) => inService).flatMap((item) => {
    const others = item.sharesWith.map((solar) => ({ phase: solar.phase, number: numberOf.get(keyOf({ list: "staticGenerators", item: solar })) }));
    if (others.every(({ number }) => number === undefined)) return [];
    const phaseWith = (phases: Phases): Phase | undefined =>
      commonPhase(others.map(({ phase, number }) => (number === undefined ? phase as Phase | undefined : phases[number])));
    return [{ list: "batteries", item, phaseWith }];
  });
}

/** A column that is worked out from another one, which has the number from. */
interface ExtraColumn {
  readonly from: number;
  valueFor(value: number): number;
}

/**
 * Takes the power of everything out of the grid that follows values or is on an unknown phase. What is on an unknown phase and
 * never changes follows a column with nothing but ones, which comes after those of the timetable. All extra ones come after it.
 */
function splitPowers(
  grid: Network, unknown: readonly OnUnknownPhase[], timetable: Timetable | undefined,
): { rest: Network; powers: PowerOnPhases[]; columns: ExtraColumn[] } {
  const rest = timetable?.rest ?? grid.copy();
  const constant = timetable?.columns.length ?? 0;
  const numberOf = new Map(unknown.map((each, number) => [keyOf(each), number]));
  const powers: PowerOnPhases[] = [];
  const addConstant = (from: OnUnknownPhase, number: number, mwPerValue: number, mvarPerValue: number): void => {
    powers.push({ ...from, number, column: constant, reactiveColumn: constant, size: "pMw", mwPerValue, mvarPerValue, mvarAlways: 0 });
  };
  for (const follower of timetable?.followers ?? []) {
    const number = numberOf.get(keyOf(follower));
    powers.push({ ...follower, number });
    if (number === undefined) continue;
    numberOf.delete(keyOf(follower));
    if (follower.mvarAlways === 0) continue;
    addConstant(unknown[number], number, 0, follower.mvarAlways);
    tableOf(rest, follower.list).update(follower.item.id, { qMvar: 0 });
  }
  for (const number of numberOf.values()) {
    const { list, item: { id } } = unknown[number];
    // With values over time, its energy can already have changed its power here. Over time, every battery follows values.
    const item = list === "batteries" ? unknown[number].item : tableOf(rest, list).get(id) as Load | StaticGenerator;
    addConstant({ list, item }, number, item.pMw, item.qMvar);
    const rated = "qCurve" in item && item.qCurve !== undefined ? { snMva: ratedMvaOf(item) } : {};
    tableOf(rest, list).update(id, { pMw: 0, qMvar: 0, ...(list === "batteries" ? {} : { mwhPerYear: undefined }), ...rated });
  }

  // The reactive power of "cosPhi(P)" only depends on the power. So it can follow values of its own.
  const columns = new Map<string, ExtraColumn & { readonly number: number }>();
  const all = powers.map((power): PowerOnPhases => {
    const { list, item, column: from, mwPerValue } = power;
    if (list !== "staticGenerators" || (item as StaticGenerator).qCurve !== "cosPhi(P)" || item.scaling === 0) return power;
    const [mw, ratedMva] = [mwPerValue * item.scaling, ratedMvaOf(rest.staticGenerators.get(item.id as StaticGenerator["id"]))];
    const key = [from, mw, ratedMva].join();
    const column = columns.get(key) ?? { from, number: constant + 1 + columns.size, valueFor: (value) => mvarByPower(ratedMva, value * mw) };
    columns.set(key, column);
    return { ...power, item: { ...item, qCurve: undefined } as StaticGenerator, reactiveColumn: column.number, mvarPerValue: 1 / item.scaling };
  });
  return { rest, powers: all, columns: [...columns.values()] };
}

/** The values of all columns at each step. One moment is a single step. */
function valuesIn(
  timetable: Timetable | undefined, extra: readonly ExtraColumn[], positionsAt: ValuesOverTime["positionsAt"],
): ValuesOverTime {
  const constant = timetable?.columns.length ?? 0;
  const values = new Float64Array(constant + 1 + extra.length);
  const valuesAt = (step: number): Float64Array => {
    if (timetable !== undefined) values.set(timetable.valuesAt(step));
    values[constant] = 1;
    extra.forEach(({ from, valueFor }, i) => void (values[constant + 1 + i] = valueFor(values[from])));
    return values;
  };
  if (timetable === undefined) return { steps: Int32Array.of(0), valuesAt, positionsAt };
  const { first, end, hasValues } = timetable;
  const steps = Int32Array.from({ length: end - first }, (_, i) => first + i).filter(hasValues);
  if (steps.length === 0) {
    const [{ from, to, names }] = gapsIn(timetable);
    throw new NetworkError(`From ${from} to ${to} there are always some values missing, in ${shortList(names.map(quoted))}.`);
  }
  return { steps, valuesAt, positionsAt };
}

/**
 * Where taps that move by themselves are at each step if everything is spread evenly. They go by what all three phases have in
 * common, so other phases hardly change it.
 */
function tapsOverTime(grid: Network, sources: readonly Profiles[], options: UnknownPhasesOptions): ValuesOverTime["positionsAt"] {
  const even = grid.copy();
  for (const list of ON_PHASES) {
    for (const { id, phase } of grid[list]) if (phase !== undefined) tableOf(even, list).update(id, { phase: ofAllPhases(list) });
  }
  const timetable = buildTimetable(even, sources, options);
  const calculator = quickly(timetable, options);
  const positions = new Map<number, readonly number[]>();
  for (let step = timetable.first; step < timetable.end; step++) {
    if (!timetable.hasValues(step)) continue;
    calculator.solve(step);
    positions.set(step, calculator.positions);
  }
  return (step) => positions.get(step)!;
}

/** Returns a function that finds out how bad it gets with some phases. */
function calculatorFor(
  repeated: RepeatedGrid, rest: Network, powers: readonly PowerOnPhases[], over: ValuesOverTime, timetable: Timetable | undefined,
  options: PowerFlowOptions, mayStop: () => void,
): (phases: Phases) => WorstValues {
  const { steps } = over;
  const limited = timetable?.limited ?? [];
  const isLong = steps.length > FEW_STEPS;
  const levels = isLong && hasCurves(repeated) ? inverterLevels(repeated, powers, over) : undefined;
  const measure = watchPhases(repeated.model as PhaseModel, repeated.solver, rest);
  const [moment, findWorst] = [emptyMoment(rest), worstFinder(rest)];
  const calculateAt = (step: number): WorstValues => {
    // In a town, a single step can take a second if inverters go by the voltage.
    if (steps.length > 1) mayStop();
    const found = (levels ?? repeated).solve(over.valuesAt(step), over.positionsAt(step));
    if (!("positions" in found)) return NO_SOLUTION;
    measure(moment);
    return findWorst(moment, timetable && { time: timetable.calendar.timeAt(step), step });
  };
  const follow = (phases: Phases): void => repeated.follow(powers.map((power) => {
    return power.number === undefined ? power : { ...power, item: { ...power.item, phase: phases[power.number] } as PowerOnPhases["item"] };
  }));
  const care = careFor({ hasCurves: levels !== undefined, hasLimits: limited.length > 0 });
  const finder = (): ReturnType<typeof worstStepsFinder> => {
    const shared = shareColumns(powers, over, limited);
    if (levels === undefined) return worstStepsFinder(repeated, rest, shared.powers, shared.over, care.candidates, mayStop);
    const plain = withoutCurves(rest, shared.powers);
    return worstStepsFinder(repeatedGrid(plain.grid, options), plain.grid, plain.powers, shared.over, care.candidates, mayStop, levels);
  };
  const worstSteps = isLong ? finder() : undefined;
  if (worstSteps === undefined) {
    return (phases) => {
      follow(phases);
      let worst = calculateAt(steps[0]);
      for (let i = 1; i < steps.length && worst.converged; i++) worst = worse(worst, calculateAt(steps[i]));
      return worst;
    };
  }
  const powersAt = comparable(powers, over, limited);
  return (phases) => {
    follow(phases);
    const candidates = worstSteps(phases);
    return searchWorst(candidates, care, powersAt, calculateAt) ?? calculateAt(steps[0]);
  };
}

/**
 * Returns the power in each column at a step, so that one can see how similar two steps are. With a limit, each roof has a column
 * of its own. All with the same sun still count together, because next to everything else, a single one would hardly count.
 *
 * Inverters that go by the voltage give as much reactive power as it takes, however little sun there is. But without any, they are
 * off. So a step just after sunset has less in common with one just before than their powers say.
 */
function comparable(
  powers: readonly PowerOnPhases[], { steps, valuesAt }: ValuesOverTime, limited: Timetable["limited"],
): (step: number) => Float64Array {
  const count = valuesAt(steps[0]).length;
  const [mwPerValue, mvarIfOn] = [new Float64Array(count), new Float64Array(count)];
  for (const { list, item, column, mwPerValue: mw } of powers) {
    mwPerValue[column] += Math.abs(mw * item.scaling);
    if (list === "staticGenerators" && mw !== 0) mvarIfOn[column] += mostMvarOf(item as StaticGenerator);
  }
  const sunOf = new Map(limited.map(({ does, could }) => [does, could]));
  const columns = Array.from(mwPerValue, (_, column) => sunOf.get(column) ?? column);
  const places = new Map([...new Set(columns)].map((column, i) => [column, i]));
  const placeOf = Int32Array.from(columns, (column) => places.get(column)!);
  const found = new Map<number, Float64Array>();
  return (step) => {
    let sums = found.get(step);
    if (sums === undefined) {
      found.set(step, (sums = new Float64Array(2 * places.size)));
      const values = valuesAt(step);
      for (let column = 0; column < values.length; column++) {
        sums[placeOf[column]] += values[column] * mwPerValue[column];
        if (values[column] !== 0) sums[places.size + placeOf[column]] += mvarIfOn[column];
      }
    }
    return sums;
  };
}

function withPhases(grid: Network, unknown: readonly OnUnknownPhase[], phases: Phases): Network {
  const copy = grid.copy();
  unknown.forEach(({ list, item: { id } }, i) => tableOf(copy, list).update(id, { phase: phases[i] ?? ofAllPhases(list) }));
  return copy;
}

/** What stands for all three phases in each list. */
const ofAllPhases = (list: OnUnknownPhase["list"]): "all" | undefined => (list === "batteries" ? "all" : undefined);

/** Loads, generation and batteries each get their phases in turn. What is on a known phase counts too. */
function inTurnAlongStreets(
  model: PhaseModel, rest: Network, unknown: readonly OnUnknownPhase[], powers: readonly PowerOnPhases[], timetable: Timetable | undefined,
): Phase[] {
  /** The highest power of everything that follows values. */
  const highestMw = new Map(powers.filter(({ mwPerValue }) => mwPerValue !== 0).map((power) => {
    return [keyOf(power), Math.abs(power.mwPerValue * power.item.scaling) * (timetable?.columns[power.column]?.highest ?? 1)];
  }));
  const phases = new Map<string, Phase>();
  const wanted = new Set(unknown.map(keyOf));
  for (const list of ON_PHASES) {
    const all: Iterable<OnUnknownPhase["item"]> = list === "batteries" ? batteriesAsLoads(rest) : rest[list];
    const here = [...all].filter((item) => item.inService && item.phase !== undefined && (item.phase !== "unknown" || wanted.has(keyOf({ list, item }))));
    const found = phasesInTurn(model, here.map((item) => ({
      bus: item.bus, phase: item.phase === "unknown" ? undefined : item.phase, mw: highestMw.get(keyOf({ list, item })) ?? Math.abs(item.pMw * item.scaling),
    })));
    here.forEach((item, i) => phases.set(keyOf({ list, item }), found[i]));
  }
  return unknown.map((each) => phases.get(keyOf(each))!);
}

/** All ways to put all loads on one phase, and all else on one. Without anything on a known phase, the first one does not matter. */
function onOnePhase(grid: Network, unknown: readonly OnUnknownPhase[]): Phases[] {
  const isKnown = ({ inService, phase }: OnUnknownPhase["item"]): boolean => inService && phase !== undefined && phase !== "unknown";
  const hasKnown = [...grid.loads, ...grid.staticGenerators, ...batteriesAsLoads(grid)].some(isKnown);
  const ofLoads = hasKnown ? PHASES : PHASES.slice(0, 1);
  const hasBoth = new Set(unknown.map(({ list }) => list === "loads")).size > 1;
  return ofLoads.flatMap((one) => (hasBoth ? PHASES : [one]).map((other) => unknown.map(({ list }) => (list === "loads" ? one : other))));
}

/** For each value, the draw that is worse than this share of all. */
function betterThan(draws: readonly WorstValues[], share: number): WorstValues {
  const place = Math.ceil(share * draws.length - 1e-9) - 1;
  const at = (kind: Kind): WorstValues => [...draws].sort((a, b) => badness(kind, a) - badness(kind, b))[place];
  if (!at("lowestVoltage").converged) return NO_SOLUTION;
  return { converged: true, ...Object.fromEntries(KINDS.map((kind) => [kind, at(kind)[kind]])) } as WorstValues;
}

/** How many draws are beyond each limit. */
function countBeyond(draws: readonly WorstValues[], { loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent }: TimeSeriesLimits) {
  const countOf = (isBeyond: (draw: WorstValues) => boolean): number => draws.filter(isBeyond).length;
  return {
    drawsBelow: countOf(({ lowestVoltage }) => lowestVoltage !== undefined && lowestVoltage.value < vmLowerPu),
    drawsAbove: countOf(({ highestVoltage }) => highestVoltage !== undefined && highestVoltage.value > vmUpperPu),
    drawsOverloaded: countOf(({ busiestLine, busiestTransformer }) =>
      Math.max(busiestLine?.value ?? 0, busiestTransformer?.value ?? 0) > loadingPercent),
    drawsUnbalanced: countOf(({ highestUnbalance }) => highestUnbalance !== undefined && highestUnbalance.value > unbalancePercent),
    drawsWithoutSolution: countOf(({ converged }) => !converged),
  };
}

/** The draw that is the closest to the middle in all values together. */
function theMiddleOf(draws: readonly WorstValues[]): number {
  // Values that only differ by rounding share a rank.
  const ranks = KINDS.map((kind) => {
    const values = draws.map((draw) => Number(badness(kind, draw).toPrecision(7)));
    const sorted = [...values].sort((a, b) => a - b);
    return values.map((value) => (sorted.indexOf(value) + sorted.lastIndexOf(value)) / 2);
  });
  const middle = (draws.length - 1) / 2;
  const distances = draws.map((_, i) => ranks.reduce((sum, ofKind) => sum + (ofKind[i] - middle) ** 2, 0));
  return distances.indexOf(Math.min(...distances));
}
