import { assumedForBatteries } from "../checks/check-batteries.ts";
import { assumedForLimits } from "../checks/check-limits.ts";
import { short, shortList } from "../checks/findings.ts";
import { ratedMvaOf } from "../model/rated-power.ts";
import { averageMw } from "../network/average-power.ts";
import { describe } from "../network/describe.ts";
import type { BatteryId, StaticGenerator } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { KIND_OF, tableOf } from "../network/grid-json.ts";
import type { Network } from "../network/network.ts";
import type { Gap } from "../results/time-series-types.ts";
import { type Calendar, greatestCommonDivisor, placesIn, usesAnotherYear } from "./calendar.ts";
import { type Column, type Follower, type Followers, findFollowers, isDrawn } from "./followers.ts";
import { holdBack, type WithLimits } from "./held-back.ts";
import { type Charged, chargeBatteries, type PowerOver, type PowerOverTime } from "./homes.ts";
import { type Profiles, withoutGaps } from "./profiles.ts";

/** How much every load, generator and battery draws or feeds in at each step. */
export interface Timetable
  extends Pick<Followers, "followers" | "columns" | "constant">, Pick<Charged, "schedules">, Pick<WithLimits, "limited" | "underLimit"> {
  /** What follows values as somebody gave them, before batteries charge and limits hold something back. */
  readonly found: Followers;
  readonly calendar: Calendar;
  /** The first step to calculate, and the one after the last. */
  readonly first: number;
  readonly end: number;
  /** The grid without the power of the followers. */
  readonly rest: Network;
  /** Whether there is a value for everything. */
  hasValues(step: number): boolean;
  /** The value in each column. The next call overwrites the array. */
  valuesAt(step: number): Float64Array;
  /** The grid as it is at this step. */
  networkAt(step: number): Network;
  /** How much some of it is at each step of the whole calendar in MW, as a new array or in the one that it gets. NaN where values are missing. */
  powerOver(power: PowerOverTime, into?: Float64Array): Float64Array;
  /** What all loads that follow values draw together at this step in MW, and what all generators that do feed in. */
  loadAt(step: number): number;
  feedInAt(step: number): number;
  /** How the values were read, and what stays constant. */
  readonly assumptions: readonly string[];
}

export interface TimetableOptions {
  /** The first and the last moment or day to calculate. Default: all of them. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  /** Returns other values of the same source for a column. Whatever follows it is as large as before. Default: none. */
  readonly instead?: ((column: Column) => ArrayLike<number> | undefined) | undefined;
  /** If nobody needs to know what is left under limits, just what they hold back. Saves time with many kinds of homes. Default: false. */
  readonly onlyLimits?: boolean | undefined;
}

/** Matches loads, generators and batteries with values over time. If several sources have the same name, the first one counts. */
export function buildTimetable(
  network: Network, sources: readonly Profiles[], { from, to, instead, onlyLimits = false }: TimetableOptions = {},
): Timetable {
  const found = withOthers(findFollowers(network, sources), instead);
  const { calendarOf } = found;
  const used = [...new Set(found.columns.map(({ source }) => source))].sort((a, b) => a - b);
  const byLength = [...used].sort((a, b) => calendarOf(b).days - calendarOf(a).days);
  const main = calendarOf(used.find((source) => calendarOf(source).kind !== "undated") ?? byLength[0]);
  const calendar = main.inStepsOf(used.map((source) => calendarOf(source).stepMinutes).reduce(greatestCommonDivisor));

  const placesOf = new Map(used.map((source) => [source, placesIn(calendarOf(source), calendar)]));
  const stranger = used.find((source) => placesOf.get(source)!.every((place) => place < 0));
  if (stranger !== undefined) {
    const span = (all: Calendar): string => `from ${all.timeAt(0)} to ${all.timeAt(all.size - 1)}`;
    const given = calendarOf(stranger);
    const which = given.kind === "undated" ? `are for ${short(given.days)} days without dates` : `go ${span(given)}`;
    const names = quote(found.columns.filter(({ source }) => source === stranger).map(({ name }) => name));
    throw new NetworkError(`The values of ${names} ${which}, so they do not fit the others, which go ${span(calendar)}.`);
  }
  // What batteries do is worked out for the calendar itself.
  placesOf.set(-1, Int32Array.from(calendar.minutes.keys()));
  /** The sources that have one value for each step of the calendar, as most do. Without looking up places, those are much faster. */
  const inOrder = new Set([...placesOf].flatMap(([source, places]) => (places.every((place, i) => place === i) ? [source] : [])));
  const powerOver: PowerOver = ({ alwaysMw, mwPerValue }, from, into = new Float64Array(calendar.size)) => {
    const mw = into.fill(alwaysMw);
    for (const [column, factor] of mwPerValue) {
      const { source, values } = from[column];
      const places = placesOf.get(source)!;
      if (inOrder.has(source)) for (let i = 0; i < mw.length; i++) mw[i] += values[i] * factor;
      else for (let i = 0; i < mw.length; i++) mw[i] += places[i] < 0 ? NaN : values[places[i]] * factor;
    }
    return mw;
  };
  const { schedules, ...charged } = chargeBatteries(network, found, calendar, powerOver);
  const isTypical = ({ source, name }: Column): boolean => sources[source]?.typical?.[name] !== undefined;
  const { followers, columns, constant, limited, ownColumns, holdBackAt, underLimit } =
    holdBack(network, { ...charged, constant: found.constant }, isTypical, powerOver, onlyLimits);
  const own = columns.slice(0, ownColumns).map(({ source, values }) => ({ source, values, places: placesOf.get(source)! }));
  // What powerlib works out by itself is always there.
  const given = own.filter(({ source }) => source >= 0);
  const current = new Float64Array(columns.length);
  let currentStep = -1;
  const valuesAt = (step: number): Float64Array => {
    if (step === currentStep) return current;
    for (const [i, { values, places }] of own.entries()) current[i] = places[step] < 0 ? NaN : values[places[step]];
    holdBackAt(current);
    currentStep = step;
    return current;
  };
  const sumOf = (wanted: (list: Follower["list"]) => boolean): ((step: number) => number) => {
    const mw = new Float64Array(columns.length);
    for (const { list, item, column, mwPerValue } of followers) if (wanted(list)) mw[column] += mwPerValue * item.scaling;
    return (step) => valuesAt(step).reduce((sum, value, i) => sum + value * mw[i], 0);
  };

  // The energy of a year also sets the size of what has no values. It is spread evenly then.
  const [whole, rest] = [network.copy(), network.copy()];
  for (const { list, item } of constant) {
    if (!("mwhPerYear" in item) || item.mwhPerYear === undefined) continue;
    const pMw = averageMw(item.mwhPerYear);
    const change = { pMw, qMvar: item.pMw === 0 ? item.qMvar : (item.qMvar * pMw) / item.pMw, mwhPerYear: undefined };
    for (const grid of [whole, rest]) tableOf(grid, list).update(item.id, change);
  }
  const inverters = ratedByPower(found);
  for (const { item, snMva } of inverters) for (const grid of [whole, rest]) grid.staticGenerators.update(item.id, { snMva });
  for (const { id, qCurve, maxFeedInPercent } of network.staticGenerators) {
    if (maxFeedInPercent === undefined) continue;
    // An inverter that is held back is as large as before.
    const rated = qCurve === undefined ? {} : { snMva: ratedMvaOf(whole.staticGenerators.get(id)) || undefined };
    for (const grid of [whole, rest]) grid.staticGenerators.update(id, { maxFeedInPercent: undefined, ...rated });
  }
  const setPower = (grid: Network, { list, item }: Follower, pMw: number, qMvar: number): void => {
    const others = list === "generators" ? {} : list === "batteries" ? { qMvar } : { qMvar, mwhPerYear: undefined };
    tableOf(grid, list).update(item.id, { pMw, ...others, profile: undefined });
  };
  for (const follower of followers) setPower(rest, follower, 0, follower.mvarAlways);
  const networkAt = (step: number): Network => {
    const values = valuesAt(step);
    const now = whole.copy();
    for (const follower of followers) {
      const { column, mwPerValue, reactiveColumn, mvarPerValue, mvarAlways } = follower;
      setPower(now, follower, values[column] * mwPerValue, values[reactiveColumn] * mvarPerValue + mvarAlways);
    }
    return now;
  };
  return {
    found, followers, columns, constant, schedules, limited, calendar, ...calendar.between(from, to), rest, valuesAt, networkAt,
    powerOver: (power, into) => powerOver(power, columns, into), underLimit,
    hasValues: (step) => given.every(({ values, places }) => places[step] >= 0 && !Number.isNaN(values[places[step]])),
    loadAt: sumOf((list) => list === "loads"),
    feedInAt: sumOf((list) => !isDrawn(list)),
    assumptions: [
      ...used.flatMap((source) => sources[source].notes ?? []),
      ...new Set(found.columns.flatMap(({ source, name }) => sources[source].typical?.[name]?.about ?? [])),
      ...sharedTime(found, calendar, placesOf),
      ...assumptionsIn(network, found, inverters, limited),
      ...assumedForBatteries(network, found),
      ...assumedForLimits(network, limited),
    ],
  };
}

/** Puts other values in place of some. What says how large their followers are stays: the mean and the highest value of a column. */
function withOthers(found: Followers, instead: TimetableOptions["instead"]): Followers {
  if (instead === undefined) return found;
  const columns = found.columns.map((column) => {
    const given = instead(column);
    if (given === undefined) return column;
    return { ...column, ...withoutGaps(given, found.calendarOf(column.source).stepMinutes) };
  });
  return { ...found, columns };
}

/** Finds out when values are missing, and which ones. */
export function gapsIn({ calendar, columns, first, end, hasValues, valuesAt }: Timetable): Gap[] {
  const gaps: Array<{ from: number; to: number; names: Set<string> }> = [];
  for (let step = first; step < end; step++) {
    if (hasValues(step)) continue;
    if (gaps.at(-1)?.to !== step - 1) gaps.push({ from: step, to: step, names: new Set() });
    const gap = gaps.at(-1)!;
    gap.to = step;
    const values = valuesAt(step);
    for (const [i, { name }] of columns.entries()) if (Number.isNaN(values[i])) gap.names.add(name);
  }
  return gaps.map(({ from, to, names }) => ({ from: calendar.timeAt(from), to: calendar.timeAt(to), names: [...names] }));
}

interface Inverter {
  readonly item: StaticGenerator;
  readonly snMva: number;
  /** Whether that comes from the values, and not from pMw. */
  readonly isFromValues: boolean;
}

/** Inverters whose qCurve goes by a rated power that nobody has given. It is at least what they feed in at their best moment. */
function ratedByPower({ followers, columns }: Followers): Inverter[] {
  return followers.flatMap(({ list, item: anyItem, column, mwPerValue }) => {
    const item = anyItem as StaticGenerator;
    if (list !== "staticGenerators" || item.qCurve === undefined || item.snMva !== undefined) return [];
    const [given, highest] = [ratedMvaOf(item), Math.abs(mwPerValue) * columns[column].highest * Math.max(1, item.scaling)];
    const snMva = Math.max(given, highest);
    return snMva === 0 ? [] : [{ item, snMva, isFromValues: highest > given }];
  });
}

/** Names one after the other. Single loads each have values of their own under the same name, which only counts once. */
const quote = (names: readonly string[]): string => shortList([...new Set(names)].map((name) => `"${name}"`));

/** Whether the reactive power comes from the ratio of qMvar to pMw. An inverter with a qCurve sets it by itself. */
const setsRatio = ({ item, column, reactiveColumn, mvarPerValue }: Follower): boolean =>
  mvarPerValue !== 0 && reactiveColumn === column && !("qCurve" in item && item.qCurve !== undefined);

/** Says which values stand for other days than those they were made for. */
function sharedTime({ columns, calendarOf }: Followers, calendar: Calendar, placesOf: ReadonlyMap<number, Int32Array>): string[] {
  const repeats = (days: number) => (source: number): boolean =>
    calendarOf(source).kind === "undated" && calendarOf(source).days === days && calendar.days > days;
  const inWeeks = calendar.kind === "undated" ? "" : ", from Monday to Sunday";
  const all: ReadonlyArray<readonly [string, (source: number) => boolean]> = [
    ["for a single day, so every day is the same", repeats(1)],
    [`for a week, so all weeks are the same${inWeeks}`, repeats(7)],
    ["from another year. They go by the date, so weekdays do not match", (source) => usesAnotherYear(calendarOf(source), calendar, placesOf.get(source)!)],
  ];
  return all.flatMap(([text, isMeant]) => {
    const names = columns.filter(({ source }) => isMeant(source)).map(({ name }) => name);
    return names.length === 0 ? [] : [`The values of ${quote(names)} are ${text}.`];
  });
}

function assumptionsIn(
  network: Network, { followers, columns, constant, inKw, calendarOf }: Followers, inverters: readonly Inverter[], limited: WithLimits["limited"],
): string[] {
  const assumptions: string[] = [];
  if (inKw.length > 0) assumptions.push(`The values of ${quote(inKw)} come without a unit, so they count as kW.`);
  const energies = columns.filter(({ unit }) => unit?.kind === "energy");
  for (const minutes of new Set(energies.map(({ source }) => calendarOf(source).stepMinutes))) {
    const names = energies.filter(({ source }) => calendarOf(source).stepMinutes === minutes).map(({ name }) => name);
    assumptions.push(`The values of ${quote(names)} count as the energy in each step of ${minutes} minutes.`);
  }
  const hasPower = ({ list, item }: Follower): boolean =>
    list === "batteries" ? (network.batteries.get(item.id as BatteryId).pMw ?? 0) !== 0 : item.pMw !== 0;
  const replaced = followers.filter((follower) => follower.size === "values" && follower.item.profile !== undefined && hasPower(follower));
  const namesOf = (some: readonly Follower[]): string => quote([...new Set(some.map(({ column }) => columns[column].name))]);
  const withRatio = replaced.filter(setsRatio);
  const sizeFrom = new Map(limited.map((each) => [each.item as Follower["item"], each.sizeFrom]));
  const withLimit = replaced.filter((each) => !setsRatio(each) && sizeFrom.get(each.item) === "pMw");
  // If nothing says how large it is, there is a note about that, and pMw is the answer.
  const without = replaced.filter((each) => !setsRatio(each) && !["pMw", "highest power"].includes(sizeFrom.get(each.item) ?? ""));
  if (without.length > 0) {
    assumptions.push(`The values of ${namesOf(without)} are a power of their own, so pMw does not matter where they are the profile.`);
  }
  if (withRatio.length > 0) {
    const all = withRatio.map(({ mwPerValue, mvarPerValue }) => Math.abs(mwPerValue) / Math.hypot(mwPerValue, mvarPerValue)).sort((a, b) => a - b);
    const cosPhi = [...new Set([all[0], all.at(-1)!].map(short))].join(" to ");
    assumptions.push(`The values of ${namesOf(withRatio)} are a power of their own, so pMw and qMvar only set the cos phi there. It is ${cosPhi}.`);
  }
  if (withLimit.length > 0) {
    const labels = shortList(withLimit.map(({ item }) => describe(network, KIND_OF.staticGenerators, item)));
    assumptions.push(`The values of ${namesOf(withLimit)} are a power of their own, so pMw of ${labels} only says how large it is, for the limit.`);
  }
  const withGaps = columns.filter(({ filled }) => filled > 0);
  if (withGaps.length > 0) {
    const count = withGaps.reduce((sum, { filled }) => sum + filled, 0);
    const [what, whose] = count === 1 ? ["1 missing value is", "it"] : [`${count} missing values are`, "them"];
    assumptions.push(`${what} filled in from those around ${whose}, in ${quote(withGaps.map(({ name }) => name))}.`);
  }
  const byValues = inverters.filter(({ isFromValues }) => isFromValues);
  if (byValues.length > 0) {
    const labels = shortList(byValues.map(({ item }) => describe(network, KIND_OF.staticGenerators, item)));
    assumptions.push(`There is no snMva for ${labels}, so the qCurve goes by the highest power over time.`);
  }
  const still = constant.filter(({ item }) => item.pMw !== 0);
  const areLimited = new Set(limited.filter(({ limit }) => limit.mostMw !== Infinity).map(({ item }) => item as Follower["item"]));
  for (const [what, hasLimit] of [["the power stays the same all the time", false], ["only the limit can change the power", true]] as const) {
    const some = still.filter(({ item }) => areLimited.has(item) === hasLimit);
    if (some.length === 0) continue;
    const labels = shortList(some.map(({ list, item }) => describe(network, KIND_OF[list], item)));
    assumptions.push(`There are no values for ${labels}, so ${what}.`);
  }
  return assumptions;
}
