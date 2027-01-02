import { NetworkError } from "../network/errors.ts";
import { quoted } from "../network/names.ts";
import { Calendar, type ClockChange, readTime } from "./calendar.ts";

/** Values over time, such as a year of measurements in steps of 15 minutes. */
export interface Profiles {
  /**
   * The values, under the names that equipment refers to. They are factors that multiply pMw, unless the name ends with a
   * unit: "Shop (kW)" is a power that takes the place of pMw, and "Shop (kWh)" the energy in each step. Equipment can
   * leave the unit out. All values start at the same time. NaN where one is missing.
   */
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
  /**
   * Factors for the reactive power, under the same names. They multiply qMvar. A name with a unit, such as "Shop (kvar)",
   * can also be among the other values. Without any, the ratio of qMvar to pMw stays the same.
   */
  readonly reactive?: Readonly<Record<string, ArrayLike<number>>> | undefined;
  /**
   * Whether values without a unit are a power in kW for equipment that has exactly their name, as in most files from
   * meters. For equipment that names them as its profile, they are factors in any case.
   */
  readonly ownNamesInKw?: boolean | undefined;
  /** What to know about the values, such as where they come from. The results repeat it. */
  readonly notes?: readonly string[] | undefined;
  /** For values that stand for a kind of equipment, such as homes. Only equipment that names them as its profile follows them. */
  readonly typical?: Readonly<Record<string, TypicalValues>> | undefined;
  /** Values under more names, which are different for every load that names them as its profile, such as those of single cars. */
  readonly single?: Readonly<Record<string, ValuesForOne>> | undefined;
}

/**
 * Makes the values for one load. They are shares of its pMw, which is the power while it is on, and add up to so many hours a
 * year at full power. The loads with this profile have numbers from 0 on, so that each can get values of its own.
 */
export type ValuesForOne = (number: number, hoursPerYear: number) => ArrayLike<number>;

export interface TypicalValues {
  /** Where the values come from and what to know about them, as a full sentence. The results repeat it if they are used. */
  readonly about: string;
  /**
   * How much energy a usual one uses in a year. The results warn if a load needs more than three times as much. Among the
   * values for single ones, it is what a load gets that has no mwhPerYear.
   */
  readonly mwhPerYear?: number | undefined;
  /** The highest pMw of a single one. The results warn if a load has more. */
  readonly highestMw?: number | undefined;
  /** For a single one: the name of values that fit better if a load stands for several. */
  readonly several?: string | undefined;
  /** For the mean of many: the name of values that fit a single one better. The results warn if it is on a single phase. */
  readonly one?: string | undefined;
  /**
   * For the mean of plants that face different ways: the names of their values, and which way each faces, such as
   * { "solar south": "south" }. The sunniest comes first. At most moments, some of them make more than the mean and others less.
   * Limits on the feed-in hold back those above them, and the mean hides that.
   */
  readonly facing?: Readonly<Record<string, string>> | undefined;
  /**
   * For the mean of a whole country: names of values that fit a single place better. The results warn if something at less
   * than 60 kV follows the mean.
   */
  readonly local?: readonly string[] | undefined;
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
