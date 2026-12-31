import { wallTime } from "../profiles/calendar.ts";

const DAY = 24 * 60;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Which number comes first in a date such as 3/4/2025. */
export type Order = "day" | "month";

type ReadDate = (parts: string[], order: Order) => [year: string, month: string | number, day: string];

/** The ways to write a date, at the start of a text. */
const DATES: ReadonlyArray<{ readonly form: RegExp; readonly read: ReadDate }> = [
  // 2025-01-31 or 2025/01/31
  { form: /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/, read: ([year, month, day]) => [year, month, day] },
  // 31.01.2025 or 31.1.25
  { form: /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d\d)(?!\d)/, read: ([day, month, year]) => [year, month, day] },
  // 31/01/2025 or 1/31/2025
  {
    form: /^(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d\d)(?!\d)/,
    read: ([first, second, year], order) => (order === "day" ? [year, second, first] : [year, first, second]),
  },
  // 20250131:0015, as PVGIS writes it
  { form: /^(\d{4})(\d\d)(\d\d)(?=[:T ]\d)/, read: ([year, month, day]) => [year, month, day] },
  // Jan 31, 2025
  { form: /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/i, read: ([month, day, year]) => [year, monthOf(month), day] },
  // 31 Jan 2025 or 31-Jan-2025
  { form: /^(\d{1,2})[ -]([a-z]{3})[a-z]*\.?[ -](\d{4})/i, read: ([day, month, year]) => [year, monthOf(month), day] },
];
const monthOf = (name: string): number => MONTHS.indexOf(name.toLowerCase()) + 1;

const TIME_OF_DAY = /^(\d{1,2}):(\d\d)(?::\d\d(?:[.,]\d+)?)?\s*(?:([ap])\.?m\.?|Uhr)?$/i;
/** After a date. It can end with the difference from UTC. */
const TIME_AFTER_DATE = /^[\sT,:]*(\d{1,2}):?(\d\d)(?::\d\d(?:[.,]\d+)?)?\s*(?:([ap])\.?m\.?|Uhr)?\s*(?:Z|UTC|[+-]\d\d(?::?\d\d)?)?$/i;

const END_OF_STEP = /\s(?:-|–|bis|to)\s.*$|(?<=:\d\d)[-–]\d{1,2}:\d\d(?::\d\d)?$/;
const DAY_OF_WEEK = /^(?:mo|di|mi|do|fr|sa|so|tu|we|th|su)[a-z]*[.,]*\s*(?=\d)/i;
/** The first time in "Mi, 01.01.2025 00:00 - 01.01.2025 00:15". */
const simplify = (text: string): string => text.replace(END_OF_STEP, "").replace(DAY_OF_WEEK, "").trim();

/** Longer text is something else. */
const LONGEST = 60;

/** Whether a text is a date, maybe with a time. Eight digits are only one if a time of day follows. */
export function isDate(text: string, next = ""): boolean {
  if (text.length > LONGEST || !/\d/.test(text)) return false;
  if (/^\d{8}$/.test(text)) return isTimeOfDay(next);
  return readTime(text, "day") !== undefined || readTime(text, "month") !== undefined;
}
export const isTimeOfDay = (text: string): boolean => text.length <= LONGEST && TIME_OF_DAY.test(simplify(text));

/** A date with its time in minutes since the start of 1970, as a clock on the wall shows it. Without a time, its midnight. */
export function readTime(text: string, order: Order): number | undefined {
  if (text.length > LONGEST) return undefined;
  const simple = simplify(text);
  for (const { form, read } of DATES) {
    const found = form.exec(simple);
    if (found === null) continue;
    const [year, month, day] = read(found.slice(1), order).map(Number);
    const rest = simple.slice(found[0].length).trim();
    const clock = rest === "" ? 0 : minutesOf(TIME_AFTER_DATE.exec(rest));
    if (clock === undefined) return undefined;
    const midnight = wallTime(year < 100 ? 2000 + year : year, month, day);
    return midnight === undefined ? undefined : midnight + clock;
  }
  return undefined;
}

/** "00:15" in minutes. */
export const readTimeOfDay = (text: string): number | undefined =>
  text.length > LONGEST ? undefined : minutesOf(TIME_OF_DAY.exec(simplify(text)));

function minutesOf(found: RegExpExecArray | null): number | undefined {
  if (found === null) return undefined;
  const [hour, minute] = [Number(found[1]), Number(found[2])];
  const half = found[3]?.toLowerCase();
  if (hour > (half ? 12 : 24) || minute > 59 || hour * 60 + minute > DAY) return undefined;
  return (half ? (hour % 12) + (half === "p" ? 12 : 0) : hour) * 60 + minute;
}
