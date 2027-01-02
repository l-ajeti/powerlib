import { ratedMvaOfBattery, USUAL_BATTERY } from "../model/batteries.ts";
import type { Battery } from "../network/equipment.ts";
import { isWithin, readHours } from "../network/hours.ts";
import type { Calendar } from "./calendar.ts";

const DAY = 24 * 60;
/** Contents that differ by less than this share of the capacity are the same. */
const SAME = 1e-12;

/** What a battery does over time. */
export interface Schedule {
  /** What it draws at each step in MW. Below 0 while it feeds in. */
  readonly powers: Float64Array;
  /** What it holds before the first step in MWh. That is also what it ends with. */
  readonly startMwh: number;
  /** How much more it holds after it has charged with 1 MW for one step, and how much less after it has fed in 1 MW. */
  readonly perMwIn: number;
  readonly perMwOut: number;
}

/**
 * Returns a function that works out what a battery does, from what its home draws without it at each step in MW. That is below 0
 * while the solar there makes more than the home needs, and NaN where a value is missing. The battery does nothing then.
 *
 * It only depends on its home, so all of this is known before the first power flow.
 */
export function chargingOver(calendar: Calendar): (home: Float64Array, battery: Battery) => Schedule {
  const { stepMinutes, minutes, size } = calendar;
  const starts = Array.from(minutes.keys()).filter((step) => step === 0 || calendar.dayOf(step) !== calendar.dayOf(step - 1));
  const days = starts.map((first, i) => [first, starts[i + 1] ?? size] as const);
  const never = new Uint8Array(size);
  const known = new Map<string, Uint8Array>();
  /** When it fills up from the grid. What counts is the middle of each step. */
  const fromGrid = (charging: string): Uint8Array => {
    const hours = readHours(charging);
    if (hours === undefined) return never;
    if (!known.has(charging)) known.set(charging, Uint8Array.from(minutes, (start) => Number(isWithin(hours, (start + stepMinutes / 2) % DAY))));
    return known.get(charging)!;
  };
  return (home, battery) => {
    const { charging = USUAL_BATTERY.charging } = battery;
    return schedule(home, battery, stepMinutes / 60, fromGrid(charging), days, charging === "solar peak");
  };
}

/** What a battery holds before each step in MWh, and after the last one, as a new array or in the one that it gets. */
export function contentsOf(
  { powers, startMwh, perMwIn, perMwOut }: Schedule, into: Float64Array = new Float64Array(powers.length + 1),
): Float64Array {
  into[0] = startMwh;
  for (let i = 0; i < powers.length; i++) into[i + 1] = into[i] + powers[i] * (powers[i] > 0 ? perMwIn : perMwOut);
  return into;
}

/** If it waits for the peak, it only takes the highest solar power of each day. */
function schedule(
  home: Float64Array, battery: Battery, hours: number, fromGrid: Uint8Array, days: ReadonlyArray<readonly [number, number]>, waits: boolean,
): Schedule {
  const { capacityMwh, efficiencyPercent = USUAL_BATTERY.efficiencyPercent } = battery;
  const mostMw = ratedMvaOfBattery(battery);
  // Half of the losses come up while it charges, and the other half while it feeds in.
  const kept = Math.sqrt(efficiencyPercent / 100);
  const [perMwIn, perMwOut] = [kept * hours, hours / kept];
  const powers = new Float64Array(home.length);

  /** Goes through some steps, and returns what the battery holds after them. It only takes solar power above this level. */
  const run = (from: number, end: number, start: number, levelMw: number): number => {
    let content = start;
    for (let i = from; i < end; i++) {
      const needed = home[i];
      powers[i] = 0;
      if (needed < 0 || (fromGrid[i] === 1 && !Number.isNaN(needed))) {
        const spare = fromGrid[i] === 1 ? mostMw : Math.min(-needed - levelMw, mostMw);
        const room = (capacityMwh - content) / perMwIn;
        if (spare >= room) {
          powers[i] = room;
          content = capacityMwh;
        } else if (spare > 0) {
          powers[i] = spare;
          content += spare * perMwIn;
        }
      } else if (needed > 0 && content > 0) {
        const wanted = Math.min(needed, mostMw);
        const left = content / perMwOut;
        powers[i] = -Math.min(wanted, left);
        content = wanted >= left ? 0 : content - wanted * perMwOut;
      }
    }
    return content;
  };

  // How much too much there is with a level, how fast that falls if the level rises, and the last step at which it is most.
  let [over, slope, fullAt] = [0, 0, 0];
  /** Finds that out, as if the battery had no end. */
  const overfill = (from: number, end: number, start: number, levelMw: number): void => {
    let content = start;
    let most = -Infinity;
    let counted = 0;
    for (let i = from; i < end; i++) {
      const needed = home[i];
      if (needed < 0) {
        const spare = -needed - levelMw;
        if (spare >= mostMw) content += mostMw * perMwIn;
        else if (spare > 0) {
          content += spare * perMwIn;
          counted++;
        }
        if (content >= most) {
          most = content;
          slope = counted * perMwIn;
          fullAt = i;
        }
      } else if (needed > 0) {
        content -= Math.min(needed, mostMw) * perMwOut;
        if (content <= 0) content = counted = 0;
      }
    }
    over = most - capacityMwh;
  };
  /** The lowest level at which all the solar power above it fits in. The battery is full at fullAt then. */
  const lowestLevel = (from: number, end: number, start: number): number => {
    overfill(from, end, start, 0);
    if (over <= SAME * capacityMwh) return 0;
    let [level, low, high] = [0, 0, 0];
    for (let i = from; i < end; i++) high = Math.max(high, -home[i] || 0);
    while (Math.abs(over) > SAME * capacityMwh && high - low > SAME * high) {
      if (over > 0) low = level;
      else high = level;
      // What is too much falls along straight lines, so this is mostly right after a few tries.
      const next = slope > 0 ? level + over / slope : 0;
      level = next > low && next < high ? next : (low + high) / 2;
      overfill(from, end, start, level);
    }
    return level;
  };
  /** Once it is full, a lower level counts for the rest of the day. */
  const waitForPeak = (from: number, end: number, start: number): number => {
    let content = start;
    for (let first = from; first < end; ) {
      const level = lowestLevel(first, end, content);
      const next = level > 0 ? fullAt + 1 : end;
      content = run(first, next, content, level);
      first = next;
    }
    return content;
  };

  const dayFrom = waits ? waitForPeak : (from: number, end: number, start: number): number => run(from, end, start, 0);
  /** What it held at the start of each day the last time, and at the end. */
  const before = new Float64Array(days.length + 1).fill(NaN);
  const goThrough = (start: number): number => {
    let content = start;
    for (const [i, [from, end]] of days.entries()) {
      // If it holds the same as the last time, everything from here on is the same too. That is mostly after the first night.
      if (content === before[i]) return before[days.length];
      before[i] = content;
      content = dayFrom(from, end, content);
    }
    return (before[days.length] = content);
  };
  // The time repeats, so that it ends with what it has started with. One of these two always leads there: an empty battery if it
  // gives back more than it can take in, and otherwise a full one.
  let start = 0;
  for (const first of [0, capacityMwh]) {
    start = goThrough(first);
    if (Math.abs(goThrough(start) - start) <= SAME * capacityMwh) break;
  }
  return { powers, startMwh: start, perMwIn, perMwOut };
}
