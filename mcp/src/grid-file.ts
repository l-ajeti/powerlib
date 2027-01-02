import { type GridInput, gridSchema, type Profiles, readGridFile } from "powerlib";
import { withoutTables } from "./grid-tables.ts";
import { openFile } from "./open-file.ts";
import { correctable } from "./tool.ts";

const GRID_FILE = {
  field: "gridFile",
  ending: /\.(json|m)$/i,
  explained:
    "must end with .json or .m. powerlib reads grids that pandapower saved with to_json, MATPOWER cases, and JSON in the " +
    "form of grid.",
  elsewhere: { ending: /\.(csv|tsv|xlsx?)$/i, explained: "Values over time belong in overTime.profiles, as the path of a CSV file, next to a grid." },
  example: "~/Documents/grid.json",
};
const MOST_LEVELS = 5;

/** Reads the grid in a file and the values over time next to it, and says what is in there. */
export function openGridFile(given: string): { grid: GridInput; profiles: readonly Profiles[]; about: string[] } {
  const { text, name } = openFile(given, GRID_FILE);
  const { grid, notes, profiles } = correctable(
    () => readGridFile(withLists(text)),
    (reasons) => `Nothing was calculated, because powerlib cannot use ${name}:\n${reasons}`,
  );
  return { grid, profiles, about: [`From ${name}: ${contentsOf(grid)}.`, ...notes.map((note) => `- ${note}`)] };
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
