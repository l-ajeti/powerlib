import { Findings, short, shortList } from "../checks/findings.ts";
import { batteriesAsLoads, type BatteryAsLoad, ratedMvaOfBattery } from "../model/batteries.ts";
import { averageMw, isAverage, mwhPerYearOf } from "../network/average-power.ts";
import { describe } from "../network/describe.ts";
import type { Generator, Load, StaticGenerator } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { KIND_OF } from "../network/grid-json.ts";
import { closestNames, probablyMeant } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Calendar } from "./calendar.ts";
import { calendarOf, type Profiles, withoutGaps } from "./profiles.ts";
import { KILOWATT, type NameAndUnit, powerOf, splitUnit, type Unit } from "./units.ts";

/** An answer can name all values up to this many. */
const FEW = 13;

/** What can follow values. If a load and a generator have the same name, values with this name belong to the load. */
const LISTS = ["loads", "staticGenerators", "generators", "batteries"] as const;

interface Item {
  readonly list: (typeof LISTS)[number];
  readonly item: Load | StaticGenerator | Generator | BatteryAsLoad;
}

/** Whether power above 0 is drawn from the grid, and not fed in. */
export const isDrawn = (list: Item["list"]): boolean => list === "loads" || list === "batteries";

/** A load, generator or battery that follows values over time. */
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
  /** Their name without the unit. */
  readonly name: string;
  readonly unit: Unit | undefined;
  /** Without short gaps. NaN where a value is missing. */
  readonly values: Float64Array | Float32Array;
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
  /** Batteries without values. What they do follows from the power at their bus. */
  readonly charging: readonly BatteryAsLoad[];
  /** The calendar of a source that is used. */
  calendarOf(source: number): Calendar;
  /** Names of values that nothing follows, although others in the same source have the name of their equipment. */
  readonly unused: readonly string[];
  /** Names of values without a unit that count as kW. */
  readonly inKw: readonly string[];
}

/** Finds out which values every load, generator and battery follows: those of its profile, or those with its own name. */
export function findFollowers(network: Network, sources: readonly Profiles[]): Followers {
  const wrong = new Findings();
  const [followers, constant, columns]: [Follower[], Item[], Column[]] = [[], [], []];
  const charging: BatteryAsLoad[] = [];
  const calendars = new Map<number, Calendar>();
  const calendarFor = (source: number): Calendar => {
    if (!calendars.has(source)) calendars.set(source, calendarOf(sources[source]));
    return calendars.get(source)!;
  };
  const placeOf = new Map<ArrayLike<number>, number>();
  const columnFor = (source: number, name: string, { values: given, unit }: Series): number => {
    if (!placeOf.has(given)) {
      const { values, filled } = withoutGaps(given, calendarFor(source).stepMinutes);
      placeOf.set(given, columns.push({ source, name, unit, values, filled, ...averageAndHighest(values) }) - 1);
    }
    return placeOf.get(given)!;
  };
  /** Values that only this load has. */
  const columnForOne = (source: number, load: Load, number: number): number => {
    const name = load.profile!;
    const values = Float32Array.from(sources[source].single![name](number, hoursPerYear(load, sources[source])));
    const { size } = calendarFor(source);
    if (values.length !== size) throw new NetworkError(`"${name}" in single has to make ${size} values, as many as the others, got ${values.length}.`);
    return columns.push({ source, name, unit: undefined, values, filled: 0, ...averageAndHighest(values) }) - 1;
  };

  const series = sources.map(seriesIn);
  const [ownNames, inKw] = [new Map<number, Set<string>>(), new Set<string>()];
  /** How many loads before this one have the same profile. Those out of service count too, so that the others keep their values. */
  const loadsWith = new Map<string, number>();
  for (const list of LISTS) {
    for (const item of list === "batteries" ? batteriesWithSize(network) : network[list]) {
      const { name, profile } = item;
      const number = loadsWith.get(profile ?? "") ?? 0;
      if (list === "loads") loadsWith.set(profile ?? "", number + 1);
      if (!item.inService || ("slack" in item && item.slack)) continue;
      const isTaken = [...ownNames.values()].some((names) => names.has(name ?? ""));
      const wanted = profile ?? (isTaken ? undefined : name);
      const canUse = (source: number, { active }: PairOfSeries): boolean =>
        profile !== undefined || sources[source].typical?.[active.name] === undefined;
      const found = wanted === undefined ? undefined : find(series, wanted, canUse);
      const label = (): string => describe(network, KIND_OF[list], item);
      const source = profile === undefined ? -1 : sources.findIndex(({ single = {} }) => Object.hasOwn(single, profile));
      if (source >= 0 && source < (found?.source ?? Infinity)) {
        const load = item as Load;
        const problem = list === "loads" ? whatIsWrong(load, sources[source]) : `"${profile}" only has values for loads.`;
        if (problem !== undefined) wrong.add(`${profile} ${problem}`, label(), problem);
        else {
          const column = columnForOne(source, load, number);
          followers.push({ list, item, column, reactiveColumn: column, size: "pMw", mwPerValue: load.pMw, mvarPerValue: load.qMvar, mvarAlways: 0 });
        }
        continue;
      }
      if (found === undefined) {
        if (profile === undefined) {
          if (list === "batteries") charging.push(item as BatteryAsLoad);
          else constant.push({ list, item });
        } else {
          const names = namesIn(sources);
          // Whoever has a file with a few names of their own has to see them, even if built-in ones are closer.
          const isClose = ownNamesIn(sources).length > FEW && probablyMeant(profile, names) !== undefined;
          const hint = isClose ? closestNames(profile, names) : ` ${valuesFor(names)}`;
          wrong.add(`profile ${profile}`, label(), `there are no values named "${profile}".${hint}`);
        }
        continue;
      }
      const { active, reactive } = found;
      const { stepMinutes } = calendarFor(found.source);
      const isInKw = profile === undefined && active.unit === undefined && sources[found.source].ownNamesInKw === true;
      if (isInKw) inKw.add(active.name);
      const column = columnFor(found.source, active.name, active);
      const { mean } = columns[column];
      const unit = isInKw ? KILOWATT : active.unit;
      const power = powerPerValue(item, { ...active, unit }, reactive, mean, stepMinutes);
      if (power.size === "mwhPerYear" && !(mean > 0)) {
        wrong.add(`mean ${column}`, label(), `mwhPerYear cannot set its size, because the values of "${active.name}" do not add up to more than 0.`);
      }
      const reactiveColumn = reactive ? columnFor(found.source, `${active.name} (reactive power)`, reactive) : column;
      followers.push({ list, item, column, reactiveColumn, ...power });
      if (profile === undefined) ownNames.set(found.source, (ownNames.get(found.source) ?? new Set()).add(wanted!));
    }
  }
  if (wrong.messages.length > 0) throw new NetworkError(wrong.messages);
  if (followers.length === 0) {
    const hint = valuesFor(namesIn(sources));
    throw new NetworkError(`No load or generator follows any values. It needs their name as its profile, or as its own name. ${hint}`);
  }

  const unused = [...ownNames.keys()].flatMap((source) =>
    Object.entries(sources[source].values).filter(([, values]) => !placeOf.has(values)).map(([name]) => name));
  return { followers, columns, constant, charging, calendarOf: calendarFor, unused, inKw: [...inKw] };
}

/** All batteries, with the power that values without a unit multiply. */
const batteriesWithSize = (network: Network): BatteryAsLoad[] =>
  batteriesAsLoads(network).map((item) => {
    const battery = network.batteries.get(item.id);
    return { ...item, pMw: battery.pMw ?? ratedMvaOfBattery(battery) };
  });

/** For how many hours a year a single load needs its full power. */
const hoursPerYear = ({ pMw, mwhPerYear, profile }: Load, { typical }: Profiles): number =>
  (mwhPerYear ?? typical?.[profile!]?.mwhPerYear ?? 0) / pMw;

/** Why a load cannot have values of its own. */
function whatIsWrong(load: Load, source: Profiles): string | undefined {
  const { pMw, profile } = load;
  if (!(pMw > 0) || isAverage(load)) return `"${profile}" needs pMw, the power while it is on, such as 0.0037 for 3.7 kW.`;
  const hours = hoursPerYear(load, source);
  if (hours <= mwhPerYearOf(1)) return undefined;
  const text = `with pMw ${pMw}, it can use at most ${short(mwhPerYearOf(pMw))} MWh in a year, and not ${short(hours * pMw)}.`;
  return `${text} pMw is in MW and mwhPerYear in MWh, so 3.7 kW is 0.0037 and 2000 kWh is 2.`;
}

const namesIn = (sources: readonly Profiles[]): string[] =>
  [...new Set(sources.flatMap(({ values, single = {} }) => [...Object.keys(single), ...Object.keys(values)]))];
/** Those that do not come with powerlib. */
const ownNamesIn = (sources: readonly Profiles[]): string[] =>
  sources.flatMap((source) => namesIn([source]).filter((name) => source.typical?.[name] === undefined));
/** The sources come in the order they were given, so the first names are those that matter most. */
const valuesFor = (names: readonly string[]): string =>
  names.length === 0 ? "There are none." : `There are values for ${shortList(names.map((name) => `"${name}"`), FEW)}.`;

/** Values with their name and unit. */
interface Series extends NameAndUnit {
  readonly values: ArrayLike<number>;
}

interface PairOfSeries {
  readonly active: Series;
  readonly reactive: Series | undefined;
}

/** The values of a source by all names that equipment can use for them: in full, and without the unit. */
function seriesIn({ values, reactive = {} }: Profiles): Map<string, PairOfSeries> {
  const all = Object.entries(values).map(([full, given]) => ({ full, values: given, ...splitUnit(full) }));
  const reactiveByName = new Map([
    ...all.filter(({ unit }) => unit?.isReactive).map((item) => [item.name, item] as const),
    ...Object.entries(reactive).map(([full, given]) => {
      const { name, unit } = splitUnit(full);
      return [name, { name, unit, values: given }] as const;
    }),
  ]);
  const pairs = all.filter(({ unit }) => !unit?.isReactive).map((active) => ({ active, reactive: reactiveByName.get(active.name) }));
  // If several have the same name with different units, the first one counts.
  return new Map([
    ...[...pairs].reverse().map((pair) => [pair.active.name, pair] as const),
    ...pairs.map((pair) => [pair.active.full, pair] as const),
  ]);
}

/** Finds the first source with values under this name. A name can say what the unit is, if the source does not. */
function find(
  series: ReadonlyArray<Map<string, PairOfSeries>>, wanted: string, canUse: (source: number, pair: PairOfSeries) => boolean,
): (PairOfSeries & { source: number }) | undefined {
  const { name, unit } = splitUnit(wanted);
  for (const [source, byName] of series.entries()) {
    const pair = byName.get(wanted) ?? byName.get(name);
    if (pair && canUse(source, pair)) return { source, ...pair, active: { ...pair.active, unit: pair.active.unit ?? unit } };
  }
  return undefined;
}

function averageAndHighest(values: Column["values"]): Pick<Column, "mean" | "highest"> {
  let [sum, count, highest] = [0, 0, 0];
  for (const value of values) {
    if (Number.isNaN(value)) continue;
    sum += value;
    count++;
    highest = Math.max(highest, Math.abs(value));
  }
  return { mean: sum / count, highest };
}

/** A column that powerlib works out by itself. Hardly anything needs its mean and its highest value, so they wait until somebody asks. */
export function workedOut({ name, unit }: Pick<Column, "name" | "unit">, valuesNow: () => Float64Array): Column {
  let known: Pick<Column, "mean" | "highest"> | undefined;
  const inShort = () => (known ??= averageAndHighest(valuesNow()));
  return {
    source: -1, name, unit, filled: 0,
    get values() { return valuesNow(); },
    get mean() { return inShort().mean; },
    get highest() { return inShort().highest; },
  };
}

/** Finds out how values become the power of one load or generator. */
function powerPerValue(
  item: Follower["item"], active: Series, reactive: Series | undefined, mean: number, stepMinutes: number,
): PowerPerValue {
  const { pMw, qMvar, mwhPerYear } = { qMvar: 0, mwhPerYear: undefined, ...item };
  const given = powerOf(active.unit, stepMinutes);
  // What somebody has measured for this equipment counts more than its energy.
  const isMeasured = item.profile === undefined && given !== undefined;
  const size = mwhPerYear !== undefined && !isMeasured ? "mwhPerYear" : given === undefined ? "pMw" : "values";
  const share = active.unit?.kind === "share" ? active.unit.size : 1;
  const mwPerValue = { pMw: pMw * share, mwhPerYear: averageMw(mwhPerYear ?? 0) / mean, values: given ?? 0 }[size];
  const power = { size, mwPerValue, mvarPerValue: 0, mvarAlways: 0 } as const;
  if (reactive !== undefined) {
    const mvar = powerOf(reactive.unit, stepMinutes);
    // If the energy sets the size of a measured power, that goes for both of its parts.
    if (mvar !== undefined) return { ...power, mvarPerValue: given === undefined ? mvar : (mvar * mwPerValue) / given };
    return { ...power, mvarPerValue: qMvar * (reactive.unit?.size ?? 1) };
  }
  if (pMw !== 0) return { ...power, mvarPerValue: (mwPerValue * qMvar) / pMw };
  // Without active power there is no ratio to keep.
  if (given !== undefined) return { ...power, mvarAlways: qMvar };
  return { ...power, mvarPerValue: size === "pMw" ? qMvar * share : qMvar / mean };
}
