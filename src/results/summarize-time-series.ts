import { MOST_UNEVEN } from "../checks/check-phases.ts";
import { gistOf, short, shortList, withoutNumbers } from "../checks/findings.ts";
import { hasPhases } from "../model/phases.ts";
import { busName } from "../network/describe.ts";
import { NetworkError } from "../network/errors.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import {
  allAssumed, branchName, inVolts, limitedIn, loadedName, number, sayAssumed, sayWarnings, showTables, type SummaryOptions, type Table,
  unevenness, whyUnknown,
} from "./summarize.ts";
import { batteriesCompared, batteryLine, batteryTable, compareBatteries, type WorstMoments } from "./summarize-batteries.ts";
import { compareLimits, limitLine, limitsCompared, limitTable } from "./summarize-limits.ts";
import {
  CHECK_FIRST, type Compared, type Comparison, inOneText, sayWho, sideBySide, whatIsDifferent,
} from "./summarize-variants.ts";
import { countHours, inBrackets, inHours, inMwh, isSome, on, withoutDayOf } from "./time-in-words.ts";
import type { BusOverTime, Energy, Extreme, Gap, LoadedOverTime, Period, TimeSeriesResult } from "./time-series-types.ts";

type AtBus = NonNullable<Period["lowestVoltage"]>;

/** A grid over time, as one of several variants. */
export interface VariantOverTime {
  /** Starts every row about it, so it should be short. */
  readonly name: string;
  /** What is different in it, such as the notes from changeGrid. Empty if nothing is. */
  readonly notes: readonly string[];
  readonly result: TimeSeriesResult;
}

/** With equipment on a single phase, something can also be assumed about the neutral, and with batteries about those. */
export const whatIsAssumed = (networks: readonly Network[]): string =>
  `Assumed about ${networks.some((network) => hasPhases(network) || network.batteries.size > 0) ? "the grid and " : ""}the values over time:`;
/** The table of months only comes on request. */
const ON_REQUEST = ["months"];

const IN_WORDS: Readonly<Record<keyof Energy, string>> = {
  loadsMwh: "loads", unsuppliedMwh: "loads without supply", staticGeneratorsMwh: "static generators", generatorsMwh: "generators",
  fromExternalGridsMwh: "from external grids", toExternalGridsMwh: "into external grids", shuntsMwh: "shunts", lossesMwh: "losses",
  toBatteriesMwh: "into batteries", fromBatteriesMwh: "out of batteries", heldBackMwh: "held back by limits",
};

/**
 * Sums up a grid over time in a few lines, for an AI model or a log: for how many hours something is above its limit, the
 * worst moments, and the energy. The tables it can add are "months", "buses", "lines", "transformers", "batteries" and, if any
 * of them has a limit on its feed-in, "staticGenerators".
 */
export function summarizeTimeSeries(result: TimeSeriesResult, { show = [] }: SummaryOptions = {}): string {
  const { hours, network, assumptions } = result;
  const assumed = sayAssumed(allAssumed(network, assumptions, hours > 0 && hasPhases(network)), whatIsAssumed([network]));
  if (hours === 0) return [...withoutResults(result), ...assumed].join("\n");
  return [
    ...sayWarnings(problemsIn(result), result.hoursWithoutSolution > 0 ? "Solved only in part" : "Solved"),
    "", ...whatStandsOutOverTime(result, show), ...assumed, ...showResultsOverTime(result, show),
  ].join("\n");
}

/** The most important values, one kind of them in each line. */
export const whatStandsOutOverTime = (result: TimeSeriesResult, show: readonly string[]): string[] => [
  spanLine(result),
  loadingLine(result),
  voltageLine(result),
  ...phaseLine(result),
  energyLine(result),
  ...batteryLine({ result, worst: worstOf(result) }),
  ...limitLine(result),
  ...(show.includes("months") ? [] : monthLines(result)),
];

export const showResultsOverTime = (result: TimeSeriesResult, show: readonly string[]): string[] =>
  showTables(tablesOf(result), show, ON_REQUEST);

/** Compares variants of a grid over time, for an AI model or a log. They need the same limits. */
export const summarizeVariantsOverTime = (variants: readonly VariantOverTime[], options: SummaryOptions = {}): string =>
  inOneText(compareOverTime(variants, options));

export function compareOverTime(variants: readonly VariantOverTime[], { show = [] }: SummaryOptions): Comparison {
  const [{ limits }] = variants.map(({ result }) => result);
  if (variants.some(({ result }) => JSON.stringify(result.limits) !== JSON.stringify(limits))) {
    throw new NetworkError("These variants have different limits, so their hours cannot be compared.");
  }
  const { loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent } = limits;
  const solved = variants.filter(({ result }) => result.hours > 0);
  const onPhases = variants.some(({ result }) => hasPhases(result.network));
  const hasBatteries = variants.some(({ result }) => result.network.batteries.size > 0);
  const hasLimits = solved.some(({ result }) => result.heldBack !== undefined);
  const batteries = compareBatteries(solved.map(({ name, result }) => ({ name, result, worst: worstOf(result) })));
  const texts = (textsOf: (result: TimeSeriesResult) => readonly string[], from = variants) =>
    from.map(({ name, result }) => ({ name, texts: textsOf(result) }));
  const assumed = whatIsAssumed(variants.map(({ result }) => result.network));
  return {
    warnings: sayWho(CHECK_FIRST, texts(problemsIn, solved), variants.length),
    tables: [
      ...sayWho("", texts((result) => [spanLine(result)]), variants.length),
      [
        "variant", "what is different", `hours above ${loadingPercent}%`, "highest loading %", "lowest voltage pu",
        "highest voltage pu", `hours below ${vmLowerPu} pu`, `hours above ${vmUpperPu} pu`,
        ...(onPhases ? ["phases uneven by at most %", `hours above ${unbalancePercent}%`] : []), "MWh from external grids",
        "MWh into them", "losses MWh",
      ].join(" | "),
      ...variants.map((variant) => overview(variant, onPhases)),
      ...batteries,
      ...compareLimits(solved, batteries.length > 0),
      ...sideBySide(solved.map(({ name, result }) => ({ name, values: valuesOf(result, hasBatteries, hasLimits) })), show, { onRequest: ON_REQUEST }),
    ],
    assumed: sayWho(assumed, texts(({ network, hours, assumptions }) => allAssumed(network, assumptions, hours > 0 && onPhases)), variants.length),
  };
}

/** The values of each table that get compared. Those of batteries and limits only come if any variant has some. */
function valuesOf(result: TimeSeriesResult, hasBatteries: boolean, hasLimits: boolean): Record<TableName, Compared> {
  const { months, buses, lines, transformers, threeWindingTransformers } = tablesOf(result);
  const above = `hours above ${result.limits.loadingPercent}%`;
  const branches = (what: string, table: Table): Compared => ({
    ...table,
    title: `${what}: highest loading % (${above})`,
    // Without a loading, there is a word in place of the hours.
    textOf: ([, hours, highest]) => (Number.isNaN(Number(hours)) ? hours : `${highest} (${hours} h)`),
  });
  return {
    months: {
      ...months,
      title: `${above}, highest loading %, lowest to highest voltage pu`,
      textOf: ([, hours, highest, low, high]) => `${hours}, ${highest}, ${low} to ${high}`,
    },
    buses: {
      ...buses,
      title: "lowest to highest voltage pu",
      textOf: ([, low, , high]) => (high === undefined ? low : `${low} to ${high}`),
    },
    lines: branches("line", lines),
    transformers: branches("transformer", transformers),
    threeWindingTransformers: branches("three-winding transformer", threeWindingTransformers),
    ...(hasBatteries ? { batteries: batteriesCompared(result) } : {}),
    ...(hasLimits ? { staticGenerators: limitsCompared(result) } : {}),
  };
}

function overview({ name, notes, result }: VariantOverTime, onPhases: boolean): string {
  const { hours, network, highestLoading, lowestVoltage, highestVoltage, highestUnbalance, energy } = result;
  const start = [name, whatIsDifferent(notes)];
  if (hours === 0) return [...start, withoutResults(result)[0]].join(" | ");
  const loading = highestLoading &&
    `${percent(highestLoading)} ${branchOf(result, highestLoading)}${inBrackets(highestLoading)} ${on(highestLoading)}`;
  const atBus = (extreme: AtBus, when: string): string => `${busName(network, extreme.id)}${inBrackets(extreme)} ${when}`;
  const voltage = (extreme: AtBus): string => {
    const volts = onPhases ? ` (${inVolts(extreme.value, network.buses.get(extreme.id).vnKv, true)})` : "";
    return `${extreme.value.toFixed(4)}${volts} ${atBus(extreme, whenAt(result, extreme))}`;
  };
  // Without anything on a single phase, all three are the same.
  const uneven = highestUnbalance ? `${unevenness(highestUnbalance.value)} ${atBus(highestUnbalance, on(highestUnbalance))}` : "0";
  return [
    ...start, inHours(result.hoursOverloaded), loading ?? "unknown", voltage(lowestVoltage!), voltage(highestVoltage!),
    inHours(result.hoursBelow), inHours(result.hoursAbove), ...(onPhases ? [uneven, inHours(result.hoursUnbalanced)] : []),
    inMwh(energy.fromExternalGridsMwh), inMwh(energy.toExternalGridsMwh), inMwh(energy.lossesMwh),
  ].join(" | ");
}

const percent = ({ value }: Extreme): string => value.toFixed(1);
/** With its phase, or the neutral, for a table. */
const inCell = (value: string, { phase }: Extreme): string => (phase === undefined ? value : `${value} ${phase}`);

/** Some voltages never change, such as that of an external grid. */
const isConstant = ({ lowest, highest }: BusOverTime): boolean => highest!.value - lowest!.value < 1e-6;
const whenAt = ({ buses }: TimeSeriesResult, extreme: AtBus): string =>
  isConstant(buses[extreme.id]) ? "all the time" : on(extreme);

function worstOf({ buses, highestLoading, lowestVoltage, highestVoltage }: TimeSeriesResult): WorstMoments {
  const unlessConstant = (extreme: AtBus | undefined) => (extreme && !isConstant(buses[extreme.id]) ? extreme : undefined);
  return {
    "highest loading": highestLoading, "lowest voltage": unlessConstant(lowestVoltage),
    "highest voltage": unlessConstant(highestVoltage),
  };
}

const branchOf = ({ network }: TimeSeriesResult, { list, id }: NonNullable<Period["highestLoading"]>): string => {
  const item = network[list].get(id as never);
  return loadedName(network, { list, item });
};

function withoutResults({ from, to, firstFailure, warnings, gaps }: TimeSeriesResult): string[] {
  const span = `from ${from} to ${to}`;
  if (firstFailure === undefined) return [`Nothing was calculated, because ${span} there are always some values missing, in ${namesIn(gaps)}.`];
  const { reason } = firstFailure;
  const others = notIn(reason, warnings).map((warning) => `- ${warning}`);
  return [`No solution at any time ${span}. ${reason}`, ...(others.length > 0 ? ["Also check:", ...others] : [])];
}

/** Warnings that this text does not say already, maybe with the numbers of another moment. */
const notIn = (text: string, warnings: readonly string[]): string[] =>
  warnings.filter((warning) => !withoutNumbers(text).includes(gistOf(warning.replace(/^At .*?: (?=[A-Z])/, ""))));

/** The warnings, after the most important one: that some moments have no solution. */
export function problemsIn({ firstFailure, hoursWithoutSolution, hours, warnings }: TimeSeriesResult): string[] {
  if (firstFailure === undefined) return [...warnings];
  const { reason } = firstFailure;
  const all = inHours(hours + hoursWithoutSolution);
  return [
    `No solution in ${inHours(hoursWithoutSolution)} of ${all} hours, first ${on(firstFailure)}. ${reason} ` +
      "These hours count nowhere below.",
    ...notIn(reason, warnings),
  ];
}

const namesIn = (gaps: readonly Gap[]): string =>
  shortList([...new Set(gaps.flatMap(({ names }) => names))].map((name) => `"${name}"`));

/** Such as "2025-07-09 01:00 to 06:45". The day only comes twice if it is another one. */
const timesOf = ({ from, to }: Gap): string => (from === to ? from : `${from} to ${withoutDayOf(from, to)}`);

function spanLine({ from, to, steps, stepMinutes, every, hoursWithoutValues, gaps }: TimeSeriesResult): string {
  const all = `${countHours((steps * stepMinutes) / 60)} from ${from} to ${to}, in steps of ${stepMinutes} minutes.`;
  const spread = every === 1
    ? ""
    : ` To save time, only one step in ${every} is calculated, evenly spread. So the hours are estimates, and a peak can be missed.`;
  if (hoursWithoutValues === 0) return `${all}${spread}`;
  const missing = `because values are missing in ${namesIn(gaps)}: ${shortList(gaps.map(timesOf))}`;
  return `${all}${spread} This leaves out ${countHours(hoursWithoutValues)}, ${missing}.`;
}

/** Everything whose limit is known, and how much of it is used. */
function loadingsIn({ network, ...lists }: TimeSeriesResult): Array<{ name: string; hours: number; highest: Extreme }> {
  return limitedIn(network).flatMap(({ list, item }) => {
    const { highest, hoursOverloaded } = lists[list][item.id];
    return highest === undefined ? [] : [{ name: loadedName(network, { list, item }), hours: hoursOverloaded, highest }];
  });
}

function loadingLine(result: TimeSeriesResult): string {
  const items = loadingsIn(result);
  const why = whyUnknown(result.network, items.length);
  if (items.length === 0) return `Loading: unknown${why}.`;
  const above = `above ${result.limits.loadingPercent}%`;
  const over = items.filter(({ hours }) => hours > 0).sort((a, b) => b.hours - a.hours || b.highest.value - a.highest.value);
  const peak = (highest: Extreme): string => `${percent(highest)}%${inBrackets(highest)} ${on(highest)}`;
  const each = over.map(({ name, hours, highest }) => `${name} (${countHours(hours)}, highest ${peak(highest)})`);
  const next = items.sort((a, b) => b.highest.value - a.highest.value).slice(0, 3);
  const text = over.length > 0
    ? `${above} in ${countHours(result.hoursOverloaded)}: ${shortList(each)}`
    : `never ${above}, highest ${listed(next.map(({ name, highest }) => `${name} ${peak(highest)}`))}`;
  return `Loading: ${text}.${why === undefined ? "" : ` Unknown${why}.`}`;
}

function voltageLine(result: TimeSeriesResult): string {
  const { network, limits: { vmLowerPu, vmUpperPu }, lowestVoltage, highestVoltage, hoursBelow, hoursAbove } = result;
  const at = (extreme: AtBus): string => {
    const { id, value } = extreme;
    const inUnits = inVolts(value, network.buses.get(id).vnKv, hasPhases(network));
    return `${value.toFixed(4)} pu (${inUnits}) at ${busName(network, id)}${inBrackets(extreme)} ${whenAt(result, extreme)}`;
  };
  const beyond = (what: string, hours: number, field: "hoursBelow" | "hoursAbove"): string =>
    hours === 0 ? "" : ` ${what} pu in ${countHours(hours)}: ${worstBuses(result, field)}.`;
  const verdict = hoursBelow + hoursAbove === 0
    ? ` Always within ${vmLowerPu} to ${vmUpperPu} pu.`
    : `${beyond(`Below ${vmLowerPu}`, hoursBelow, "hoursBelow")}${beyond(`Above ${vmUpperPu}`, hoursAbove, "hoursAbove")}`;
  return `Voltage: from ${at(lowestVoltage!)} to ${at(highestVoltage!)}.${verdict}`;
}

/** The buses that are beyond a limit, from the most hours to the fewest. */
function worstBuses({ network, buses }: TimeSeriesResult, field: "hoursBelow" | "hoursAbove" | "hoursUnbalanced"): string {
  const furthest = ({ lowest, highest, highestUnbalance }: BusOverTime): number =>
    field === "hoursBelow" ? -lowest!.value : field === "hoursAbove" ? highest!.value : highestUnbalance!.value;
  const worst = buses.filter((bus) => bus[field] > 0).sort((a, b) => b[field] - a[field] || furthest(b) - furthest(a));
  return shortList(worst.map((bus) => `${busName(network, bus.id)} (${countHours(bus[field])})`));
}

/** How uneven the phases get, and for how long that is too much. */
function phaseLine(result: TimeSeriesResult): string[] {
  const { network, highestUnbalance, hoursUnbalanced, limits: { unbalancePercent } } = result;
  if (highestUnbalance === undefined) return [];
  const [most, where] = [`${unevenness(highestUnbalance.value)}%`, `at ${busName(network, highestUnbalance.id)} ${on(highestUnbalance)}`];
  const standard = `EN 50160 allows ${MOST_UNEVEN}%`;
  if (hoursUnbalanced === 0) return [`Phases: at most ${most} uneven, ${where} (${standard}).`];
  const hours = `${countHours(hoursUnbalanced)}: ${worstBuses(result, "hoursUnbalanced")}`;
  return [`Phases: more than ${unbalancePercent}% uneven in ${hours}. At most ${most}, ${where}. ${standard}.`];
}

function energyLine({ energy, highestPower }: TimeSeriesResult): string {
  const { lossesMwh, staticGeneratorsMwh, generatorsMwh, fromExternalGridsMwh } = energy;
  // What limits hold back has a line of its own.
  const parts = fieldsWithEnergy(energy).filter((field) => field !== "lossesMwh" && field !== "heldBackMwh").map((field) => {
    const peak = highestPower[field.slice(0, -1) as keyof typeof highestPower];
    return `${IN_WORDS[field]} ${number(energy[field]!)} MWh${peak ? ` (at most ${number(peak.value)} MW, ${on(peak)})` : ""}`;
  });
  const fedIn = staticGeneratorsMwh + generatorsMwh + fromExternalGridsMwh;
  const share = fedIn > 0 ? ` (${short((lossesMwh / fedIn) * 100)}% of what is fed in)` : "";
  return `Energy: ${[...parts, `losses ${inMwh(lossesMwh)} MWh${share}`].join(", ")}.`;
}

const fieldsWithEnergy = (energy: Energy): Array<keyof Energy> =>
  (Object.keys(IN_WORDS) as Array<keyof Energy>).filter((field) => isSome(energy[field] ?? 0));

/** Says in which months the hours beyond a limit are. */
function monthLines({ months, limits }: TimeSeriesResult): string[] {
  const { loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent } = limits;
  if (months.length < 2) return [];
  const line = (what: string, field: "hoursOverloaded" | "hoursBelow" | "hoursAbove" | "hoursUnbalanced"): string[] => {
    const some = months.filter((month) => month[field] > 0).map((month) => `${month.month} ${inHours(month[field])}`);
    return some.length === 0 ? [] : [`Hours ${what} by month: ${some.join(", ")}.`];
  };
  return [
    ...line(`above ${loadingPercent}%`, "hoursOverloaded"), ...line(`below ${vmLowerPu} pu`, "hoursBelow"),
    ...line(`above ${vmUpperPu} pu`, "hoursAbove"), ...line(`more than ${unbalancePercent}% uneven`, "hoursUnbalanced"),
  ];
}

type TableName = "months" | "buses" | "lines" | "transformers" | "threeWindingTransformers";

/** The second cell of each row about a line or transformer has the hours, and the third one the highest loading. */
function tablesOf(result: TimeSeriesResult): Record<TableName, Table> {
  const { network, limits: { loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent }, months, buses, energy } = result;
  const energies = fieldsWithEnergy(energy);
  const onPhases = hasPhases(network);
  const limited = new Set(limitedIn(network).map(({ item }) => item));
  const branches = (what: string, list: "lines" | "transformers" | "threeWindingTransformers"): Table => ({
    title: `${what}, hours above ${loadingPercent}%, highest loading %, when, losses MWh`,
    order: "with the most hours above the limit, then with the highest loading",
    rows: result[list].map(({ id, highest, hoursOverloaded, lossesMwh }: LoadedOverTime<number>) => {
      const item = network[list].get(id as never);
      const isKnown = highest !== undefined && limited.has(item);
      const cells = !item.inService
        ? ["out of service"]
        : isKnown ? [inHours(hoursOverloaded), inCell(percent(highest), highest), highest.time] : ["unknown", "unknown", "-"];
      if (item.inService) cells.push(inMwh(lossesMwh));
      return { cells: [branchName(network, item), ...cells], weight: isKnown ? hoursOverloaded * 1e4 + highest.value : 0 };
    }),
  });
  return {
    months: {
      title: [
        `month, hours above ${loadingPercent}%, highest loading %, lowest voltage pu, highest voltage pu`,
        `hours below ${vmLowerPu} pu, hours above ${vmUpperPu} pu`,
        ...(onPhases ? [`phases uneven by at most %, hours above ${unbalancePercent}%`] : []),
        ...energies.map((field) => `${IN_WORDS[field]} MWh`),
      ].join(", "),
      order: "with the most hours above the limit",
      rows: months.map((month) => {
        const { highestLoading, lowestVoltage, highestVoltage, highestUnbalance, hoursUnbalanced } = month;
        const voltages = [lowestVoltage, highestVoltage].map((extreme) => (extreme ? inCell(extreme.value.toFixed(4), extreme) : "-"));
        const uneven = onPhases ? [highestUnbalance ? unevenness(highestUnbalance.value) : "-", inHours(hoursUnbalanced)] : [];
        const cells = [
          inHours(month.hoursOverloaded), highestLoading ? inCell(percent(highestLoading), highestLoading) : "unknown", ...voltages,
          inHours(month.hoursBelow), inHours(month.hoursAbove), ...uneven, ...energies.map((field) => inMwh(month.energy[field]!)),
        ];
        return { cells: [month.month, ...cells], weight: month.hoursOverloaded };
      }),
    },
    buses: {
      title: [
        `bus, lowest voltage pu, when, highest voltage pu, when, hours below ${vmLowerPu} pu, hours above ${vmUpperPu} pu`,
        ...(onPhases ? [`phases uneven by at most %, when, hours above ${unbalancePercent}%`] : []),
      ].join(", "),
      order: "furthest from 1 pu",
      rows: buses.map((bus) => {
        const { id, lowest, highest, hoursBelow, hoursAbove, highestUnbalance, hoursUnbalanced } = bus;
        const name = busName(network, id);
        if (lowest === undefined || highest === undefined) return { cells: [name, "no voltage"], weight: 0 };
        const voltages = [lowest, highest].flatMap((extreme) => {
          return [inCell(extreme.value.toFixed(4), extreme), isConstant(bus) ? "always" : extreme.time];
        });
        const uneven = highestUnbalance ? [unevenness(highestUnbalance.value), highestUnbalance.time, inHours(hoursUnbalanced)] : [];
        const cells = [name, ...voltages, inHours(hoursBelow), inHours(hoursAbove), ...uneven];
        return { cells, weight: Math.max(1 - lowest.value, highest.value - 1) };
      }),
    },
    lines: branches("line", "lines"),
    transformers: branches("transformer", "transformers"),
    threeWindingTransformers: branches("three-winding transformer", "threeWindingTransformers"),
    ...(network.batteries.size > 0 ? { batteries: batteryTable(result) } : {}),
    ...(result.heldBack === undefined ? {} : { staticGenerators: limitTable(result) }),
  };
}
