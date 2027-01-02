import { mostMwOf, shareLeft, sizeMwOf } from "../model/feed-in-limits.ts";
import { averageMw } from "../network/average-power.ts";
import type { BusId, StaticGenerator } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { type Column, type Follower, type Followers, workedOut } from "./followers.ts";
import { homesIn, type PowerOver, type PowerOverTime, together } from "./homes.ts";

/** What the static generators with a limit at one bus may feed in together. Equal homes share one of these. */
export interface Limit {
  /** The most that may reach the grid, and the size that it is a share of. */
  readonly mostMw: number;
  readonly sizeMw: number;
  /** What the loads and batteries there draw, which comes first, and what the static generators could feed in. */
  readonly drawn: PowerOverTime;
  readonly could: PowerOverTime;
}

/** What a limit does at each step of the whole calendar. */
export interface UnderLimit {
  readonly limit: Limit;
  /** What the static generators could feed in, and what the loads and batteries there draw. */
  readonly couldMw: Float64Array;
  readonly drawnMw: Float64Array;
  /** Which share of their power is left, and whether that is ever less than all of it. */
  readonly shares: Float64Array;
  readonly holdsBack: boolean;
}

/** A static generator with a limit. */
export interface Limited {
  readonly item: StaticGenerator;
  readonly limit: Limit;
  /** The column with what it could feed in, and the one with what it does. The same one if it never gets held back. */
  readonly could: number;
  readonly does: number;
  /** What 1 stands for in both of them. */
  readonly mwPerValue: number;
  readonly sizeMw: number;
  /** What says how large it is. If nothing does, its highest power stands in for that. */
  readonly sizeFrom: "pMw" | "snMva" | "built-in values" | "highest power";
}

export interface WithLimits extends Pick<Followers, "followers" | "columns" | "constant"> {
  readonly limited: readonly Limited[];
  /** How many columns have values of their own. Those after them have what is left under a limit, which follows from the others. */
  readonly ownColumns: number;
  /** Fills in all others, given the values in these at the same step. */
  holdBackAt(values: Float64Array): void;
  /** What one of the limits does all the time. Asking for another one overwrites the arrays. */
  underLimit(limit: Limit): UnderLimit;
}

/** With values in kW, pMw can be anything. If their highest one is between these shares of it, it probably is the size. */
const [LEAST, MOST] = [0.1, 1.3];

/**
 * Holds back static generators with a maxFeedInPercent. What counts is what reaches the grid from their bus, so what the loads and
 * batteries there draw comes first. Several of them at one bus share their limits, and each gives up the same share of its power.
 *
 * None of this depends on voltages, so it is known before the first power flow. It only depends on the other values at the same
 * step. So nobody has to keep a year of it for every home, which would take up a lot of memory.
 *
 * With onlyLimits, it finds the limits without holding anything back.
 */
export function holdBack(
  network: Network, { followers, columns: given, constant }: Pick<Followers, "followers" | "columns" | "constant">,
  isTypical: (column: Column) => boolean, powerOver: PowerOver, onlyLimits: boolean,
): WithLimits {
  const isLimited = ({ list, item }: Pick<Follower, "list" | "item">): boolean =>
    list === "staticGenerators" && (item as StaticGenerator).maxFeedInPercent !== undefined;
  const still = constant.filter(isLimited);
  const columns = [...given];
  // There can be a thousand kinds of homes. New arrays for each of them would take longer than everything else here.
  let under: UnderLimit | undefined;
  const underLimit = (limit: Limit): UnderLimit => {
    if (under?.limit === limit) return under;
    const [couldMw, drawnMw] = [powerOver(limit.could, columns, under?.couldMw), powerOver(limit.drawn, columns, under?.drawnMw)];
    const shares = under?.shares ?? new Float64Array(couldMw.length);
    let holdsBack = false;
    for (let i = 0; i < shares.length; i++) {
      shares[i] = shareLeft(couldMw[i], limit.mostMw, drawnMw[i]);
      if (shares[i] !== 1) holdsBack = true;
    }
    return (under = { limit, couldMw, drawnMw, shares, holdsBack });
  };
  if (still.length === 0 && !followers.some(isLimited)) {
    return { followers, columns, constant, limited: [], ownColumns: columns.length, holdBackAt: () => {}, underLimit };
  }

  // What always makes the same follows nothing but ones here, so that its limit can change that.
  const ones = columns.length;
  if (still.length > 0) {
    const values = powerOver({ alwaysMw: 1, mwPerValue: new Map() }, columns);
    columns.push(workedOut({ name: "1", unit: undefined }, () => values));
  }
  const ownColumns = columns.length;
  const limitedAt = new Map<BusId, Follower[]>();
  for (const follower of [...followers.filter(isLimited), ...still.map(({ item }) => withOnes(item as StaticGenerator, ones))]) {
    limitedAt.set(follower.item.bus, [...(limitedAt.get(follower.item.bus) ?? []), follower]);
  }

  const homes = homesIn(network, { followers, constant });
  const known = new Map<string, { limit: Limit; heldIn: ReadonlyMap<number, number> | undefined }>();
  const [limited, instead]: [Limited[], Map<Follower["item"], Follower>] = [[], new Map()];
  for (const [bus, here] of limitedAt) {
    const { loads, batteries } = homes.get(bus)!;
    const sizes = here.map((follower) => sizeOf(follower, columns[follower.column], isTypical));
    const limit: Limit = {
      mostMw: here.reduce((sum, { item }, i) => sum + mostMwOf(item as StaticGenerator, sizes[i].sizeMw), 0),
      sizeMw: sizes.reduce((sum, { sizeMw }) => sum + sizeMw, 0),
      drawn: together(loads, batteries),
      could: together(...here.map(({ item, column, mwPerValue }) => only(column, mwPerValue * item.scaling))),
    };
    const parts = [limit.drawn, limit.could].map(({ alwaysMw, mwPerValue }) => [alwaysMw, ...mwPerValue]);
    const key = JSON.stringify([limit.mostMw, limit.sizeMw, ...parts]);
    if (!known.has(key)) known.set(key, { limit, heldIn: onlyLimits ? undefined : addHeldBack(limit, columns, underLimit, powerOver) });
    const { limit: shared, heldIn } = known.get(key)!;
    here.forEach((follower, i) => {
      const { item, column, reactiveColumn, mwPerValue } = follower;
      const does = heldIn?.get(column) ?? column;
      instead.set(item, { ...follower, column: does, reactiveColumn: reactiveColumn === column ? does : reactiveColumn });
      limited.push({ item: item as StaticGenerator, limit: shared, could: column, does, mwPerValue: mwPerValue * item.scaling, ...sizes[i] });
    });
  }

  const held = [...known.values()].flatMap(({ limit: { mostMw, could, drawn }, heldIn }) =>
    heldIn === undefined ? [] : [{ mostMw, couldAt: sumAt(could), drawnAt: sumAt(drawn), pairs: [...heldIn] }]);
  return {
    followers: [...followers.map((follower) => instead.get(follower.item) ?? follower), ...still.map(({ item }) => instead.get(item)!)],
    columns, constant: constant.filter((each) => !isLimited(each)), limited, ownColumns, underLimit,
    holdBackAt(values) {
      for (const { mostMw, couldAt, drawnAt, pairs } of held) {
        const share = shareLeft(couldAt(values), mostMw, drawnAt(values));
        for (const [could, does] of pairs) values[does] = values[could] * share;
      }
    },
  };
}

/** The power of something that follows a single column. */
export const only = (column: number, mwPerValue: number): PowerOverTime => ({ alwaysMw: 0, mwPerValue: new Map([[column, mwPerValue]]) });

/** A static generator without values as something that follows nothing but ones. */
function withOnes(item: StaticGenerator, ones: number): Follower {
  const { pMw, qMvar, mwhPerYear } = item;
  const mwPerValue = mwhPerYear === undefined ? pMw : averageMw(mwhPerYear);
  const mvar = pMw === 0 ? { mvarPerValue: 0, mvarAlways: qMvar } : { mvarPerValue: (qMvar * mwPerValue) / pMw, mvarAlways: 0 };
  return { list: "staticGenerators", item, column: ones, reactiveColumn: ones, size: "pMw", mwPerValue, ...mvar };
}

/** What a limit is a share of, in MW: pMw, unless there is none or it cannot be right next to the energy or the values. */
function sizeOf(
  { item: anyItem, size, mwPerValue }: Follower, column: Column, isTypical: (column: Column) => boolean,
): Pick<Limited, "sizeMw" | "sizeFrom"> {
  const item = anyItem as StaticGenerator;
  const given = { sizeMw: sizeMwOf(item), sizeFrom: "pMw" } as const;
  if (size === "pMw") return given;
  const ofOne = Math.abs(mwPerValue * item.scaling);
  const highest = ofOne * column.highest;
  if (highest > LEAST * given.sizeMw && highest < MOST * given.sizeMw) return given;
  // In the built-in values, 1 is the size. In others, nobody knows.
  if (isTypical(column)) return { sizeMw: ofOne, sizeFrom: "built-in values" };
  return item.snMva === undefined ? { sizeMw: highest, sizeFrom: "highest power" } : { sizeMw: item.snMva, sizeFrom: "snMva" };
}

/** How much some power is, given the values of all columns at one step. */
export function sumAt({ alwaysMw, mwPerValue }: PowerOverTime): (values: Float64Array) => number {
  const [columns, factors] = [[...mwPerValue.keys()], [...mwPerValue.values()]];
  return (values) => {
    let mw = alwaysMw;
    for (let i = 0; i < columns.length; i++) mw += values[columns[i]] * factors[i];
    return mw;
  };
}

/**
 * Adds a column with what is left under the limit for each one that its static generators follow. Returns their numbers, or
 * undefined if the limit never holds anything back.
 */
function addHeldBack(
  limit: Limit, columns: Column[], underLimit: WithLimits["underLimit"], powerOver: PowerOver,
): Map<number, number> | undefined {
  if (!underLimit(limit).holdsBack) return undefined;
  const valuesWith = (could: number): Float64Array => {
    const values = powerOver(only(could, 1), columns);
    const { shares } = underLimit(limit);
    for (let i = 0; i < values.length; i++) values[i] *= shares[i];
    return values;
  };
  // A year of it for every kind of home would take up a lot of memory, so nothing here keeps the values.
  return new Map([...limit.could.mwPerValue.keys()].map((could) => [could, columns.push(workedOut(columns[could], () => valuesWith(could))) - 1]));
}
