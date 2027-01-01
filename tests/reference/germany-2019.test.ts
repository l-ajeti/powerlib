import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { Network, runTimeSeries } from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";

/** What tools/reference/profiles.py says about the values before it packs them. */
interface Source {
  readonly mean: number;
  readonly highest: number;
  readonly highestAt: string;
  /** The mean of each month. */
  readonly months: number[];
  readonly values: Readonly<Record<string, number>>;
}
interface Cars {
  /** How the energy of all 200 cars spreads over the hours of a day, the days from Monday to Sunday, and the months. */
  readonly all: Readonly<Record<"byHour" | "byWeekday" | "byMonth", number[]>>;
  /** How many hours each of the single cars charges, if that is always with full power. */
  readonly hours: number[];
  /** How often some of them start to charge, and when they do so first. */
  readonly some: ReadonlyArray<{ car: number; times: number; starts: string[]; hoursByMonth: number[] }>;
}
const { "single car": cars, ...sources } = JSON.parse(
  readFileSync(new URL("./germany-2019.json", import.meta.url), "utf8"),
) as Record<string, Source> & { "single car": Cars };

/** Of the highest value. */
const ACCURACY = 0.006;
const DAY = 96;
const stepOf = (time: string): number => (Date.parse(`${time.replace(" ", "T")}Z`) - Date.UTC(2019, 0, 1)) / (15 * 60_000);
const mean = (values: Float64Array): number => values.reduce((sum, value) => sum + value, 0) / values.length;

test("has all values", () => {
  expect(Object.keys(germany2019.values)).toEqual(Object.keys(sources));
  expect(Object.keys(germany2019.single!)).toEqual(["single car"]);
  expect(Object.keys(germany2019.typical!).sort()).toEqual([...Object.keys(sources), "single car"].sort());
});

describe.each(Object.entries(sources))("%s", (name, source) => {
  const values = Float64Array.from(germany2019.values[name]);

  test("is the same as in its source", () => {
    expect(values.length).toBe(365 * DAY);
    const differences = Object.entries(source.values).map(([time, value]) => Math.abs(values[stepOf(time)] - value));
    expect(Math.max(...differences) / source.highest).toBeLessThan(ACCURACY);
    // The highest value is exact, except in the mean of three plants.
    const digits = name === "solar" ? 2 : 5;
    expect(values.reduce((highest, value) => Math.max(highest, value))).toBeCloseTo(source.highest, digits);
    expect(values[stepOf(source.highestAt)]).toBeCloseTo(source.highest, digits);
  });

  test("has the same energy, also by month", () => {
    expect(Math.abs(mean(values) / source.mean - 1)).toBeLessThan(0.0025);
    source.months.forEach((expected, month) => {
      const [first, end] = [month, month + 1].map((m) => stepOf(new Date(Date.UTC(2019, m, 1)).toISOString().slice(0, 16)));
      expect(Math.abs(mean(values.slice(first, end)) - expected) / source.highest).toBeLessThan(ACCURACY / 2);
    });
  });

  test("is in the credits", () => {
    expect(readFileSync(new URL("../../THIRD-PARTY-NOTICES", import.meta.url), "utf8")).toContain(`"${name}"`);
  });
});

describe("single cars", () => {
  const carOf = germany2019.single!["single car"];
  const sum = (values: ArrayLike<number>): number => Array.from(values).reduce((total, value) => total + value, 0);
  /** The steps at which something starts to draw power. */
  const startsOf = (values: ArrayLike<number>): number[] =>
    Array.from(values).flatMap((value, step) => (value > 0 && !(values[step - 1] > 0) ? [step] : []));
  /** As long as each of them charges in the source. */
  const all = cars.hours.map((hours, number) => Float64Array.from(carOf(number, hours)));

  test("charge when they do in their source", () => {
    expect(all).toHaveLength(50);
    expect(cars.some.length).toBe(5);
    for (const { car, times, starts, hoursByMonth } of cars.some) {
      expect(startsOf(all[car]).slice(0, 5)).toEqual(starts.map(stepOf));
      // Where the last quarter hour is rounded up, two times can become one.
      expect(Math.abs(startsOf(all[car]).length - times)).toBeLessThan(0.02 * times);
      hoursByMonth.forEach((expected, month) => {
        const [first, end] = [month, month + 1].map((m) => stepOf(new Date(Date.UTC(2019, m, 1)).toISOString().slice(0, 16)));
        expect(Math.abs(sum(all[car].slice(first, end)) / 4 - expected)).toBeLessThan(0.5);
      });
    }
  });

  test("together charge at about the same times as all cars", () => {
    const shares = (parts: number, partOf: (step: number) => number): number[] => {
      const found = Array.from({ length: parts }, () => 0);
      all.forEach((values, car) => values.forEach((value, step) => (found[partOf(step)] += value / 4 / cars.hours[car] / all.length)));
      return found;
    };
    const month = (step: number): number => new Date(Date.UTC(2019, 0, 1) + step * 15 * 60_000).getUTCMonth();
    const compared = {
      byHour: shares(24, (step) => Math.floor((step % DAY) / 4)),
      // The year starts on a Tuesday.
      byWeekday: shares(7, (step) => (Math.floor(step / DAY) + 1) % 7),
      byMonth: shares(12, month),
    };
    for (const [name, found] of Object.entries(compared)) {
      expect(sum(found)).toBeCloseTo(1, 6);
      found.forEach((share, i) => expect(Math.abs(share - cars.all[name as keyof typeof compared][i])).toBeLessThan(0.004));
    }
  });

  test.each([[2, 0.0037], [2, 0.011], [0.5, 0.0037], [12, 0.0037]])("take the time that %d MWh need with %d MW", (mwh, mw) => {
    for (const number of [0, 7, 49, 50, 1234]) {
      const values = Float64Array.from(carOf(number, mwh / mw));
      expect((sum(values) / 4) * mw).toBeCloseTo(mwh, 6);
      expect(Math.max(...values)).toBe(1);
      expect(Math.min(...values)).toBe(0);
    }
  });

  test("come again after the last one, a week later", () => {
    const WEEK = 7 * DAY;
    for (const weeks of [1, 2, 30]) {
      const [first, again] = [carOf(3, 540), carOf(3 + 50 * weeks, 540)].map((values) => Float64Array.from(values));
      // Both charge at the same times on the same weekdays. Around the turn of the year, other days come before.
      const [from, to] = [20 * DAY, 100 * DAY];
      const moved = (20 * DAY + weeks * WEEK) % (52 * WEEK);
      const one = first.slice(from, to);
      const other = Float64Array.from(one, (_, i) => again[(moved + i) % (52 * WEEK)]);
      expect(startsOf(other).slice(1)).toEqual(startsOf(one).slice(1));
      expect(again.slice(0, DAY)).not.toEqual(first.slice(0, DAY));
    }
  });

  test("go on in January with what is left on 31 December", () => {
    // With so much energy, a car charges nearly all the time.
    const values = carOf(0, 8700);
    expect([values[0], values[365 * DAY - 1]]).toEqual([1, 1]);
    expect(sum(values) / 4).toBeCloseTo(8700, 3);
    expect(sum(carOf(0, 8760))).toBeCloseTo(365 * DAY, 3);
  });

  test("are in the credits", () => {
    expect(readFileSync(new URL("../../THIRD-PARTY-NOTICES", import.meta.url), "utf8")).toContain('"single car"');
  });
});

test.each(["solar", "solar south", "solar east", "solar west"])("says how much energy %s stands for", (name) => {
  const [, said] = /about ([\d,]+) MWh per MW/.exec(germany2019.typical![name].about)!;
  const hours = mean(Float64Array.from(germany2019.values[name])) * 8760;
  expect(Number(said.replace(",", ""))).toBe(Math.round(hours / 10) * 10);
});

test("the sun is highest around noon, an hour later by the clock in summer", () => {
  /** The middle of a day's energy in hours. */
  const middle = (date: string): number => {
    const day = Float64Array.from(germany2019.values["solar south"]).slice(stepOf(`${date} 00:00`), stepOf(`${date} 00:00`) + DAY);
    return day.reduce((sum, value, step) => sum + value * (step + 0.5) * 0.25, 0) / day.reduce((sum, value) => sum + value, 0);
  };
  // Two clear days. At this place, the sun is at its highest at 12:32 on the first one and at 13:30 on the second.
  expect(middle("2019-02-27")).toBeCloseTo(12.5, 0);
  expect(middle("2019-04-19")).toBeCloseTo(13.4, 0);
});

test("says where the values come from, and warns about a home that needs far too much", () => {
  const grid = (home: object): Network => Network.fromJSON({
    buses: [{ name: "Station", vnKv: 0.4 }],
    externalGrids: [{ name: "Grid", bus: "Station" }],
    loads: [{ name: "Home 1", bus: "Station", profile: "home", ...home }],
  });
  const usual = runTimeSeries(grid({ mwhPerYear: 3.5 }), { profiles: germany2019 });
  expect(usual.energy.loadsMwh).toBeCloseTo(3.5, 9);
  expect(usual.warnings).toEqual([]);
  expect(usual.assumptions).toEqual([
    'The values of "home" are built in: the mean of 26 measured homes in Germany in 2019, with 3 MWh each. Single homes have higher peaks.',
  ]);
  const { warnings } = runTimeSeries(grid({ pMw: 0.006 }), { profiles: germany2019 });
  expect(warnings).toEqual([
    'Load "Home 1": with "home" and pMw 0.006, it uses 16.4 MWh a year. A usual one needs about 3. If it is a single one, give it mwhPerYear.',
  ]);
});
