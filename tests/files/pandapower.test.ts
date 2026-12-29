import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readGridFile } from "../../src/index.ts";
import { compareCurrents, compareWithSaved } from "./saved-results.ts";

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

/**
 * Buses behind transformers with two tap changers, or with another impedance at each tap. The standard takes the
 * impedance at the middle position. pandapower does so for two tap changers. powerlib only knows it at the present one.
 */
const AT_OTHER_TAPS: Record<string, number[]> = { "tap_changers.json": [5, 6, 9, 10] };

describe("the short-circuit data in files gives the currents that pandapower has saved with them", () => {
  test.each(files.filter((file) => read(file).includes("res_bus_sc_")))("%s", (file) => {
    const text = read(file);
    const isOther = (bus: number): boolean => AT_OTHER_TAPS[file]?.includes(bus) ?? false;
    const differences = compareCurrents(file, readGridFile(text), text, (bus) => !isOther(bus));
    expect(differences.length).toBe(file === "faults_to_earth.json" ? 8 : 6);
    expect(differences.filter(({ relative }) => !(relative < 1e-9))).toEqual([]);
    if (file in AT_OTHER_TAPS) {
      for (const { relative } of compareCurrents(file, readGridFile(text), text, isOther)) expect(relative).toBeLessThan(0.03);
    }
  });
});
