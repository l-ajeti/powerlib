import { NetworkError } from "../network/errors.ts";
import type { ClockChange } from "../profiles/calendar.ts";
import type { Profiles } from "../profiles/profiles.ts";
import { type Order, readTime, readTimeOfDay } from "./times.ts";

const HOUR = 60;
const DAY = 24 * HOUR;

/** The steps that the lines of a file are for. */
export class Steps {
  /** Start of the first one in minutes since the start of 1970, or undefined if the file has no dates. */
  readonly start: number | undefined;
  readonly stepMinutes: number;
  /** The line for each step, or -1 where one is missing. */
  readonly lineOf: Int32Array;
  readonly clockChanges: readonly ClockChange[];
  readonly notes: readonly string[];

  constructor(
    start: number | undefined, stepMinutes: number, lineOf: Int32Array, clockChanges: readonly ClockChange[], notes: readonly string[],
  ) {
    this.start = start;
    this.stepMinutes = stepMinutes;
    this.lineOf = lineOf;
    this.clockChanges = clockChanges;
    this.notes = notes;
  }

  /** The value at each step. NaN where the line is missing. */
  valuesFrom(read: (line: number) => number): Float64Array {
    return Float64Array.from(this.lineOf, (line) => (line < 0 ? NaN : read(line)));
  }

  /** The same in the fields of Profiles. */
  get calendar(): Pick<Profiles, "stepMinutes" | "start" | "clockChanges"> {
    const { start, stepMinutes, clockChanges } = this;
    const text = start === undefined ? undefined : new Date(start * 60_000).toISOString().slice(0, 16).replace("T", " ");
    return { stepMinutes, start: text, clockChanges };
  }
}

const ONE_LINE =
  "powerlib needs one line for each step, such as every 15 minutes. If there are several meters, each one needs a column of " +
  "its own.";
const NOT_EVEN = `The times in the file are not evenly spaced. ${ONE_LINE}`;
const SAME_TIME =
  `Most lines in the file have the same time as the one before. ${ONE_LINE} If the lines are seconds apart, average them first.`;
const NO_TIMES =
  "The file has no times, and its number of lines does not fit a day or a year. Each line needs a time in front.";
const IN_UTC = "The times are in UTC, as in the file, not in local time.";

/** Works out the steps from the time in each line, with or without a date. */
export function stepsFromText(texts: readonly string[], isInUtc = false): Steps {
  const { minutes, isAmbiguous } = readTimes(texts);
  const notes = isAmbiguous ? ["Dates such as 3/4/2025 count as 4 March here, not as 3 April."] : [];
  if (isInUtc || texts.every((text) => /(?:Z|UTC|\+00:?00)$/i.test(text))) notes.push(IN_UTC);
  return minutes === undefined
    ? withoutDates(stepsFromTimes(unroll(texts.map((text) => readTimeOfDay(text) ?? NaN)), notes))
    : stepsFromTimes(minutes, notes);
}

/** Works out the steps from the time in each line, in minutes since the start of 1970. NaN if a line has none. */
export function stepsFromTimes(times: readonly number[], before: readonly string[] = []): Steps {
  const notes = [...before];
  const lines = [...times.keys()].filter((line) => !Number.isNaN(times[line]));
  const missing = times.length - lines.length;
  if (missing > 0) notes.push(`${countOf(missing, "line")} without a time ${missing === 1 ? "is" : "are"} left out.`);
  const rising = lines.filter((line, i) => i > 0 && times[line] > times[lines[i - 1]]).length;
  if (rising < lines.length / 2) lines.reverse();
  const stepMinutes = usualStep(lines.map((line) => times[line]));
  const { lineOf, clockChanges, leftOut } = placeLines(lines, times, stepMinutes);
  if (leftOut > lines.length / 10) throw new NetworkError(NOT_EVEN);
  if (leftOut > 0) {
    notes.push(`${countOf(leftOut, "line")} with a time that does not fit in ${leftOut === 1 ? "is" : "are"} left out.`);
  }

  let start = times[lines[0]];
  // Many meters write down when each step ends.
  if (stepMinutes < DAY && start % DAY === stepMinutes && times[lines.at(-1)!] % DAY === 0 && lineOf.length > 1) {
    notes.push(`The times in the file are the ends of the steps, because the first one is ${clock(start)}.`);
    start -= stepMinutes;
  }
  return new Steps(start, stepMinutes, lineOf, clockChanges, notes);
}

/** Without dates, the first step starts at midnight. A single day can also start at another time. */
function withoutDates({ start, stepMinutes, lineOf, clockChanges, notes }: Steps): Steps {
  const shift = (start! % DAY) / stepMinutes;
  if (shift !== 0 && lineOf.length * stepMinutes !== DAY) {
    throw new NetworkError("Without dates, the times in the file have to start at 00:00.");
  }
  return new Steps(undefined, stepMinutes, lineOf.map((_, i) => lineOf.at(i - shift)!), clockChanges, notes);
}

/** Without any times, only a day or a year can be told from the number of steps. */
export function stepsFromCount(count: number, otherwise?: number): Steps {
  const fits = [60, 30, 15, 10, 5, 1].find((minutes) => [1, 365, 366].includes((count * minutes) / DAY));
  const stepMinutes = fits ?? otherwise;
  if (stepMinutes === undefined) throw new NetworkError(NO_TIMES);
  const period = fits === undefined ? "" : count * fits === DAY ? "a day in " : "a year from 1 January in ";
  const what = `Its ${count.toLocaleString("en")} values in a row count as ${period}steps of ${stepMinutes} minutes.`;
  return new Steps(undefined, stepMinutes, Int32Array.from({ length: count }, (_, i) => i), [], [`The file has no times. ${what}`]);
}

const clock = (minutes: number): string => new Date(minutes * 60_000).toISOString().slice(11, 16);
const countOf = (count: number, what: string): string => `${count.toLocaleString("en")} ${what}${count === 1 ? "" : "s"}`;

/** The times of all lines, or undefined without dates. */
function readTimes(texts: readonly string[]): { minutes?: number[]; isAmbiguous: boolean } {
  const read = (order: Order): number[] => texts.map((text) => readTime(text, order) ?? NaN);
  const countOfTimes = (times: readonly number[]): number => times.filter(Number.isFinite).length;
  const byDay = read("day");
  // In all other dates, the month has a place of its own.
  const canBeBoth = texts.some((text) => /^\d{1,2}[-/]\d{1,2}[-/]\d/.test(text));
  const byMonth = canBeBoth ? read("month") : byDay;
  const [days, months] = [countOfTimes(byDay), countOfTimes(byMonth)];
  if (Math.max(days, months) < texts.length / 2) return { isAmbiguous: false };
  if (!canBeBoth || days !== months) return { minutes: days >= months ? byDay : byMonth, isAmbiguous: false };
  // The right one has the same step all the time.
  const [evenDays, evenMonths] = [byDay, byMonth].map((times) => {
    return times.filter((time, i) => i > 0 && time - times[i - 1] === times[1] - times[0]).length;
  });
  return { minutes: evenDays > evenMonths ? byDay : byMonth, isAmbiguous: evenDays === evenMonths };
}

/** Times of day without a date go on after midnight. */
function unroll(times: number[]): number[] {
  let [days, before] = [0, -Infinity];
  return times.map((time) => {
    if (Number.isNaN(time)) return time;
    if (time < before) days++;
    before = time;
    return days * DAY + time;
  });
}

/** The most frequent difference between two lines. */
function usualStep(times: readonly number[]): number {
  const howMany = new Map<number, number>();
  for (let i = 1; i < times.length; i++) howMany.set(times[i] - times[i - 1], (howMany.get(times[i] - times[i - 1]) ?? 0) + 1);
  const [step] = [...howMany].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [NaN, 0]);
  if (step === 0) throw new NetworkError(SAME_TIME);
  if (!(step > 0)) throw new NetworkError(NOT_EVEN);
  return step;
}

/** With more missing lines than this for each one that is there, the time is probably wrong. */
const MOST_MISSING = 10;

/** Puts the lines in a row of even steps. The clock can jump by an hour, and lines can be missing or come twice. */
function placeLines(
  lines: readonly number[], times: readonly number[], step: number,
): { lineOf: Int32Array; clockChanges: ClockChange[]; leftOut: number } {
  const [lineOf, clockChanges]: [number[], ClockChange[]] = [[lines[0]], []];
  let [now, leftOut] = [times[lines[0]], 0];
  for (const line of lines.slice(1)) {
    const [time, passed] = [times[line], times[line] - now];
    // Values may also be missing for an hour, or come twice. The clock only changes in the night to Sunday.
    const isNight = new Date(time * 60_000).getUTCDay() === 0 && time % DAY < 5 * HOUR;
    if (step <= HOUR && isNight && Math.abs(passed - step) === HOUR) {
      clockChanges.push({ step: lineOf.length, minutes: passed - step });
    } else if (passed <= 0 || passed % step !== 0 || passed / step > MOST_MISSING * lines.length) {
      leftOut++;
      continue;
    } else {
      for (let missing = passed / step - 1; missing > 0; missing--) lineOf.push(-1);
    }
    lineOf.push(line);
    now = time;
  }
  return { lineOf: Int32Array.from(lineOf), clockChanges, leftOut };
}
