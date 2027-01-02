import {
  type GridChanges, type GridInput, type Network, NetworkError, type Profiles, readProfiles, runTimeSeries,
  summarizeTimeSeries, summarizeUnknownPhases, summarizeVariants, type TimeSeriesOptions, type TimeSeriesResult,
} from "powerlib";
import { germany2019 } from "powerlib/profiles";
import { aroundTable, calculateVariants, inList, OPTIONS, START } from "./compare.ts";
import { detailsOf, IN_TYPICAL_DRAW, summarizeWithData } from "./grid-details.ts";
import { calculate, type KeptGrid, type Refusal } from "./kept-grid.ts";
import { openFile } from "./open-file.ts";
import { isObject, readJson, readObject, withoutNulls } from "./read-arguments.ts";
import { correctable, LONGEST_MS, ToolError } from "./tool.ts";
import { inSameDraw, OutOfTime, phaseDrawer } from "./unknown-phases.ts";

/** What to calculate over time, with the values from the file that it names. */
export type OverTime = Pick<TimeSeriesOptions, "from" | "to" | "limits"> & { readonly profiles: readonly Profiles[] };

const FORM = 'such as {"profiles": "~/Documents/year.csv"}';
const CSV_FILE = {
  field: "overTime.profiles",
  ending: /\.(csv|tsv)$/i,
  explained: "must be the path of a file that ends with .csv. From Excel, save the sheet as CSV first.",
  example: "~/Documents/year.csv",
};
const MINUTES_PER_DAY = 1440;
/** Putting everything into words also takes time, above all if there are many homes with batteries. */
const MS_TO_CALCULATE = 0.92 * LONGEST_MS;
/** What powerlib says about a grid without a profile, and about a profile that is not there. */
const NOTHING_FOLLOWS = "No load or generator follows any values";
const UNKNOWN_PROFILE = "there are no values named";
/** What it says about homes that have no values over time, so that their highest power counts all year. */
const HOMES_WITHOUT_VALUES = "If they are homes, this is";
const CALCULATE_AGAIN =
  "Before you answer, calculate this again with the profile from the warning above, unless these loads really need the same power " +
  "day and night. Otherwise it is not like a real year, and the grid looks much weaker than it is.";
/** What to do next comes last. Where only a warning at the start said it, a model answered with the numbers that it had. */
const whatIsNext = (results: readonly TimeSeriesResult[]): string[] =>
  results.some(({ warnings }) => warnings.some((text) => text.includes(HOMES_WITHOUT_VALUES))) ? [CALCULATE_AGAIN] : [];

export function readOverTime(value: unknown): OverTime | undefined {
  if (value === undefined || value === null || value === false) return undefined;
  // Some models only say that they want it.
  const { profiles, from, to, limits, ...others } = withoutNulls(value === true ? {} : readObject<Record<string, unknown>>(value, "overTime", FORM));
  const unknown = Object.keys(others);
  if (unknown.length > 0) throw new ToolError(`overTime has no ${unknown.join(", ")}. It can have profiles, from, to and limits.`);
  for (const [field, time] of Object.entries({ from, to })) {
    if (time !== undefined && typeof time !== "string") throw new ToolError(`overTime.${field} must be a time, such as "2025-07-01".`);
  }
  const wanted = limits === undefined ? {} : withoutNulls(readObject(limits, "overTime.limits", 'such as {"loadingPercent": 80}'));
  return { profiles: readSources(profiles), from, to, limits: wanted } as OverTime;
}

function readSources(value: unknown): Profiles[] {
  if (value === undefined) return [];
  const given = typeof value === "string" && /^\s*[[{]/.test(value) ? readJson(value, "overTime.profiles") : value;
  const paths = [given].flat();
  if (paths.every((path) => typeof path === "string")) return paths.map(openProfiles);
  if (isObject(given)) return fromNumbers(given);
  throw new ToolError('overTime.profiles must be the path of a CSV file, or the values of one day, such as {"shop": [0.1, 0.1, 0.3]}.');
}

function openProfiles(path: string): Profiles {
  const { text, name } = openFile(path, CSV_FILE);
  return correctable(
    () => readProfiles(text),
    (reasons) => `Nothing was calculated, because powerlib cannot use ${name}:\n${reasons}`,
  );
}

/** Values that come with the question. Each list has those of a day, or maybe of a week or year. */
function fromNumbers(given: Record<string, unknown>): Profiles[] {
  const byLength = new Map<number, Record<string, number[]>>();
  for (const [name, values] of Object.entries(given)) {
    const isList = Array.isArray(values) && values.length > 0 && values.every((value) => value === null || Number.isFinite(value));
    if (!isList) throw new ToolError(`overTime.profiles: "${name}" must be a list of numbers.`);
    if (!byLength.has(values.length)) byLength.set(values.length, {});
    byLength.get(values.length)![name] = values.map((value) => value ?? NaN);
  }
  return Array.from(byLength, ([count, values]) => {
    const fits = (days: number): boolean => {
      const minutes = (days * MINUTES_PER_DAY) / count;
      return Number.isInteger(minutes) && (days === 1 || minutes <= 60);
    };
    const days = [1, 7, 365, 366].find(fits);
    if (days === undefined) {
      const name = Object.keys(values)[0];
      throw new ToolError(`overTime.profiles: "${name}" has ${count} values. Give those of one day, such as 24 for every hour.`);
    }
    return { values, stepMinutes: (days * MINUTES_PER_DAY) / count };
  });
}

/** The answer about a grid over time. A time in show also gets everything about that moment. */
export function answerOverTime(kept: KeptGrid, variants: readonly GridChanges[], overTime: OverTime, show: readonly string[]): string {
  const times = show.filter((name) => isTime(name) && !isNameIn(kept.grid, name));
  const others = show.filter((name) => !times.includes(name) && name !== "months");
  // Whoever asks for one moment wants to see these there, and not over the whole time.
  const names = [...show.filter((name) => name === "months"), ...(times.length > 0 ? [] : others)];
  if (variants.length > 0) return compareOverTime(kept, variants, overTime, { names, times, others });

  const settings = settingsFor(kept, overTime);
  const { result: { result, drawn } } = calculate(kept, (given) => {
    const start = performance.now();
    const [{ network, drawn }] = inSameDraw([{ network: given, drawn: phaseDrawer(settings)(given) }]);
    return { drawn, result: runTimeSeries(network, { ...settings, longestMs: MS_TO_CALCULATE - (performance.now() - start) }) };
  }, refusalWith(overTime.profiles));
  const where = drawn?.evenly.converged ? IN_TYPICAL_DRAW : undefined;
  const { data, others: rows } = detailsOf(result.network, names, { results: whatHasResults([result]), where });
  const moments = times.map((time) => at(time, () => {
    const then = summarizeWithData({ network: result.networkAt(time), drawn: undefined }, result.resultAt(time), others);
    return [...inBatteries(result, time), then].join("\n");
  }, where));
  const text = drawn === undefined
    ? summarizeTimeSeries(result, { show: rows })
    : summarizeUnknownPhases(drawn, { show: rows, inFull: result });
  return [text, ...data, ...moments, ...whatIsNext([result])].join("\n\n");
}

/** Static generators only have results of their own if any of them has a limit. Without a solution, nothing has. */
function whatHasResults(results: readonly TimeSeriesResult[]) {
  if (results[0].hours === 0) return "none";
  return results.some(({ hours, heldBack }) => hours > 0 && heldBack !== undefined) ? "over time, with limits" : "over time";
}

/** What batteries hold at a time. Without the time before it, the summary of this moment cannot know that. */
function inBatteries({ network, batteries = [] }: TimeSeriesResult, time: string): string[] {
  const known = batteries.flatMap(({ id, contentAt }) => {
    const mwh = contentAt(time);
    return mwh === undefined ? [] : [{ mwh, capacityMwh: network.batteries.get(id).capacityMwh }];
  });
  if (known.length === 0) return [];
  const sum = (field: "mwh" | "capacityMwh"): number =>
    Number(known.reduce((total, battery) => total + battery[field], 0).toPrecision(4));
  return [`Batteries hold ${sum("mwh")} of ${sum("capacityMwh")} MWh.`];
}

/** What people have measured themselves comes first. */
const settingsFor = (kept: KeptGrid, overTime: OverTime): TimeSeriesOptions =>
  ({ ...OPTIONS, ...overTime, profiles: [...overTime.profiles, ...kept.profiles, germany2019] });

interface Wanted {
  /** What to show about the whole time. */
  readonly names: readonly string[];
  readonly times: readonly string[];
  /** What to show at these times. */
  readonly others: readonly string[];
}

function compareOverTime(
  kept: KeptGrid, given: readonly GridChanges[], overTime: OverTime, { names, times, others }: Wanted,
): string {
  calculate(kept, () => undefined);
  const settings = settingsFor(kept, overTime);
  const start = performance.now();
  let every: number | undefined;
  const run = (network: Network, together: number): TimeSeriesResult => {
    const before = performance.now();
    const leftMs = (now: number): number => Math.max(1, MS_TO_CALCULATE - (now - start));
    if (every === undefined) {
      // The first one also shows how long a year takes. Hours only compare well if all variants go through the same moments.
      const first = runTimeSeries(network, { ...settings, longestMs: leftMs(before) * shareOfFirst(together) });
      if (first.hours === 0 || together === 1) return first;
      const after = performance.now();
      every = strideFor(first, (after - before) / first.calculated, together, leftMs(after));
      if (every === 1 && first.every === 1) return first;
    }
    // This only stops one that takes much longer than the first. The first moments of each take a little longer anyway.
    return runTimeSeries(network, { ...settings, every, longestMs: leftMs(performance.now()) * Math.min(1, 5 / together) });
  };
  const { calculated, mistakes, unfinished } = calculateVariants(kept.grid, given, settings, (network, together) => {
    const result = run(network, together);
    // The answer has these too. In a town with many kinds of homes, they take so long that they have to count here.
    result.heldBackByDirection();
    if (result.batteries !== undefined) result.ownUse();
    return result;
  }, MS_TO_CALCULATE);
  // Loads may only get their profile in the variants. Then nothing is known about the grid without them.
  const isStill = mistakes[0]?.place === 0 && mistakes[0].error.message.includes(NOTHING_FOLLOWS);
  const still = isStill && calculated.length + mistakes.length > 1 ? mistakes.shift() : undefined;
  if (calculated.length === 0) {
    if (unfinished.length > 0) throw new OutOfTime();
    const list = mistakes.map(inList);
    throw new ToolError(["Every variant has a mistake:", ...list, ...hintAt(overTime.profiles, list.join())].join("\n"));
  }
  const [{ network, drawn }] = calculated;
  const where = "in the grid that all variants start from";
  const results = whatHasResults(calculated.map((variant) => variant.result));
  const { data, others: rows } = detailsOf(drawn?.network ?? network, names, { results, where, isBrief: true });
  const moments = times.map((time) => at(time, () => {
    const then = calculated.map(({ name, notes, result: year }) => ({ name, notes, network: year.networkAt(time), result: year.resultAt(time) }));
    return summarizeVariants(then, { show: others });
  }, calculated.some((variant) => variant.drawn !== undefined) ? "in the same typical draw" : undefined));
  const more = [
    ...(still === undefined ? [] : [`${still.name === START ? "The grid without changes" : `"${still.name}"`} has no row, because no load ` +
      "or generator in it follows any values."]),
    ...(unfinished.length === 0 ? [] : [`There was no time for the last ${unfinished.length}, from ${unfinished[0]} on. ` +
      // With one variant alone, the grid without changes would take all the time again.
      (calculated.length > 1 ? "Send fewer at once." : "Send each in a call of its own, as changes instead of variants.")]),
  ];
  const next = whatIsNext(calculated.map((variant) => variant.result));
  return aroundTable(calculated, { show: rows }, mistakes, [...more, ...data, ...moments, ...next]);
}

/** Nobody knows exactly how long the others take, so this share of the time has to be enough for them. */
const SAFE = 0.7;
/** What the first variant can take so that there is time for every step of all others. Together, they take so many times as long. */
const shareOfFirst = (together: number): number => Math.max(0.2, SAFE / (together - 1 + SAFE));

/** One step in how many there is time for, if each step of the first variant takes so long, and all together so many times as long. */
function strideFor(first: TimeSeriesResult, msPerStep: number, together: number, leftMs: number): number {
  const { steps, stepMinutes } = first;
  const wholeMs = msPerStep * steps;
  // If the first one has every step, it is done. Otherwise, all of them start again.
  if (first.every === 1 && wholeMs * (together - 1) <= SAFE * leftMs) return 1;
  let every = Math.ceil((wholeMs * together) / (SAFE * leftMs));
  // Every time of the day and every day of the week has to come up equally often.
  const perWeek = (7 * MINUTES_PER_DAY) / stepMinutes;
  while ([2, 3, 5, 7].some((prime) => perWeek % prime === 0 && every % prime === 0)) every++;
  return every;
}

/** Such as "2025-07-09 12:00", "9 July 12:00", "day 2 12:00" or "12:00". */
const isTime = (text: string): boolean => /^\d{4}-\d\d-\d\d|(^| )\d\d?:\d\d$/.test(text);
const isNameIn = (grid: GridInput, name: string): boolean =>
  Object.values(grid).some((list) => Array.isArray(list) && list.some((item) => item?.name === name));

function at(time: string, answer: () => string, where?: string): string {
  if (!time.includes(":")) return `${time} is a whole day. Add a time, such as "${time} 12:00", or use from and to for the day.`;
  try {
    return `Everything at ${time}${where === undefined ? "" : ` ${where}`}:\n${answer()}`;
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    return error.message;
  }
}

/** What to do about mistakes. Whoever has values of their own should not get the built-in ones as an example. */
const refusalWith = (ownProfiles: readonly Profiles[]) => (mistakes: string): Refusal => {
  const example = 'Send its gridId with changes, such as loads [{"name": "*", "profile": "home", "mwhPerYear": 3}], and overTime.';
  const nothingFollows = ownProfiles.length === 0 ? example : "Send its gridId with overTime, and with changes that give loads and generators a profile.";
  const advice = mistakes.includes(NOTHING_FOLLOWS) ? nothingFollows : "Send its gridId with overTime, and only the corrections as changes.";
  return { because: "mistakes in the grid or in overTime", advice: [advice, ...hintAt(ownProfiles, mistakes)].join(" ") };
};

/** A gridId keeps the names of the values, but not the file that they are from. */
const hintAt = (ownProfiles: readonly Profiles[], mistakes: string): string[] =>
  ownProfiles.length === 0 && mistakes.includes(UNKNOWN_PROFILE)
    ? ["If the values are in a file, every call needs it in overTime.profiles."]
    : [];
