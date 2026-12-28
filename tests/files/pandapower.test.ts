import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readGridFile } from "../../src/index.ts";
import { compareWithSaved } from "./saved-results.ts";

const FOLDER = new URL("./pandapower/", import.meta.url);
const files = readdirSync(FOLDER).filter((file) => file.endsWith(".json"));
const read = (file: string): string => readFileSync(new URL(file, FOLDER), "utf8");

describe("files that pandapower has saved give the results that it has saved with them", () => {
  test.each(files)("%s", (file) => {
    const text = read(file);
    const { worst } = compareWithSaved(file, readGridFile(text), text);
    expect(worst.length).toBeGreaterThanOrEqual(6);
    expect(worst.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  });
});
