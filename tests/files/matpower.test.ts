import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readGridFile } from "../../src/index.ts";
import { compareWithMatpower } from "./matpower-results.ts";

const FOLDER = new URL("./matpower/", import.meta.url);
const names = readdirSync(FOLDER).flatMap((file) => (file.endsWith(".m") ? [file.slice(0, -2)] : []));
const read = (file: string): string => readFileSync(new URL(file, FOLDER), "utf8");

describe("files of MATPOWER give the results of its equations", () => {
  test.each(names)("%s", (name) => {
    const worst = compareWithMatpower(name, readGridFile(read(`${name}.m`)), read(`${name}.json`));
    expect(worst.length).toBeGreaterThanOrEqual(6);
    expect(worst.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  });
});
