import type { HeldBackMw } from "../model/feed-in-limits.ts";
import { findSupply } from "../model/supply.ts";
import type { BusId } from "../network/equipment.ts";
import { lookupIn } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Column } from "../profiles/followers.ts";
import { type Limit, only } from "../profiles/held-back.ts";
import type { Profiles } from "../profiles/profiles.ts";
import { buildTimetable, type Timetable } from "../profiles/timetable.ts";
import type { EngineResult } from "./result-types.ts";
import type { HeldBack, HeldBackByDirection } from "./time-series-types.ts";

/** Adds how much more each static generator with a limit could feed in to the results of one moment. Without supply, that is nothing. */
export function withHeldBack<Result extends EngineResult>(network: Network, result: Result, heldBackMw: HeldBackMw): Result {
  if (!result.converged || heldBackMw.size === 0) return result;
  const staticGenerators = result.staticGenerators.map((each) => {
    const mw = heldBackMw.get(each.id);
    if (mw === undefined) return each;
    return { ...each, heldBackMw: result.buses[network.staticGenerators.get(each.id).bus].energised ? mw : 0 };
  });
  return { ...result, staticGenerators, staticGenerator: lookupIn("static generator", staticGenerators) };
}

/** The same for one step of a time series. */
export function withHeldBackAt<Result extends EngineResult>({ rest, limited, valuesAt }: Timetable, step: number, result: Result): Result {
  const values = valuesAt(step);
  return withHeldBack(rest, result, new Map(limited.map(({ item, could, does, mwPerValue }) => {
    return [item.id, (values[could] - values[does]) * mwPerValue];
  })));
}

/** Returns a function that says how much all limits together hold back at a step, in MW. */
export function allHeldBack({ rest, limited, valuesAt }: Timetable): (step: number) => number {
  if (limited.length === 0) return () => 0;
  const { nodeOfBus } = findSupply(rest);
  const pairs = new Map<string, { could: number; does: number; mw: number }>();
  for (const { item, could, does, mwPerValue } of limited) {
    if (could === does || nodeOfBus[item.bus] < 0) continue;
    const key = `${could} ${does}`;
    pairs.set(key, { could, does, mw: (pairs.get(key)?.mw ?? 0) + mwPerValue });
  }
  const all = [...pairs.values()];
  return (step) => {
    const values = valuesAt(step);
    let mw = 0;
    for (const each of all) mw += (values[each.could] - values[each.does]) * each.mw;
    return mw;
  };
}

/** What a limit does over some time. */
interface Sums {
  /** The most that would reach the grid without it, in percent. Undefined if nobody knows what the limit is a share of. */
  readonly highestPercent: number | undefined;
  /** For each column that its static generators could follow: the energy if 1 is 1 MW, how much of that it holds back, and for how long. */
  readonly columns: ReadonlyMap<number, { readonly mwh: number; readonly lost: number; readonly hours: number }>;
}

/** What each limit holds back at these steps. Without supply, that is nothing. */
export function heldBackOver({ limited, calendar, powerOver, underLimit }: Timetable, steps: Int32Array, hasSupply: (bus: BusId) => boolean): HeldBack[] {
  const hoursPerStep = calendar.stepMinutes / 60;
  // Most of them follow the same values.
  let last: { readonly column: number; readonly values: Float64Array } | undefined;
  const valuesIn = (column: number): Float64Array => {
    if (last?.column !== column) last = { column, values: powerOver(only(column, 1), last?.values) };
    return last.values;
  };
  const sumUp = (limit: Limit): Sums => {
    const { couldMw, drawnMw, shares } = underLimit(limit);
    let highest = 0;
    for (let i = 0; i < steps.length; i++) {
      const mw = couldMw[steps[i]] - drawnMw[steps[i]];
      if (mw > highest) highest = mw;
    }
    const columns = Array.from(limit.could.mwPerValue.keys(), (column) => {
      const values = valuesIn(column);
      let [sum, lost, count] = [0, 0, 0];
      for (let i = 0; i < steps.length; i++) {
        const could = values[steps[i]];
        const does = could * shares[steps[i]];
        sum += could;
        if (could === does) continue;
        lost += could - does;
        count++;
      }
      return [column, { mwh: sum * hoursPerStep, lost: lost * hoursPerStep, hours: count * hoursPerStep }] as const;
    });
    return { highestPercent: limit.sizeMw === Infinity ? undefined : highest === 0 ? 0 : (100 * highest) / limit.sizeMw, columns: new Map(columns) };
  };
  const known = new Map<Limit, Sums>();
  return limited.map(({ item: { id, name, bus }, limit, could, mwPerValue, sizeMw: size }) => {
    const sizeMw = size === Infinity ? undefined : size;
    if (!hasSupply(bus)) return { id, name, mwh: 0, couldMwh: 0, percent: 0, hours: 0, sizeMw, highestPercent: undefined };
    if (!known.has(limit)) known.set(limit, sumUp(limit));
    const { highestPercent, columns } = known.get(limit)!;
    const { mwh, lost, hours } = columns.get(could)!;
    const percent = lost === 0 ? 0 : (100 * lost) / mwh;
    return { id, name, mwh: lost * mwPerValue, couldMwh: mwh * mwPerValue, percent, hours, sizeMw, highestPercent };
  }).sort((a, b) => a.id - b.id);
}

/** Batteries do something else for each way that roofs face. With more kinds of them than this, it is only the sunniest one. */
const MOST_KINDS = 300;

/**
 * The same in total, if each plant faced one way, and did not follow the mean of several. Undefined if nothing with a limit
 * follows such a mean.
 */
export function heldBackByDirection(
  network: Network, sources: readonly Profiles[], { limited, columns, schedules }: Timetable, steps: Int32Array, hasSupply: (bus: BusId) => boolean,
): HeldBackByDirection | undefined {
  const facingOf = ({ source, name }: Column) => sources[source]?.typical?.[name]?.facing;
  const mean = limited.map(({ could }) => columns[could]).find((column) => facingOf(column) !== undefined);
  if (mean === undefined) return undefined;
  const ways = Object.entries(facingOf(mean)!);
  const isQuick = new Set(schedules.values()).size <= MOST_KINDS;
  const all = (isQuick ? ways : ways.slice(0, 1)).map(([profile, facing]) => {
    const instead = ({ source, name }: Column): ArrayLike<number> | undefined => (name === mean.name ? sources[source].values[profile] : undefined);
    return { facing, profile, ...totalOf(heldBackOver(buildTimetable(network, sources, { instead, onlyLimits: true }), steps, hasSupply)) };
  });
  const { mwh, percent } = totalOf(all);
  return {
    insteadOf: mean.name, directions: all.map(({ couldMwh: _, ...each }) => each),
    evenly: isQuick ? { mwh: mwh / ways.length, percent } : undefined,
  };
}

function totalOf(all: ReadonlyArray<Pick<HeldBack, "mwh" | "couldMwh">>): Pick<HeldBack, "mwh" | "couldMwh" | "percent"> {
  const [mwh, couldMwh] = (["mwh", "couldMwh"] as const).map((field) => all.reduce((sum, each) => sum + each[field], 0));
  return { mwh, couldMwh, percent: mwh === 0 ? 0 : (100 * mwh) / couldMwh };
}
