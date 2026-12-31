import { Findings, shortList } from "../checks/findings.ts";
import { averageMw } from "../network/average-power.ts";
import { describe } from "../network/describe.ts";
import type { Generator, Load, StaticGenerator } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { KIND_OF } from "../network/grid-json.ts";
import { closestNames } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Calendar } from "./calendar.ts";
import { calendarOf, type Profiles, withoutGaps } from "./profiles.ts";

/** What can follow values. If a load and a generator have the same name, values with this name belong to the load. */
const LISTS = ["loads", "staticGenerators", "generators"] as const;

interface Item {
  readonly list: (typeof LISTS)[number];
  readonly item: Load | StaticGenerator | Generator;
}

/** A load or generator that follows values over time. */
export interface Follower extends Item, PowerPerValue {
  /** The columns with its values, for active and for reactive power. */
  readonly column: number;
  readonly reactiveColumn: number;
}

interface PowerPerValue {
  /** What says how large the power is: a field of the equipment, or the values themselves if they are a power. */
  readonly size: "pMw" | "mwhPerYear" | "values";
  /** Its pMw is the value times mwPerValue. */
  readonly mwPerValue: number;
  /** Its qMvar is the value times mvarPerValue, plus mvarAlways. */
  readonly mvarPerValue: number;
  readonly mvarAlways: number;
}

/** Values that something in the grid follows. */
export interface Column {
  /** Which of the sources they are from. */
  readonly source: number;
  readonly name: string;
  /** Without short gaps. NaN where a value is missing. */
  readonly values: Float64Array;
  /** How many values stand in for missing ones. */
  readonly filled: number;
  readonly mean: number;
  /** The one that is the furthest from 0, without its sign. */
  readonly highest: number;
}

export interface Followers {
  readonly followers: readonly Follower[];
  readonly columns: readonly Column[];
  /** Everything else with a power. */
  readonly constant: readonly Item[];
  /** The calendar of a source that is used. */
  calendarOf(source: number): Calendar;
  /** Names of values that nothing follows, although others in the same source have the name of their equipment. */
  readonly unused: readonly string[];
  /** Names of values without a unit that count as kW. */
  readonly inKw: readonly string[];
}

/** Finds out which values every load and generator follows: those of its profile, or those with its own name. */
export function findFollowers(network: Network, sources: readonly Profiles[]): Followers {
  const wrong = new Findings();
  const [followers, constant, columns]: [Follower[], Item[], Column[]] = [[], [], []];
  const calendars = new Map<number, Calendar>();
  const calendarFor = (source: number): Calendar => {
    if (!calendars.has(source)) calendars.set(source, calendarOf(sources[source]));
    return calendars.get(source)!;
  };
  const columnFor = (source: number, name: string, field: "values" | "reactive"): number => {
    const label = field === "values" ? name : `${name} (reactive power)`;
    const known = columns.findIndex((column) => column.source === source && column.name === label);
    if (known >= 0) return known;
    const { values, filled } = withoutGaps(sources[source][field]![name], calendarFor(source).stepMinutes);
    return columns.push({ source, name: label, values, filled, ...averageAndHighest(values) }) - 1;
  };

  /** The names of equipment that has values of its own, by source. */
  const ownNames = new Map<number, Set<string>>();
  for (const list of LISTS) {
    for (const item of network[list]) {
      if (!item.inService || ("slack" in item && item.slack)) continue;
      const { name, profile } = item;
      const isTaken = [...ownNames.values()].some((names) => names.has(name ?? ""));
      const wanted = profile ?? (isTaken ? undefined : name);
      const source = sources.findIndex(({ values }) => wanted !== undefined && Object.hasOwn(values, wanted));
      const label = (): string => describe(network, KIND_OF[list], item);
      if (source < 0) {
        if (profile === undefined) constant.push({ list, item });
        else wrong.add(`profile ${profile}`, label(), `there are no values named "${profile}".${closestNames(profile, namesIn(sources))}`);
        continue;
      }
      const column = columnFor(source, wanted!, "values");
      const hasReactive = Object.hasOwn(sources[source].reactive ?? {}, wanted!);
      const power = powerPerValue(item, wanted!, sources[source], columns[column].mean, hasReactive);
      if (power.size === "mwhPerYear" && !(columns[column].mean > 0)) {
        wrong.add(`mean ${column}`, label(), `mwhPerYear cannot set its size, because the values of "${wanted}" do not add up to more than 0.`);
      }
      followers.push({ list, item, column, reactiveColumn: hasReactive ? columnFor(source, wanted!, "reactive") : column, ...power });
      if (profile === undefined) ownNames.set(source, (ownNames.get(source) ?? new Set()).add(wanted!));
    }
  }
  if (wrong.messages.length > 0) throw new NetworkError(wrong.messages);
  if (followers.length === 0) {
    const names = namesIn(sources).map((name) => `"${name}"`);
    const hint = names.length === 0 ? "There are none." : `There are values for ${shortList(names)}.`;
    throw new NetworkError(`No load or generator follows any values. It needs their name as its profile, or as its own name. ${hint}`);
  }

  const isUsed = (source: number, name: string): boolean => columns.some((column) => column.source === source && column.name === name);
  const unused = [...ownNames.keys()].flatMap((source) => Object.keys(sources[source].values).filter((name) => !isUsed(source, name)));
  const inKw = [...ownNames].flatMap(([source, names]) => sources[source].withoutUnit?.filter((name) => names.has(name)) ?? []);
  return { followers, columns, constant, calendarOf: calendarFor, unused, inKw };
}

const namesIn = (sources: readonly Profiles[]): string[] => [...new Set(sources.flatMap(({ values }) => Object.keys(values)))];

function averageAndHighest(values: Float64Array): Pick<Column, "mean" | "highest"> {
  let [sum, count, highest] = [0, 0, 0];
  for (const value of values) {
    if (Number.isNaN(value)) continue;
    sum += value;
    count++;
    highest = Math.max(highest, Math.abs(value));
  }
  return { mean: sum / count, highest };
}

/** Finds out how the values with this name become the power of one load or generator. */
function powerPerValue(
  item: Follower["item"], name: string, { inMw = [], withoutUnit = [] }: Profiles, mean: number, hasReactive: boolean,
): PowerPerValue {
  const { pMw, qMvar, mwhPerYear } = { qMvar: 0, mwhPerYear: undefined, ...item };
  const isOwn = item.profile === undefined;
  const unit = inMw.includes(name) ? 1 : isOwn && withoutUnit.includes(name) ? 0.001 : undefined;
  // What somebody has measured for this equipment counts more than its energy.
  const size = mwhPerYear !== undefined && !(isOwn && unit !== undefined) ? "mwhPerYear" : unit === undefined ? "pMw" : "values";
  const mwPerValue = { pMw, mwhPerYear: averageMw(mwhPerYear ?? 0) / mean, values: unit ?? 0 }[size];
  const power = { size, mwPerValue, mvarPerValue: 0, mvarAlways: 0 } as const;
  if (hasReactive) return { ...power, mvarPerValue: unit === undefined ? qMvar : mwPerValue };
  if (pMw !== 0) return { ...power, mvarPerValue: (mwPerValue * qMvar) / pMw };
  // Without active power there is no ratio to keep.
  if (unit !== undefined) return { ...power, mvarAlways: qMvar };
  return { ...power, mvarPerValue: size === "pMw" ? qMvar : qMvar / mean };
}
