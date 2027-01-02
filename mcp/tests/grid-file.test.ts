import { chmodSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { openGridFile } from "../src/grid-file.ts";
import { ToolError } from "../src/tool.ts";

const folder = mkdtempSync(join(tmpdir(), "grid-files-"));
afterAll(() => rmSync(folder, { recursive: true }));
const save = (name: string, content: unknown): string => {
  const path = join(folder, name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
};
const GRID = { buses: [{ name: "A", vnKv: 20 }], externalGrids: [{ bus: "A" }] };

function refusal(path: string): string {
  try {
    openGridFile(path);
  } catch (error) {
    if (error instanceof ToolError) return error.message;
    throw error;
  }
  throw new Error("should be refused");
}

describe("the path of a grid file", () => {
  test("can start with ~, have capitals and spaces, and be in quotation marks", () => {
    const path = save("My Grid.JSON", GRID);
    for (const given of [` ${path} `, `"${path}"`, `'${path}' `]) expect(openGridFile(given).grid).toEqual(GRID);
    vi.stubEnv("HOME", folder);
    vi.stubEnv("USERPROFILE", folder);
    expect(homedir()).toBe(folder);
    expect(openGridFile("~/My Grid.JSON").grid).toEqual(GRID);
    // This is the name of a file, not a folder.
    expect(refusal("~grid.json")).toMatch(/^There is no file .*[\\/]~grid\.json\./);
    vi.unstubAllEnvs();
  });

  test("cannot lead to another computer, a folder or another kind of file", () => {
    for (const path of ["\\\\server\\share\\grid.json", "//server/share/grid.json", " \\\\server\\grid.json", "\\/server/grid.m", '"//server/grid.m"', "' //server/grid.m'"]) {
      expect(refusal(path)).toBe("gridFile cannot be a network path. Copy the file to this computer first.");
    }
    const kinds = "gridFile must end with .json or .m. powerlib reads grids that pandapower saved with to_json, MATPOWER cases, and JSON in the form of grid.";
    for (const path of ["/etc/passwd", "~/.ssh/id_ed25519", "grid.json.txt", "json", "csv", "grid.csv.zip", ""]) expect(refusal(path)).toBe(kinds);
    // An AI model that wants to see what is in such a file tries it here first.
    for (const path of ["~/Documents/hall.csv", "year.TSV", "grid.xlsx", "old.xls"]) {
      expect(refusal(path)).toBe(`${kinds} Values over time belong in overTime.profiles, as the path of a CSV file, next to a grid.`);
    }
    mkdirSync(join(folder, "folder.json"));
    expect(refusal(join(folder, "folder.json"))).toBe(`${join(folder, "folder.json")} is not a file.`);
    expect(refusal(join(save("file.json", GRID), "grid.json"))).toMatch(/^There is no file /);
  });
});

describe("a grid file", () => {
  test("is described by what is in it", () => {
    const about = (grid: object): string => openGridFile(save("described.json", grid)).about.join("\n");
    const buses = (...levels: unknown[]) => levels.map((vnKv, i) => ({ name: String(i), vnKv }));
    expect(about(GRID)).toBe("From described.json: 1 bus (20 kV) and 1 external grid.");
    expect(about({ buses: buses(0.4, 20, 110, 20), threeWindingTransformers: [{}, {}], switches: [{}], shunts: [] })).toBe(
      "From described.json: 4 buses (110, 20 and 0.4 kV), 2 three-winding transformers and 1 switch.",
    );
    expect(about({ buses: buses(1, 2, 3, 4, 5, 6, 7) })).toBe("From described.json: 7 buses (7, 6, 5, 4, 3 kV and 2 lower).");
    // Mistakes come later, and only what powerlib knows gets counted.
    expect(about({ buses: [null, { vnKv: "secret" }], secrets: [1, 2] })).toBe("From described.json: 2 buses.");
    expect(about({ buses: [] })).toBe("From described.json: no equipment.");
  });

  test("is only opened if it is not too large and this app may read it", () => {
    const large = save("large.json", "");
    truncateSync(large, 100e6 + 1);
    expect(refusal(large)).toBe(`${large} is larger than 100 MB.`);
    const locked = save("locked.json", GRID);
    chmodSync(locked, 0);
    // An administrator can read everything.
    if (process.getuid?.() !== 0) expect(refusal(locked)).toMatch(/^This app is not allowed to open .*locked\.json\./);
  });

  test("shows nothing of what is in it if it is something else", () => {
    for (const content of ['{"token": "secret"}', '{"token": secret', "secret", ["secret"], { buses: "secret" }]) {
      const message = refusal(save("other.json", content));
      expect(message).toMatch(/^Nothing was calculated, because powerlib cannot use other\.json:\n- /);
      expect(message).not.toContain("secret");
    }
  });
});
