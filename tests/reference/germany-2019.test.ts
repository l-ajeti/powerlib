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
const sources = JSON.parse(readFileSync(new URL("./germany-2019.json", import.meta.url), "utf8")) as Record<string, Source>;

/** Of the highest value. */
const ACCURACY = 0.006;
const DAY = 96;
const stepOf = (time: string): number => (Date.parse(`${time.replace(" ", "T")}Z`) - Date.UTC(2019, 0, 1)) / (15 * 60_000);
const mean = (values: Float64Array): number => values.reduce((sum, value) => sum + value, 0) / values.length;

test("has all values", () => {
  expect(Object.keys(germany2019.values)).toEqual(Object.keys(sources));
  expect(Object.keys(germany2019.typical!)).toEqual(Object.keys(sources));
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
