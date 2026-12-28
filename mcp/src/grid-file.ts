import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { type GridInput, gridSchema, readGridFile } from "powerlib";
import { withoutTables } from "./grid-tables.ts";
import { correctable, ToolError } from "./tool.ts";

const LARGEST_MB = 100;
const MOST_LEVELS = 5;

/**
 * Reads the one file that a model asks for, and says what is in it. A web page could trick the model into asking for a
 * file that is private. So this only opens grid files, and if something else is in there, the answer never repeats it.
 */
export function openGridFile(given: string): { grid: GridInput; about: string[] } {
  // Windows puts quotation marks around a path that somebody copies.
  const wanted = given.trim().replace(/^(["'])(.*)\1$/, "$2");
  // Opening a network path on Windows would sign in to that computer.
  if (/^\s*[\\/]{2}/.test(wanted)) throw new ToolError("gridFile cannot be a network path. Copy the file to this computer first.");
  const path = resolve(wanted.replace(/^~(?=[\\/])/, () => homedir()));
  if (!/\.(json|m)$/i.test(path)) {
    throw new ToolError(
      "gridFile must end with .json or .m. powerlib reads grids that pandapower saved with to_json, MATPOWER cases, and " +
        "JSON in the form of grid.",
    );
  }
  const found = attempt(path, () => statSync(path));
  if (!found.isFile()) throw new ToolError(`${path} is not a file.`);
  if (found.size > LARGEST_MB * 1e6) throw new ToolError(`${path} is larger than ${LARGEST_MB} MB.`);
  const text = attempt(path, () => readFileSync(path, "utf8"));
  const name = basename(path);
  const { grid, notes } = correctable(
    () => readGridFile(withLists(text)),
    (reasons) => `Nothing was calculated, because powerlib cannot use ${name}:\n${reasons}`,
  );
  return { grid, about: [`From ${name}: ${contentsOf(grid)}.`, ...notes.map((note) => `- ${note}`)] };
}

/** An app may have saved the grid in the form of gridTables. All other text stays as it is. */
function withLists(text: string): string {
  if (!/"buses"\s*:\s*\{/.test(text)) return text;
  let grid: Record<string, unknown> & { buses?: { columns?: unknown; rows?: unknown } };
  try {
    grid = JSON.parse(text);
  } catch {
    return text;
  }
  const isGrid = Array.isArray(grid.buses?.columns) && Array.isArray(grid.buses.rows);
  return isGrid ? JSON.stringify(withoutTables(grid)) : text;
}

function attempt<T>(path: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new ToolError(`There is no file ${path}. Use the path as the user gave it, such as ~/Documents/grid.json.`);
    }
    if (code === "EACCES" || code === "EPERM") {
      const where = "System Settings, Privacy & Security, Files and Folders";
      const hint = process.platform === "darwin" ? ` On a Mac, the user can allow this app to use the folder in ${where}.` : "";
      throw new ToolError(`This app is not allowed to open ${path}.${hint}`);
    }
    throw new ToolError(`${path} cannot be opened (${code}).`);
  }
}

/** Such as "179 buses (110 and 20 kV), 2 external grids, 181 lines and 147 loads". The grid is not checked yet. */
function contentsOf(grid: GridInput): string {
  const counts = Object.keys(gridSchema.properties).flatMap((list) => {
    const items = grid[list as keyof GridInput] as unknown;
    if (!Array.isArray(items) || items.length === 0) return [];
    const words = list.replace("threeW", "three-w").replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
    const kind = items.length === 1 ? words.replace(/(?<=us|ch)es$|s$/, "") : words;
    return `${items.length} ${kind}${list === "buses" ? levelsOf(grid) : ""}`;
  });
  return counts.length === 0 ? "no equipment" : listed(counts);
}

function levelsOf({ buses }: GridInput): string {
  const levels = [...new Set(buses.map((bus) => bus?.vnKv).filter(Number.isFinite))].sort((a, b) => b - a);
  if (levels.length === 0) return "";
  const more = levels.length - MOST_LEVELS;
  return more > 0 ? ` (${levels.slice(0, MOST_LEVELS).join(", ")} kV and ${more} lower)` : ` (${listed(levels.map(String))} kV)`;
}

const listed = (words: readonly string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
