import { gistOf, short, shortList, withoutNumbers } from "../checks/findings.ts";
import { busName } from "../network/describe.ts";
import { NetworkError } from "../network/errors.ts";
import { listed } from "../network/names.ts";
import {
  branchName, limitedIn, loadedName, number, showTables, type SummaryOptions, type Table, whyUnknown,
} from "./summarize.ts";
import { type Compared, sayWho, sideBySide, whatIsDifferent } from "./summarize-variants.ts";
import type { BusOverTime, Energy, Extreme, Gap, LoadedOverTime, Period, TimeSeriesResult } from "./time-series-types.ts";

/** A grid over time, as one of several variants. */
export interface VariantOverTime {
  /** Starts every row about it, so it should be short. */
  readonly name: string;
  /** What is different in it, such as the notes from changeGrid. Empty if nothing is. */
  readonly notes: readonly string[];
  readonly result: TimeSeriesResult;
}

const CHECK = "check this before you trust the numbers:";
const ASSUMED = "Assumed about the values over time:";
/** The table of months only comes on request. */
const ON_REQUEST = ["months"];

const IN_WORDS: Readonly<Record<keyof Energy, string>> = {
  loadsMwh: "loads", unsuppliedMwh: "loads without supply", staticGeneratorsMwh: "static generators", generatorsMwh: "generators",
  fromExternalGridsMwh: "from external grids", toExternalGridsMwh: "into external grids", shuntsMwh: "shunts", lossesMwh: "losses",
};

/**
 * Sums up a grid over time in a few lines, for an AI model or a log: for how many hours something is above its limit, the
 * worst moments, and the energy. The tables it can add are "months", "buses", "lines" and "transformers".
 */
export function summarizeTimeSeries(result: TimeSeriesResult, { show = [] }: SummaryOptions = {}): string {
  const { hours, assumptions } = result;
  const assumed = assumptions.length === 0 ? [] : ["", ASSUMED, ...assumptions.map((text) => `- ${text}`)];
  if (hours === 0) return [...withoutResults(result), ...assumed].join("\n");
  const problems = problemsIn(result);
  const solved = result.hoursWithoutSolution > 0 ? "Solved only in part" : "Solved";
  return [
    ...(problems.length === 0 ? ["Solved, no warnings."] : [`${solved}, but ${CHECK}`, ...problems.map((text) => `- ${text}`)]),
    "",
    spanLine(result),
    loadingLine(result),
    voltageLine(result),
    energyLine(result),
    ...(show.includes("months") ? [] : monthLines(result)),
    ...assumed,
    ...showTables(tablesOf(result), show, ON_REQUEST),
  ].join("\n");
}

/** Compares variants of a grid over time, for an AI model or a log. They need the same limits. */
export function summarizeVariantsOverTime(variants: readonly VariantOverTime[], { show = [] }: SummaryOptions = {}): string {
  const [{ limits }] = variants.map(({ result }) => result);
  if (variants.some(({ result }) => JSON.stringify(result.limits) !== JSON.stringify(limits))) {
    throw new NetworkError("These variants have different limits, so their hours cannot be compared.");
  }
  const { loadingPercent, vmLowerPu, vmUpperPu } = limits;
  const solved = variants.filter(({ result }) => result.hours > 0);
  const texts = (textsOf: (result: TimeSeriesResult) => readonly string[], from = variants) =>
    from.map(({ name, result }) => ({ name, texts: textsOf(result) }));
  return [
    ...sayWho(`${CHECK[0].toUpperCase()}${CHECK.slice(1)}`, texts(problemsIn, solved), variants.length),
    ...sayWho("", texts((result) => [spanLine(result)]), variants.length),
    [
      "variant", "what is different", `hours above ${loadingPercent}%`, "highest loading %", "lowest voltage pu",
      "highest voltage pu", `hours below ${vmLowerPu} pu`, `hours above ${vmUpperPu} pu`, "MWh from external grids",
      "MWh into them", "losses MWh",
    ].join(" | "),
    ...variants.map(overview),
    ...sideBySide(solved.map(({ name, result }) => ({ name, values: valuesOf(result) })), show, { onRequest: ON_REQUEST }),
    "",
    ...sayWho(ASSUMED, texts(({ assumptions }) => assumptions), variants.length),
  ].join("\n").trimEnd();
}

/** The values of each table that get compared. */
function valuesOf(result: TimeSeriesResult): Record<TableName, Compared> {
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
  };
}

function overview({ name, notes, result }: VariantOverTime): string {
  const { hours, network, highestLoading, lowestVoltage, highestVoltage, energy } = result;
  const start = [name, whatIsDifferent(notes)];
  if (hours === 0) return [...start, withoutResults(result)[0]].join(" | ");
  const loading = highestLoading && `${percent(highestLoading)} ${branchOf(result, highestLoading)} ${on(highestLoading)}`;
  const voltage = (extreme: NonNullable<Period["lowestVoltage"]>): string =>
    `${extreme.value.toFixed(4)} ${busName(network, extreme.id)} ${whenAt(result, extreme)}`;
  return [
    ...start, inHours(result.hoursOverloaded), loading ?? "unknown", voltage(lowestVoltage!), voltage(highestVoltage!),
    inHours(result.hoursBelow), inHours(result.hoursAbove), inMwh(energy.fromExternalGridsMwh), inMwh(energy.toExternalGridsMwh),
    inMwh(energy.lossesMwh),
  ].join(" | ");
}

/** Hours without more digits than they need, for a table and for a sentence. */
const inHours = (hours: number): string => String(Number(hours.toFixed(2)));
const countHours = (hours: number): string => `${inHours(hours)} ${inHours(hours) === "1" ? "hour" : "hours"}`;
/** Energy that only comes from rounding is none. */
const inMwh = (mwh: number): string => (isSome(mwh) ? number(mwh) : "0");
const isSome = (mwh: number): boolean => Math.abs(mwh) > 1e-9;
const percent = ({ value }: Extreme): string => value.toFixed(1);
/** "on 2025-07-09 12:00", or "at 12:00" within a single day. */
const on = ({ time }: Extreme): string => `${/^\d\d:/.test(time) ? "at" : "on"} ${time}`;

/** Some voltages never change, such as that of an external grid. */
const isConstant = ({ lowest, highest }: BusOverTime): boolean => highest!.value - lowest!.value < 1e-6;
const whenAt = ({ buses }: TimeSeriesResult, extreme: NonNullable<Period["lowestVoltage"]>): string =>
  isConstant(buses[extreme.id]) ? "all the time" : on(extreme);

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
function problemsIn({ firstFailure, hoursWithoutSolution, hours, warnings }: TimeSeriesResult): string[] {
  if (firstFailure === undefined) return [...warnings];
  const { reason } = firstFailure;
  const all = inHours(hours + hoursWithoutSolution);
  return [
    `No solution in ${inHours(hoursWithoutSolution)} of ${all} hours, first ${on({ ...firstFailure, value: NaN })}. ${reason} ` +
      "These hours count nowhere below.",
    ...notIn(reason, warnings),
  ];
}

const namesIn = (gaps: readonly Gap[]): string =>
  shortList([...new Set(gaps.flatMap(({ names }) => names))].map((name) => `"${name}"`));

/** Such as "2025-07-09 01:00 to 06:45". The day only comes twice if it is another one. */
function timesOf({ from, to }: Gap): string {
  if (from === to) return from;
  const clock = "00:00".length;
  return `${from} to ${from.slice(0, -clock) === to.slice(0, -clock) ? to.slice(-clock) : to}`;
}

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
  const peak = (highest: Extreme): string => `${percent(highest)}% ${on(highest)}`;
  const each = over.map(({ name, hours, highest }) => `${name} (${countHours(hours)}, highest ${peak(highest)})`);
  const next = items.sort((a, b) => b.highest.value - a.highest.value).slice(0, 3);
  const text = over.length > 0
    ? `${above} in ${countHours(result.hoursOverloaded)}: ${shortList(each)}`
    : `never ${above}, highest ${listed(next.map(({ name, highest }) => `${name} ${peak(highest)}`))}`;
  return `Loading: ${text}.${why === undefined ? "" : ` Unknown${why}.`}`;
}

function voltageLine(result: TimeSeriesResult): string {
  const { network, buses, limits: { vmLowerPu, vmUpperPu }, lowestVoltage, highestVoltage, hoursBelow, hoursAbove } = result;
  const at = (extreme: NonNullable<Period["lowestVoltage"]>): string => {
    const { id, value } = extreme;
    const kv = number(value * network.buses.get(id).vnKv);
    return `${value.toFixed(4)} pu (${kv} kV) at ${busName(network, id)} ${whenAt(result, extreme)}`;
  };
  const beyond = (what: string, hours: number, field: "hoursBelow" | "hoursAbove"): string => {
    if (hours === 0) return "";
    const furthest = ({ lowest, highest }: BusOverTime): number => (field === "hoursBelow" ? -lowest!.value : highest!.value);
    const worst = buses.filter((bus) => bus[field] > 0).sort((a, b) => b[field] - a[field] || furthest(b) - furthest(a));
    const names = worst.map((bus) => `${busName(network, bus.id)} (${countHours(bus[field])})`);
    return ` ${what} pu in ${countHours(hours)}: ${shortList(names)}.`;
  };
  const verdict = hoursBelow + hoursAbove === 0
    ? ` Always within ${vmLowerPu} to ${vmUpperPu} pu.`
    : `${beyond(`Below ${vmLowerPu}`, hoursBelow, "hoursBelow")}${beyond(`Above ${vmUpperPu}`, hoursAbove, "hoursAbove")}`;
  return `Voltage: from ${at(lowestVoltage!)} to ${at(highestVoltage!)}.${verdict}`;
}

function energyLine({ energy, highestPower }: TimeSeriesResult): string {
  const { lossesMwh, staticGeneratorsMwh, generatorsMwh, fromExternalGridsMwh } = energy;
  const parts = fieldsWithEnergy(energy).filter((field) => field !== "lossesMwh").map((field) => {
    const peak = highestPower[field.slice(0, -1) as keyof typeof highestPower];
    return `${IN_WORDS[field]} ${number(energy[field])} MWh${peak ? ` (at most ${number(peak.value)} MW, ${on(peak)})` : ""}`;
  });
  const fedIn = staticGeneratorsMwh + generatorsMwh + fromExternalGridsMwh;
  const share = fedIn > 0 ? ` (${short((lossesMwh / fedIn) * 100)}% of what is fed in)` : "";
  return `Energy: ${[...parts, `losses ${inMwh(lossesMwh)} MWh${share}`].join(", ")}.`;
}

const fieldsWithEnergy = (energy: Energy): Array<keyof Energy> =>
  (Object.keys(IN_WORDS) as Array<keyof Energy>).filter((field) => isSome(energy[field]));

/** Says in which months the hours beyond a limit are. */
function monthLines({ months, limits: { loadingPercent, vmLowerPu, vmUpperPu } }: TimeSeriesResult): string[] {
  if (months.length < 2) return [];
  const line = (what: string, field: "hoursOverloaded" | "hoursBelow" | "hoursAbove"): string[] => {
    const some = months.filter((month) => month[field] > 0).map((month) => `${month.month} ${inHours(month[field])}`);
    return some.length === 0 ? [] : [`Hours ${what} by month: ${some.join(", ")}.`];
  };
  return [
    ...line(`above ${loadingPercent}%`, "hoursOverloaded"), ...line(`below ${vmLowerPu} pu`, "hoursBelow"),
    ...line(`above ${vmUpperPu} pu`, "hoursAbove"),
  ];
}

type TableName = "months" | "buses" | "lines" | "transformers" | "threeWindingTransformers";

/** The second cell of each row about a line or transformer has the hours, and the third one the highest loading. */
function tablesOf(result: TimeSeriesResult): Record<TableName, Table> {
  const { network, limits: { loadingPercent, vmLowerPu, vmUpperPu }, months, buses, energy } = result;
  const energies = fieldsWithEnergy(energy);
  const limited = new Set(limitedIn(network).map(({ item }) => item));
  const branches = (what: string, list: "lines" | "transformers" | "threeWindingTransformers"): Table => ({
    title: `${what}, hours above ${loadingPercent}%, highest loading %, when, losses MWh`,
    order: "with the most hours above the limit, then with the highest loading",
    rows: result[list].map(({ id, highest, hoursOverloaded, lossesMwh }: LoadedOverTime<number>) => {
      const item = network[list].get(id as never);
      const isKnown = highest !== undefined && limited.has(item);
      const cells = !item.inService
        ? ["out of service"]
        : isKnown ? [inHours(hoursOverloaded), percent(highest), highest.time] : ["unknown", "unknown", "-"];
      if (item.inService) cells.push(inMwh(lossesMwh));
      return { cells: [branchName(network, item), ...cells], weight: isKnown ? hoursOverloaded * 1e4 + highest.value : 0 };
    }),
  });
  return {
    months: {
      title: [
        `month, hours above ${loadingPercent}%, highest loading %, lowest voltage pu, highest voltage pu`,
        `hours below ${vmLowerPu} pu, hours above ${vmUpperPu} pu`, ...energies.map((field) => `${IN_WORDS[field]} MWh`),
      ].join(", "),
      order: "with the most hours above the limit",
      rows: months.map((month) => {
        const { highestLoading, lowestVoltage, highestVoltage } = month;
        const voltages = [lowestVoltage, highestVoltage].map((extreme) => extreme?.value.toFixed(4) ?? "-");
        const cells = [
          inHours(month.hoursOverloaded), highestLoading ? percent(highestLoading) : "unknown", ...voltages,
          inHours(month.hoursBelow), inHours(month.hoursAbove), ...energies.map((field) => inMwh(month.energy[field])),
        ];
        return { cells: [month.month, ...cells], weight: month.hoursOverloaded };
      }),
    },
    buses: {
      title: `bus, lowest voltage pu, when, highest voltage pu, when, hours below ${vmLowerPu} pu, hours above ${vmUpperPu} pu`,
      order: "furthest from 1 pu",
      rows: buses.map((bus) => {
        const { id, lowest, highest, hoursBelow, hoursAbove } = bus;
        const name = busName(network, id);
        if (lowest === undefined || highest === undefined) return { cells: [name, "no voltage"], weight: 0 };
        const voltages = [lowest, highest].flatMap(({ value, time }) => [value.toFixed(4), isConstant(bus) ? "always" : time]);
        const cells = [name, ...voltages, inHours(hoursBelow), inHours(hoursAbove)];
        return { cells, weight: Math.max(1 - lowest.value, highest.value - 1) };
      }),
    },
    lines: branches("line", "lines"),
    transformers: branches("transformer", "transformers"),
    threeWindingTransformers: branches("three-winding transformer", "threeWindingTransformers"),
  };
}
