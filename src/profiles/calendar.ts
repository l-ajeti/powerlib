import { NetworkError } from "../network/errors.ts";
import { quoted } from "../network/names.ts";

const HOUR = 60;
const DAY = 24 * HOUR;
/** 1 January 1970 was a Thursday. */
const FIRST_MONDAY = 4 * DAY;
export const MONTHS = [
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
];

/** A time in minutes since the start of 1970, as a clock on the wall shows it. Undefined if there is no such time. */
export function wallTime(year: number, month: number, day: number, hour = 0, minute = 0): number | undefined {
  const midnight = new Date(Date.UTC(year, month - 1, day));
  // Without this, 31 February would become 3 March.
  const exists = midnight.getUTCMonth() === month - 1 && midnight.getUTCDate() === day;
  if (!exists || hour > 24 || minute > 59) return undefined;
  return midnight.getTime() / 60_000 + hour * HOUR + minute;
}

/** Reads "2025-07-09", "2025-07-09 12:00" and "2025-07-09T12:00:00+02:00". The time counts as local time in any case. */
export function readTime(text: string): number | undefined {
  const parts = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d(?::?\d\d)?)?)?$/.exec(text.trim());
  if (parts === null) return undefined;
  const [year, month, day, hour, minute] = parts.slice(1).map((part) => (part === undefined ? 0 : Number(part)));
  return wallTime(year, month, day, hour, minute);
}

export const greatestCommonDivisor = (a: number, b: number): number => (b === 0 ? a : greatestCommonDivisor(b, a % b));

const isOnlyDate = (text: string): boolean => /^\d{4}-\d\d-\d\d$/.test(text.trim());
const dateOf = (minutes: number): Date => new Date(minutes * 60_000);
const clock = (minutes: number): string => dateOf(minutes).toISOString().slice(11, 16);

/** A jump of the clock, such as 60 minutes ahead in March and 60 back in October. */
export interface ClockChange {
  /** The first step after the jump. */
  readonly step: number;
  readonly minutes: number;
}

/** When the steps of a calculation or of some values begin. */
export class Calendar {
  readonly stepMinutes: number;
  /** "dated" with real dates, "year" for a whole year without dates, or "undated". */
  readonly kind: "dated" | "year" | "undated";
  /** What a clock on the wall shows at the start of each step, in minutes. Undated values start at 0. */
  readonly minutes: Int32Array;

  constructor(kind: Calendar["kind"], stepMinutes: number, minutes: Int32Array) {
    this.kind = kind;
    this.stepMinutes = stepMinutes;
    this.minutes = minutes;
  }

  /** Without a start, values for 365 or 366 days begin on 1 January. */
  static startingAt(
    start: number | undefined, stepMinutes: number, size: number, clockChanges: readonly ClockChange[] = [],
  ): Calendar {
    const days = (size * stepMinutes) / DAY;
    const kind = start !== undefined ? "dated" : days === 365 || days === 366 ? "year" : "undated";
    // For a year without dates, any year of that length will do.
    let now = start ?? (kind === "year" ? wallTime(days === 366 ? 2000 : 2001, 1, 1)! : 0);
    const jumps = new Map(clockChanges.map(({ step, minutes }) => [step, minutes]));
    const minutes = new Int32Array(size);
    for (let step = 0; step < size; step++, now += stepMinutes) {
      now += jumps.get(step) ?? 0;
      minutes[step] = now;
    }
    return new Calendar(kind, stepMinutes, minutes);
  }

  /** How many steps there are. */
  get size(): number {
    return this.minutes.length;
  }

  /** How long a clock runs from the first step to the end of the last one, in days. */
  get days(): number {
    return (this.size * this.stepMinutes) / DAY;
  }

  /** The same time in shorter steps. A whole number of them has to fit into one of the present steps. */
  inStepsOf(stepMinutes: number): Calendar {
    const parts = this.stepMinutes / stepMinutes;
    const minutes = new Int32Array(this.size * parts);
    for (let i = 0; i < minutes.length; i++) minutes[i] = this.minutes[Math.floor(i / parts)] + (i % parts) * stepMinutes;
    return new Calendar(this.kind, stepMinutes, minutes);
  }

  /** "2025-07-09 12:00", or "9 July 12:00" in a year without dates, or "12:00" in a single day. */
  timeAt(step: number): string {
    const minutes = this.minutes[step];
    const date = dateOf(minutes);
    if (this.kind === "dated") return `${date.toISOString().slice(0, 10)} ${clock(minutes)}`;
    if (this.kind === "year") return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${clock(minutes)}`;
    const isOneDay = this.size * this.stepMinutes <= DAY;
    return isOneDay ? clock(minutes) : `day ${Math.floor(minutes / DAY) + 1} ${clock(minutes)}`;
  }

  /** "2025-07", or "July" in a year without dates. Undefined without both. */
  monthAt(step: number): string | undefined {
    if (this.kind === "undated") return undefined;
    const date = dateOf(this.minutes[step]);
    return this.kind === "dated" ? date.toISOString().slice(0, 7) : MONTHS[date.getUTCMonth()];
  }

  /** The number of its day. Each day has another one. */
  dayOf(step: number): number {
    return Math.floor(this.minutes[step] / DAY);
  }

  /** The step that a time belongs to, which can also be the number of one. */
  stepOf(time: string | number): number {
    const step = typeof time === "number" ? time : this.stepAt(time);
    if (step >= 0 && step < this.size) return step;
    throw new NetworkError(`There are no values for ${quoted(time)}. They go from ${this.timeAt(0)} to ${this.timeAt(this.size - 1)}.`);
  }

  /** The step that a time belongs to, or -1. After the clock goes back, that is the first of the two. */
  stepAt(time: string): number {
    const wanted = this.#read(time);
    if (wanted === undefined) return -1;
    return this.minutes.findIndex((minutes) => minutes <= wanted && wanted < minutes + this.stepMinutes);
  }

  /** The first step of a part of the calendar, and the one after its last. A date without a time means the whole day. */
  between(from: string | undefined, to: string | undefined): { first: number; end: number } {
    const read = (field: string, text: string): number => {
      const minutes = this.#read(text);
      if (minutes === undefined) throw new NetworkError(`${field} must be a time such as "${this.timeAt(0)}", got ${quoted(text)}.`);
      return minutes;
    };
    const lowest = from === undefined ? -Infinity : read("from", from);
    const highest = to === undefined ? Infinity : read("to", to) + (this.#isWholeDay(to) ? DAY : 1);
    const isInside = (minutes: number): boolean => minutes >= lowest && minutes < highest;
    const first = this.minutes.findIndex(isInside);
    if (first < 0) {
      const all = `They go from ${this.timeAt(0)} to ${this.timeAt(this.size - 1)}.`;
      throw new NetworkError(`There are no values from ${from ?? "the start"} to ${to ?? "the end"}. ${all}`);
    }
    let end = this.size;
    while (!isInside(this.minutes[end - 1])) end--;
    return { first, end };
  }

  #isWholeDay(text: string): boolean {
    return this.kind === "dated" ? isOnlyDate(text) : !text.includes(":");
  }

  #read(text: string): number | undefined {
    if (this.kind === "dated") return readTime(text);
    const parts = /^(?:(?:day (?<day>\d+)|(?<date>\d+) (?<month>[A-Z][a-z]+))(?: |$))?(?:(?<hour>\d\d?):(?<minute>\d\d))?$/.exec(text.trim());
    const { day = "1", date, month, hour = "0", minute = "0" } = parts?.groups ?? {};
    if (!parts?.[0] || (month === undefined) !== (this.kind === "undated")) return undefined;
    if (month === undefined) return Number(hour) > 24 ? undefined : (Number(day) - 1) * DAY + Number(hour) * HOUR + Number(minute);
    const year = dateOf(this.minutes[0]).getUTCFullYear();
    return wallTime(year, MONTHS.indexOf(month) + 1, Number(date), Number(hour), Number(minute));
  }
}

/** Whether some steps of a calendar get what belongs to the same day in another year. */
export const usesAnotherYear = (from: Calendar, wanted: Calendar, places: Int32Array): boolean =>
  from.kind === "dated" && wanted.kind === "dated" &&
  places.some((place, step) => place >= 0 && Math.abs(from.minutes[place] - wanted.minutes[step]) >= DAY);

/**
 * Finds the step of one calendar that covers each step of another one, or -1 where none does.
 *
 * Values for a single day repeat every day, and those for a week without dates every week from Monday to Sunday. Where a
 * calendar with dates has none, it takes the same day and time in another year.
 */
export function placesIn(from: Calendar, wanted: Calendar): Int32Array {
  const places = new Int32Array(wanted.size).fill(-1);
  const isSame = from.size === wanted.size && from.minutes.every((minutes, step) => minutes === wanted.minutes[step]);
  const isAsLong = from.days === wanted.days;
  if (isSame || (isAsLong && (from.kind === "undated" || wanted.kind === "undated"))) {
    return places.map((_, step) => Math.floor((step * wanted.stepMinutes) / from.stepMinutes));
  }
  if (from.kind === "undated") {
    if (from.days !== 1 && from.days !== 7) return places;
    const [length, start] = [from.days * DAY, from.days === 7 && wanted.kind !== "undated" ? FIRST_MONDAY : 0];
    return places.map((_, step) => Math.floor(((((wanted.minutes[step] - start) % length) + length) % length) / from.stepMinutes));
  }
  if (wanted.kind === "undated") return places;

  // Going backwards, the first of two steps with the same time stays.
  const [start, last] = [from.minutes[0], from.minutes[from.size - 1]];
  const stepOf = new Int32Array(Math.floor((last - start) / from.stepMinutes) + 1).fill(-1);
  for (let step = from.size - 1; step >= 0; step--) stepOf[Math.floor((from.minutes[step] - start) / from.stepMinutes)] = step;
  const find = (minutes: number): number =>
    minutes < start || minutes >= last + from.stepMinutes ? -1 : stepOf[Math.floor((minutes - start) / from.stepMinutes)];

  const years = [...new Set([start, last].map((minutes) => dateOf(minutes).getUTCFullYear()))];
  let [day, sameDays]: [number, number[]] = [NaN, []];
  for (let step = 0; step < wanted.size; step++) {
    const minutes = wanted.minutes[step];
    const place = from.kind === wanted.kind ? find(minutes) : -1;
    if (place >= 0) {
      places[step] = place;
      continue;
    }
    const today = Math.floor(minutes / DAY);
    if (today !== day) {
      day = today;
      const date = dateOf(minutes);
      // 29 February does not exist in most years.
      const [month, dayOfMonth] = [date.getUTCMonth() + 1, date.getUTCDate()];
      sameDays = years.map((year) => wallTime(year, month, dayOfMonth) ?? wallTime(year, month, dayOfMonth - 1)!);
    }
    for (const sameDay of sameDays) {
      places[step] = find(sameDay + minutes - today * DAY);
      if (places[step] >= 0) break;
    }
  }
  return places;
}
