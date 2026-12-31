import { NetworkError } from "../network/errors.ts";
import { quoted } from "../network/names.ts";
import { Calendar, type ClockChange, readTime } from "./calendar.ts";

/** Values over time, such as a year of measurements in steps of 15 minutes. */
export interface Profiles {
  /** The values, under the names that equipment refers to. All of them start at the same time. NaN where one is missing. */
  readonly values: Readonly<Record<string, ArrayLike<number>>>;
  /** Time from one value to the next in whole minutes, such as 15 or 60. Each value counts for all of it. */
  readonly stepMinutes: number;
  /**
   * Local time of the first value, such as "2025-01-01 00:00". Without it, values for 365 or 366 days start on 1 January,
   * and values for one day count for every day.
   */
  readonly start?: string | undefined;
  /** Where the clock changes from winter to summer time or back. */
  readonly clockChanges?: readonly ClockChange[] | undefined;
  /** Names whose values are a power in MW. They take the place of pMw. All others are factors that multiply it. */
  readonly inMw?: readonly string[] | undefined;
  /**
   * Values for the reactive power, under the same names. They multiply qMvar, or take its place in Mvar if the name is
   * in inMw. Without them, the ratio of qMvar to pMw stays the same.
   */
  readonly reactive?: Readonly<Record<string, ArrayLike<number>>> | undefined;
  /**
   * Names from a file that does not say what the values are. They are a power in kW for equipment with exactly this name,
   * and factors for equipment that has the name as its profile.
   */
  readonly withoutUnit?: readonly string[] | undefined;
  /** What to know about the values, such as where they come from. The results repeat it. */
  readonly notes?: readonly string[] | undefined;
}

/** Checks the values and works out when each of them starts. */
export function calendarOf({ values, reactive = {}, stepMinutes, start, clockChanges }: Profiles): Calendar {
  if (!(Number.isInteger(stepMinutes) && stepMinutes > 0)) {
    throw new NetworkError(`stepMinutes must be a whole number of minutes, got ${quoted(stepMinutes)}.`);
  }
  const all = [...Object.entries(values), ...Object.entries(reactive)];
  const size = all[0]?.[1].length ?? 0;
  if (size === 0) throw new NetworkError("There are no values over time.");
  const other = all.find(([, { length }]) => length !== size);
  if (other !== undefined) {
    throw new NetworkError(`All values need the same steps, but "${all[0][0]}" has ${size} and "${other[0]}" ${other[1].length}.`);
  }
  const first = start === undefined ? undefined : readTime(start);
  if (start !== undefined && first === undefined) {
    throw new NetworkError(`start must be a time such as "2025-01-01 00:00", got ${quoted(start)}.`);
  }
  return Calendar.startingAt(first, stepMinutes, size, clockChanges);
}

/** Gaps up to this long are filled with values in between those around them. */
const LONGEST_GAP_MINUTES = 60;

/** A copy of the values without short gaps, and how many of them were missing there. Longer gaps stay NaN. */
export function withoutGaps(given: ArrayLike<number>, stepMinutes: number): { values: Float64Array; filled: number } {
  const values = Float64Array.from({ length: given.length }, (_, i) => (Number.isFinite(given[i]) ? given[i] : NaN));
  let filled = 0;
  for (let i = 1; i < values.length; i++) {
    if (!Number.isNaN(values[i]) || Number.isNaN(values[i - 1])) continue;
    let end = i;
    while (end < values.length && Number.isNaN(values[end])) end++;
    if (end < values.length && (end - i) * stepMinutes <= LONGEST_GAP_MINUTES) {
      const [before, after, steps] = [values[i - 1], values[end], end - i + 1];
      for (let k = i; k < end; k++) values[k] = before + ((after - before) * (k - i + 1)) / steps;
      filled += end - i;
    }
    i = end;
  }
  return { values, filled };
}
