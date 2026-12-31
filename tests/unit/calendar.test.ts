import { describe, expect, test } from "vitest";
import { Calendar, type ClockChange, placesIn, readTime, usesAnotherYear } from "../../src/profiles/calendar.ts";

const YEAR = Calendar.startingAt(undefined, 15, 365 * 96);
const DAY = Calendar.startingAt(undefined, 60, 24);
const WEEK = Calendar.startingAt(undefined, 60, 7 * 24);
const starting = (start: string, stepMinutes: number, size: number, clockChanges?: ClockChange[]): Calendar =>
  Calendar.startingAt(readTime(start), stepMinutes, size, clockChanges);

test("reads times as a clock on the wall shows them", () => {
  const noon = readTime("2025-07-09 12:00")!;
  for (const text of ["2025-07-09T12:00", "2025-07-09 12:00:00", "2025-07-09T12:00:00Z", "2025-07-09T12:00:00.000+02:00", " 2025-07-09 12:00 "]) {
    expect(readTime(text)).toBe(noon);
  }
  expect(readTime("2025-07-09")).toBe(noon - 12 * 60);
  expect(readTime("2025-07-08 24:00")).toBe(noon - 12 * 60);
  for (const text of ["2025-02-29", "2025-13-01", "2025-07-09 12:60", "2025-07-09 25:00", "9 July", "09.07.2025", "", "2025"]) {
    expect(readTime(text)).toBeUndefined();
  }
});

describe("names of times", () => {
  test.each([
    ["with dates", starting("2025-07-09 00:00", 15, 96), 49, "2025-07-09 12:15", "2025-07"],
    ["in a year without dates", YEAR, 189 * 96 + 49, "9 July 12:15", "July"],
    ["in a leap year without dates", Calendar.startingAt(undefined, 60, 366 * 24), 59 * 24, "29 February 00:00", "February"],
    ["in a day", DAY, 13, "13:00", undefined],
    ["in a week", WEEK, 6 * 24 + 5, "day 7 05:00", undefined],
  ])("%s", (_case, calendar, step, time, month) => {
    expect(calendar.timeAt(step)).toBe(time);
    expect(calendar.monthAt(step)).toBe(month);
    expect(calendar.stepAt(time)).toBe(step);
  });

  test("a time in the middle of a step belongs to it", () => {
    expect(DAY.stepAt("13:59")).toBe(13);
    expect(WEEK.stepAt("day 7")).toBe(6 * 24);
    expect(YEAR.stepAt("31 December 23:59")).toBe(35_039);
    for (const text of ["25:00", "day 2", "", "9 July 12:00", "noon"]) expect(DAY.stepAt(text)).toBe(-1);
    for (const text of ["9 Juli", "31 February", "12:00", "day 3", "2025-07-09"]) expect(YEAR.stepAt(text)).toBe(-1);
  });

  test("when the clock changes", () => {
    const spring = starting("2025-03-30 00:00", 60, 23, [{ step: 2, minutes: 60 }]);
    expect([0, 1, 2, 22].map((step) => spring.timeAt(step).slice(11))).toEqual(["00:00", "01:00", "03:00", "23:00"]);
    expect(spring.stepAt("2025-03-30 02:00")).toBe(-1);
    const autumn = starting("2025-10-26 00:00", 60, 25, [{ step: 3, minutes: -60 }]);
    expect([0, 2, 3, 4, 24].map((step) => autumn.timeAt(step).slice(11))).toEqual(["00:00", "02:00", "02:00", "03:00", "23:00"]);
    expect(autumn.stepAt("2025-10-26 02:00")).toBe(2);
  });
});

describe("parts of a calendar", () => {
  const year2025 = starting("2025-01-01 00:00", 15, 365 * 96);
  test.each([
    ["everything", year2025, undefined, undefined, 0, 35_040],
    ["whole days", year2025, "2025-01-02", "2025-01-03", 96, 3 * 96],
    ["up to a time, with the step that begins then", year2025, "2025-01-02 12:00", "2025-01-02 13:00", 144, 149],
    ["an open end", year2025, "2025-12-31", undefined, 364 * 96, 35_040],
    ["more than there is", year2025, "2024-01-01", "2025-01-01", 0, 96],
    ["days of a year without dates", YEAR, "1 February", "2 February", 31 * 96, 33 * 96],
    ["hours of a day", DAY, "18:00", "20:00", 18, 21],
    ["days of a week", WEEK, "day 6", "day 7", 5 * 24, 7 * 24],
  ])("%s", (_case, calendar, from, to, first, end) => {
    expect(calendar.between(from, to)).toEqual({ first, end });
  });

  test("the hour that comes twice in autumn is there twice", () => {
    const autumn = starting("2025-10-26 00:00", 60, 25, [{ step: 3, minutes: -60 }]);
    expect(autumn.between("2025-10-26 02:00", "2025-10-26 02:59")).toEqual({ first: 2, end: 4 });
  });

  test("errors say what a time looks like, and what there is", () => {
    expect(() => year2025.between("July", undefined)).toThrow('from must be a time such as "2025-01-01 00:00", got "July".');
    expect(() => YEAR.between(undefined, "2025-07-01")).toThrow('to must be a time such as "1 January 00:00", got "2025-07-01".');
    expect(() => year2025.between("2026-01-01", undefined)).toThrow(
      "There are no values from 2026-01-01 to the end. They go from 2025-01-01 00:00 to 2025-12-31 23:45.",
    );
    expect(() => year2025.between("2025-02-01", "2025-01-01")).toThrow("There are no values from 2025-02-01 to 2025-01-01.");
  });
});

describe("finding the values for each step of another calendar", () => {
  const places = (from: Calendar, wanted: Calendar, ...steps: number[]): number[] => {
    const found = placesIn(from, wanted);
    return steps.map((step) => found[step]);
  };
  const year2024 = starting("2024-01-01 00:00", 60, 366 * 24);
  const year2025 = starting("2025-01-01 00:00", 15, 365 * 96);

  test("the same calendar in shorter steps", () => {
    expect(places(starting("2025-01-01 00:00", 60, 48), starting("2025-01-01 00:00", 15, 192), 0, 3, 4, 191)).toEqual([0, 0, 1, 47]);
    expect(places(YEAR, year2025, 0, 35_039)).toEqual([0, 35_039]);
  });

  test("a single day repeats, also from the middle of a day", () => {
    expect(places(DAY, year2025, 0, 47, 48, 96, 100, 35_039)).toEqual([0, 11, 12, 0, 1, 23]);
    expect(places(DAY, starting("2025-01-01 18:00", 60, 12), 0, 5, 6)).toEqual([18, 23, 0]);
  });

  test("a week repeats, from Monday to Sunday if there are dates", () => {
    // 1 January 2025 was a Wednesday.
    expect(places(WEEK, year2025, 0, 47, 48, 4 * 96 + 95, 5 * 96, 12 * 96)).toEqual([48, 59, 60, 6 * 24 + 23, 0, 0]);
    expect(places(WEEK, starting("1969-12-29 00:00", 60, 24 * 8), 0, 24, 7 * 24)).toEqual([0, 24, 0]);
    const tenDays = Calendar.startingAt(undefined, 60, 10 * 24);
    expect(places(WEEK, tenDays, 0, 25, 7 * 24, 9 * 24 + 5)).toEqual([0, 25, 0, 2 * 24 + 5]);
    expect(placesIn(tenDays, year2025).every((place) => place === -1)).toBe(true);
  });

  test("another year has the same date and time, and 28 February in place of the 29th", () => {
    const from = starting("2023-01-01 00:00", 60, 365 * 24);
    const wanted = placesIn(from, year2024);
    for (const step of [0, 58 * 24 + 12, 366 * 24 - 1]) expect(from.timeAt(wanted[step]).slice(5)).toBe(year2024.timeAt(step).slice(5));
    expect(from.timeAt(wanted[59 * 24 + 12])).toBe("2023-02-28 12:00");
    expect(wanted.every((place) => place >= 0)).toBe(true);
  });

  test("without a match, there is none", () => {
    const july = starting("2025-07-01 00:00", 60, 31 * 24);
    expect(places(july, year2025, 0, 181 * 96 - 1, 181 * 96, 212 * 96 - 1, 212 * 96)).toEqual([-1, -1, 0, 743, -1]);
    expect(placesIn(year2025, DAY).every((place) => place === -1)).toBe(true);
    // The hour that the clock skips in spring has no values of its own.
    const spring = starting("2025-03-30 00:00", 60, 23, [{ step: 2, minutes: 60 }]);
    expect(places(spring, starting("2025-03-30 00:00", 60, 24), 1, 2, 3)).toEqual([1, -1, 2]);
  });

  test("says whether something comes from another year", () => {
    const uses = (from: Calendar, wanted: Calendar): boolean => usesAnotherYear(from, wanted, placesIn(from, wanted));
    const inHours = starting("2025-01-01 00:00", 60, 365 * 24);
    expect([uses(year2024, year2025), uses(inHours, starting("2024-07-01 00:00", 15, 366 * 96))]).toEqual([true, true]);
    expect([uses(inHours, year2025), uses(year2025, year2025), uses(YEAR, year2025), uses(DAY, year2025)]).toEqual([false, false, false, false]);
  });

  test("real dates come before the same day in another year", () => {
    const twoYears = starting("2024-01-01 00:00", 60, (366 + 365) * 24);
    expect(places(twoYears, year2025, 0, 35_039)).toEqual([366 * 24, (366 + 365) * 24 - 1]);
  });
});
