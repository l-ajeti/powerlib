import { checkCharging } from "./checks/check-batteries.ts";
import { checkGrid } from "./checks/check-grid.ts";
import { checkPercent } from "./checks/check-line.ts";
import { checkLimits } from "./checks/check-limits.ts";
import { assumedForPhases, MOST_UNEVEN, refuseUnknownPhases } from "./checks/check-phases.ts";
import { checkProfiles } from "./checks/check-profiles.ts";
import { unevenPhases } from "./checks/check-result.ts";
import { converted, gistOf } from "./checks/findings.ts";
import { modelOf, type PowerFlowOptions, runPowerFlow } from "./engine.ts";
import { hasPhases } from "./model/phases.ts";
import { type MomentCalculator, quickly, withEngine } from "./moments.ts";
import type { BusId } from "./network/equipment.ts";
import { NetworkError } from "./network/errors.ts";
import { lookupIn, quoted, unknownFields } from "./network/names.ts";
import type { Network } from "./network/network.ts";
import { greatestCommonDivisor } from "./profiles/calendar.ts";
import type { Profiles } from "./profiles/profiles.ts";
import { buildTimetable, gapsIn, type Timetable } from "./profiles/timetable.ts";
import { Collector, emptyMoment, ENERGIES, type MomentValues } from "./results/collect-over-time.ts";
import { allHeldBack, heldBackByDirection, heldBackOver, withHeldBackAt } from "./results/held-back.ts";
import { batteriesOverTime, ownUseOver } from "./results/homes-over-time.ts";
import type { EngineResult, PowerFlowResult } from "./results/result-types.ts";
import type { HeldBackByDirection, Moment, TimeSeriesLimits, TimeSeriesResult } from "./results/time-series-types.ts";
import { withPositions } from "./tap-changers.ts";

export interface TimeSeriesOptions extends PowerFlowOptions {
  /** Values over time. With several sources, the first one that has a name counts for it. */
  profiles: Profiles | readonly Profiles[];
  /** Calculates only a part, such as from "2025-07-01" to "2025-07-31". Default: all steps. */
  from?: string | undefined;
  to?: string | undefined;
  /** What counts as too much. Default: a loading above 100%, voltages below 0.9 or above 1.1 pu, and phases over 2% uneven. */
  limits?: Partial<TimeSeriesLimits> | undefined;
  /** Calculates only one step in this many. It then also stands for the ones after it. Default 1. */
  every?: number | undefined;
  /** If all steps would take longer than this, it goes on with only one step in a few, evenly spread. Default: no limit. */
  longestMs?: number | undefined;
  /** Gets every moment that is calculated. This is the way to all results, because only the most important ones are kept. Default: nothing. */
  onMoment?: ((moment: Moment) => void) | undefined;
}

const DEFAULT_LIMITS: TimeSeriesLimits = { loadingPercent: 100, vmLowerPu: 0.9, vmUpperPu: 1.1, unbalancePercent: MOST_UNEVEN };
const MINUTES_PER_WEEK = 7 * 24 * 60;
const HELD_BACK = ENERGIES.indexOf("heldBackMwh");

/**
 * Calculates a grid over time, such as a year in steps of 15 minutes. Loads and generators follow the values that their
 * profile names, or that have their own name. Batteries charge by themselves, and everything else stays constant.
 *
 * Every moment gets the same results as from runPowerFlow. Taps that move by themselves start where the moment before has
 * left them.
 */
export function runTimeSeries(network: Network, options: TimeSeriesOptions): TimeSeriesResult {
  const { profiles, from, to, limits: given, every, longestMs, onMoment, ...single } = options;
  const limits = readLimits(given);
  refuseUnknownPhases(network);
  const [grid, sources] = [network.copy(), [profiles].flat()];
  const timetable = buildTimetable(grid, sources, { from, to });
  const { checks = true, engine } = single;
  // This also refuses a grid that cannot be right. Whether its loads fit only shows once they have their values.
  const known = checks ? checkGrid(timetable.rest) : undefined;

  const { calendar, first, end, hasValues } = timetable;
  const collector = new Collector(grid, limits, calendar);
  const newCalculator = (): MomentCalculator =>
    engine === undefined ? quickly(timetable, single) : withEngine(engine, timetable, single);
  const { failedAt, peaks, tapChangers, positionsAt, ...counts } = goThrough(
    timetable, newCalculator, collector, emptyMoment(grid), { every, longestMs, onMoment },
  );

  const networkAt = (time: string | number): Network => {
    const step = calendar.stepOf(time);
    if (!hasValues(step)) {
      const range = `They go from ${calendar.timeAt(0)} to ${calendar.timeAt(calendar.size - 1)}`;
      throw new NetworkError(`There are no values for ${quoted(time)}. ${range}, but some are missing.`);
    }
    return withPositions(timetable.networkAt(step), tapChangers, positionsAt(step));
  };
  const resultAt = (time: string | number): PowerFlowResult =>
    withHeldBackAt(timetable, calendar.stepOf(time), runPowerFlow(networkAt(time), single));

  const { all, months, buses, lines, transformers, threeWindingTransformers } = collector;
  const failure = failedAt < 0 ? undefined : resultAt(failedAt);
  let reason = failure?.converged === false ? failure.reason : "It has no solution that follows from the moment before.";
  // What is wrong with the values shows best where they, or the results, are the furthest from normal.
  const furthest = [...peaks, ...[all.lowestVoltage, all.highestVoltage, all.highestLoading].map((peak) => peak?.step)];
  const { warnings, cause } = known
    ? checkOverTime(grid, sources, timetable, known, furthest, (step) => (step === failedAt ? failure! : resultAt(step)))
    : { warnings: [], cause: undefined };
  if (cause !== undefined) reason = `${reason.split(" Probable cause: ")[0]} Probable cause: ${cause}`;
  const assumptions = hasPhases(grid) ? assumedForPhases(grid, modelOf(timetable.rest, single)) : [];
  const gaps = counts.hoursWithoutValues > 0 ? gapsIn(timetable) : [];
  const allSteps = Int32Array.from({ length: end - first }, (_, i) => first + i);
  const steps = gaps.length > 0 ? allSteps.filter(hasValues) : allSteps;
  const hasSupply = (bus: BusId): boolean => buses[bus].highest !== undefined;
  const batteries = batteriesOverTime(grid, timetable, steps, hasSupply);
  const heldBack = heldBackOver(timetable, steps, hasSupply);
  const ownUse = ownUseOver(grid, timetable, steps);
  let byDirection: { readonly heldBack: HeldBackByDirection | undefined } | undefined;
  return {
    ...all, ...counts, network: grid, limits, from: calendar.timeAt(first), to: calendar.timeAt(end - 1),
    stepMinutes: calendar.stepMinutes, steps: end - first, gaps,
    firstFailure: failure && { step: failedAt, time: calendar.timeAt(failedAt), reason },
    buses, lines, transformers, threeWindingTransformers, ...(batteries.length > 0 ? { batteries } : {}),
    ...(heldBack.length > 0 ? { heldBack } : {}), months, warnings,
    assumptions: [...assumptions, ...timetable.assumptions],
    bus: lookupIn("bus", buses),
    line: lookupIn("line", lines),
    transformer: lookupIn("transformer", transformers),
    threeWindingTransformer: lookupIn("three-winding transformer", threeWindingTransformers),
    battery: lookupIn("battery", batteries),
    ownUse(wanted) {
      const only = wanted && new Set(wanted.map((ref) => grid.buses.get(ref).id));
      return ownUse((bus) => hasSupply(bus) && (only?.has(bus) ?? true));
    },
    heldBackByDirection: () => (byDirection ??= { heldBack: heldBackByDirection(grid, sources, timetable, steps, hasSupply) }).heldBack,
    networkAt, resultAt,
  };
}

/**
 * Looks for values and results that are unlikely in a real grid. Results only get checked at a few steps, those below 0 or
 * undefined aside. The cause is a power that is much too large, if there is one.
 */
export function checkOverTime(
  network: Network, sources: readonly Profiles[], timetable: Timetable, known: ReturnType<typeof checkGrid>,
  steps: ReadonlyArray<number | undefined>, resultAt: (step: number) => PowerFlowResult,
): { warnings: string[]; cause: string | undefined } {
  const { messages, tooLarge } = checkProfiles(network, sources, timetable.found);
  const cause = messages.find((message) => tooLarge.some((label) => message.startsWith(`${label}: `)));
  const warnings = [
    ...(known.isConverted ? [] : known.causes), ...known.others, ...messages, ...checkCharging(network, timetable), ...checkLimits(network, timetable),
  ];
  const said = new Set(warnings.map(gistOf));
  for (const step of new Set(steps)) {
    if (step === undefined || step < 0) continue;
    const result = resultAt(step);
    // The hours above the limit say more about this.
    const counted = result.converged ? unevenPhases(network, result) : [];
    const more = result.warnings.filter((warning) => {
      return !said.has(gistOf(warning)) && !counted.includes(warning) && !tooLarge.some((label) => warning.startsWith(`${label}: pMw `));
    });
    warnings.push(...more.map((warning) => `At ${timetable.calendar.timeAt(step)}: ${warning}`));
    for (const warning of more) said.add(gistOf(warning));
  }
  return { warnings, cause };
}

interface AllSteps extends Pick<TimeSeriesResult, "calculated" | "every" | "hoursWithoutValues" | "hoursWithoutSolution"> {
  /** The first step without a solution, or -1. */
  readonly failedAt: number;
  /** The steps with the highest load, and with the highest power from generators that follow values. */
  readonly peaks: readonly number[];
  readonly tapChangers: MomentCalculator["tapChangers"];
  /** Where their taps were at a step. */
  positionsAt(step: number): readonly number[];
}

/** Calculates one step after the other, or only one in a few, and hands the results to the collector. */
function goThrough(
  timetable: Timetable, newCalculator: () => MomentCalculator, collector: Collector, values: MomentValues,
  { every = 1, longestMs = Infinity, onMoment }: Pick<TimeSeriesOptions, "every" | "longestMs" | "onMoment">,
): AllSteps {
  const { calendar, first, end, hasValues, loadAt, feedInAt } = timetable;
  if (!(Number.isInteger(every) && every > 0)) {
    throw new NetworkError(`every must be a whole number above 0, got ${quoted(every)}.`);
  }
  const calculator = newCalculator();
  const heldBackMwAt = allHeldBack(timetable);
  /** Whether a few steps spread over the rest have no solution either. */
  const isHopeless = (start: number): boolean => {
    const { solve } = newCalculator();
    const spread = Array.from({ length: 50 }, (_, i) => start + Math.floor(((end - start) * i) / 50));
    return !spread.some((step) => hasValues(step) && solve(step));
  };

  const hoursPerStep = calendar.stepMinutes / 60;
  /** Where the taps stood from these steps on. */
  const taps = [{ step: first, positions: calculator.positions }];
  const failed: number[] = [];
  let [calculated, hoursWithoutValues, hoursWithoutSolution, stride] = [0, 0, 0, every];
  let [highestLoad, highestFeedIn] = [{ step: -1, mw: 0 }, { step: -1, mw: 0 }];
  const start = Date.now();
  for (let block = first; block < end; ) {
    if (calculated > 0) stride = strideFor(end - block, stride, calculated, Date.now() - start, longestMs, calendar.stepMinutes);
    // With a mistake in the units, often nothing has a solution. Finding that out for every step would take minutes.
    if (calculated === 20 && failed.length === 20 && end - block > 100 * stride && isHopeless(block)) stride = end - block;
    const next = Math.min(block + stride, end);
    // The first step that has values stands for all others in its block that have them too.
    let [step, count] = [-1, 0];
    for (let i = next - 1; i >= block; i--) if (hasValues(i)) [step, count] = [i, count + 1];
    hoursWithoutValues += (next - block - count) * hoursPerStep;
    block = next;
    if (count === 0) continue;

    const isSolved = calculator.solve(step);
    calculated++;
    if (calculator.positions !== taps.at(-1)!.positions) taps.push({ step, positions: calculator.positions });
    if (isSolved) {
      calculator.measure(values);
      values.powerMw[HELD_BACK] = heldBackMwAt(step);
      collector.add(step, count * hoursPerStep, values);
    } else {
      hoursWithoutSolution += count * hoursPerStep;
      failed.push(step);
    }
    if (loadAt(step) > highestLoad.mw) highestLoad = { step, mw: loadAt(step) };
    if (feedInAt(step) > highestFeedIn.mw) highestFeedIn = { step, mw: feedInAt(step) };
    if (onMoment) show(onMoment, step, calendar.timeAt(step), () => withHeldBackAt(timetable, step, calculator.result()));
  }
  return {
    calculated, every: stride, hoursWithoutValues, hoursWithoutSolution, failedAt: failed[0] ?? -1,
    peaks: [highestLoad.step, highestFeedIn.step], tapChangers: calculator.tapChangers,
    positionsAt: (step) => (taps.filter((entry) => entry.step <= step).at(-1) ?? taps[0]).positions,
  };
}

export function readLimits(given: Partial<TimeSeriesLimits> = {}): TimeSeriesLimits {
  const limits = { ...DEFAULT_LIMITS, ...given };
  const { loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent } = limits;
  const problems = unknownFields(given, Object.keys(DEFAULT_LIMITS));
  for (const [field, value] of Object.entries({ loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent })) {
    if (!Number.isFinite(value)) problems.push(`${field} must be a number, got ${quoted(value)}.`);
    else if (field.startsWith("vm") && value > 2) {
      const example = value < 200 ? `${value}% is ${converted(value, 0.01)}` : "424 V where 400 V is usual is 1.06";
      problems.push(`${field} is ${value}. It is a share of the nominal voltage, so ${example}.`);
    }
  }
  checkPercent("loadingPercent", loadingPercent, (_rule, text) => problems.push(text));
  if (unbalancePercent > 0 && unbalancePercent < 0.1) {
    const share = `a share of ${unbalancePercent} is ${converted(unbalancePercent, 100)}`;
    problems.push(`unbalancePercent is ${unbalancePercent}. It is in percent, so ${share}.`);
  }
  if (vmLowerPu > vmUpperPu) problems.push(`vmLowerPu (${vmLowerPu}) is above vmUpperPu (${vmUpperPu}).`);
  if (problems.length > 0) throw new NetworkError(problems.map((problem) => `limits: ${problem}`));
  return limits;
}

/** How many steps to take at once from here on, so that the rest is done in time. */
function strideFor(
  left: number, stride: number, calculated: number, elapsedMs: number, longestMs: number, stepMinutes: number,
): number {
  const leftMs = longestMs - elapsedMs;
  const neededMs = (elapsedMs / calculated) * left;
  // After the first few moments, nobody knows yet how long one takes.
  if (elapsedMs < 0.02 * longestMs || neededMs / stride < leftMs) return stride;
  if (leftMs <= 0) return left;
  // Moments that are further apart take longer, because each one starts from the one before.
  let longer = Math.ceil(neededMs / (0.7 * leftMs));
  // Every time of the day and every day of the week has to come up equally often.
  const perWeek = MINUTES_PER_WEEK / greatestCommonDivisor(MINUTES_PER_WEEK, stepMinutes);
  while (greatestCommonDivisor(longer, perWeek) > 1) longer++;
  return Math.max(stride, longer);
}

/** Hands over one moment. Its results are only worked out if somebody reads them. */
function show(onMoment: (moment: Moment) => void, step: number, time: string, resultNow: () => EngineResult): void {
  let isOver = false;
  let result: PowerFlowResult | undefined;
  onMoment({
    step,
    time,
    get result() {
      if (isOver && result === undefined) throw new Error("The result of a moment has to be read inside of onMoment.");
      return (result ??= { warnings: [], ...resultNow() });
    },
  });
  isOver = true;
}
