import type { HeldBackMw } from "../model/feed-in-limits.ts";
import { findSupply } from "../model/supply.ts";
import type { BusId } from "../network/equipment.ts";
import { lookupIn } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { type Limit, only } from "../profiles/held-back.ts";
import type { Timetable } from "../profiles/timetable.ts";
import type { EngineResult } from "./result-types.ts";
import type { HeldBack } from "./time-series-types.ts";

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

/** What each limit holds back at these steps. Without supply, that is nothing. */
export function heldBackOver({ limited, calendar, powerOver }: Timetable, steps: Int32Array, hasSupply: (bus: BusId) => boolean): HeldBack[] {
  const hoursPerStep = calendar.stepMinutes / 60;
  /** The most that would reach the grid from a bus without the limit there, in percent. Undefined if the size is unknown. */
  const highestUnder = new Map<Limit, number | undefined>();
  const highestOf = (limit: Limit): number | undefined => {
    if (!highestUnder.has(limit)) {
      const [could, drawn] = [powerOver(limit.could), powerOver(limit.drawn)];
      const highest = steps.reduce((most, step) => Math.max(most, could[step] - drawn[step]), 0);
      highestUnder.set(limit, limit.sizeMw === Infinity ? undefined : highest === 0 ? 0 : (100 * highest) / limit.sizeMw);
    }
    return highestUnder.get(limit);
  };
  /** For each column: the energy behind it if 1 is 1 MW, how much of that is held back, and for how long. */
  const known = new Map<string, { mwh: number; lost: number; hours: number }>();
  const sumsOf = (could: number, does: number): { mwh: number; lost: number; hours: number } => {
    const key = `${could} ${does}`;
    if (!known.has(key)) {
      const before = powerOver(only(could, 1));
      const after = could === does ? before : powerOver(only(does, 1));
      const sums = { mwh: 0, lost: 0, hours: 0 };
      for (const step of steps) {
        sums.mwh += before[step] * hoursPerStep;
        if (before[step] === after[step]) continue;
        sums.lost += (before[step] - after[step]) * hoursPerStep;
        sums.hours += hoursPerStep;
      }
      known.set(key, sums);
    }
    return known.get(key)!;
  };
  return limited.map(({ item: { id, name, bus }, limit, could, does, mwPerValue, sizeMw: size }) => {
    const sizeMw = size === Infinity ? undefined : size;
    if (!hasSupply(bus)) return { id, name, mwh: 0, percent: 0, hours: 0, sizeMw, highestPercent: undefined };
    const { mwh, lost, hours } = sumsOf(could, does);
    return { id, name, mwh: lost * mwPerValue, percent: lost === 0 ? 0 : (100 * lost) / mwh, hours, sizeMw, highestPercent: highestOf(limit) };
  }).sort((a, b) => a.id - b.id);
}
