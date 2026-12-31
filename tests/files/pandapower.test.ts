import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readGridFile } from "../../src/index.ts";
import { compareCurrents, compareOverTime, compareWithSaved } from "./saved-results.ts";

const FOLDER = new URL("./pandapower/", import.meta.url);
const files = readdirSync(FOLDER).filter((file) => file.endsWith(".json"));
const read = (file: string): string => readFileSync(new URL(file, FOLDER), "utf8");

describe("files that pandapower has saved give the results that it has saved with them", () => {
  test.each(files)("%s", (file) => {
    const text = read(file);
    const { worst } = compareWithSaved(file, readGridFile(text), text, { moveTaps: file === "tap_controllers.json" });
    expect(worst.length).toBeGreaterThanOrEqual(6);
    expect(worst.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  });
});

describe("values over time in files give what pandapower has calculated with them, at each step", () => {
  test.each(files.filter((file) => read(file).includes("res_over_time_")))("%s", (file) => {
    const { result, steps, worst } = compareOverTime(readGridFile(read(file)), read(file));
    expect([result.calculated, result.hoursWithoutValues, result.hoursWithoutSolution]).toEqual([steps, 0, 0]);
    expect(worst.bus).toBeLessThan(1e-9);
    expect(worst.line).toBeLessThan(1e-6);
  });
});

/** Where powerlib calculates a current in another way than pandapower on purpose, and how far they are apart at most. */
const DIFFERENT: Record<string, { buses: number[]; columns: string[]; atMost: number }> = {
  // Buses behind transformers with two tap changers, or with another impedance at each tap. The standard takes the
  // impedance at the middle position. pandapower does so for two tap changers. powerlib only knows it at the present one.
  "tap_changers.json": { buses: [5, 6, 9, 10], columns: ["ikss_ka", "ip_ka", "ith_ka"], atMost: 0.03 },
  // The bus of a doubly fed generator. pandapower takes the factor of that generator for the peak of the whole current.
  "short_circuits.json": { buses: [11], columns: ["ip_ka", "ith_ka"], atMost: 0.32 },
};

describe("the short-circuit data in files gives the currents that pandapower has saved with them", () => {
  test.each(files.filter((file) => read(file).includes("res_bus_sc_")))("%s", (file) => {
    const text = read(file);
    const { buses = [], columns = [], atMost = 0 } = DIFFERENT[file] ?? {};
    const isOther = (bus: number, column: string): boolean => buses.includes(bus) && columns.includes(column);
    const differences = compareCurrents(file, readGridFile(text), text, (...at) => !isOther(...at));
    expect(differences.length).toBe(file === "faults_to_earth.json" ? 8 : 6);
    expect(differences.filter(({ relative }) => !(relative < 1e-9))).toEqual([]);
    for (const { relative } of compareCurrents(file, readGridFile(text), text, isOther)) expect(relative).toBeLessThan(atMost);
  });
});
