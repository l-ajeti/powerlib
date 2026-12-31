import type { GridChanges, GridInput, OutageKind, Profiles, Switchgear } from "powerlib";
import { openGridFile } from "./grid-file.ts";
import type { GridStore } from "./grid-store.ts";
import { withoutTables } from "./grid-tables.ts";
import { ToolError } from "./tool.ts";

export const OUTAGES: readonly OutageKind[] = ["lines", "transformers", "generators"];
/** A grid comes in one of these. */
const WAYS = ["grid", "gridTables", "gridFile", "gridId"] as const;

type Item = Record<string, unknown>;

interface Start {
  readonly start: GridInput;
  /** Values over time from the same file. */
  readonly profiles: readonly Profiles[];
  /** What is in the file. */
  readonly about: readonly string[];
}

/** The grid that everything starts from. */
export function readStart(store: GridStore, args: Item): Start {
  const given = WAYS.filter((way) => isGiven(args[way]) && args[way] !== "");
  if (given.length === 0) {
    throw new ToolError("Send a grid, the path of a grid file as gridFile, or the gridId of an earlier answer.");
  }
  if (given.length > 1) {
    throw new ToolError(`Send only one of ${given.join(" and ")}. To change the grid behind a gridId or in a file, use changes.`);
  }
  const [way] = given;
  const value = args[way];
  if (way === "grid" || way === "gridTables") {
    return { start: withDefaultNames(withPoints(withoutTables(readObject(value, way)))), profiles: [], about: [] };
  }
  if (typeof value !== "string") throw new ToolError(`${way} must be text.`);
  if (way === "gridId") {
    const { grid, profiles } = store.get(value);
    return { start: grid, profiles, about: [] };
  }
  const { grid, profiles, about } = openGridFile(value);
  return { start: withDefaultNames(grid), profiles, about };
}

export const readChanges = (value: unknown): GridChanges => (isGiven(value) ? withPoints(readObject(value, "changes")) : {});

/** What to add to the answer. External grids and generators share the table of sources. */
export const readShow = (value: unknown): string[] =>
  readNames(value, "show").map((name) => (name === "externalGrids" || name === "generators" ? "sources" : name));

export function readNames(value: unknown, field: string): string[] {
  const names = typeof value === "string" ? [value] : (value ?? []);
  if (Array.isArray(names) && names.every((name) => typeof name === "string")) return names;
  throw new ToolError(`${field} must be a list of names.`);
}

/** Models also send a single item without a list around it. */
function readItems<T extends object>(value: unknown, field: string, form?: string): T[] {
  const list = readJson(value ?? [], field);
  return (Array.isArray(list) ? list : [list]).map((item, i) => readObject<T>(item, `${field}[${i}]`, form));
}

export const readSwitchgear = (value: unknown): Switchgear[] =>
  readItems<Switchgear>(value, "switchgear", 'such as {"vnKv": 20, "ikKa": 16, "ipKa": 40}').map(withoutNulls);

/** Models send null for what they do not know. */
export const withoutNulls = <T extends object>(values: T): T =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null)) as T;

export function readVariants(value: unknown): GridChanges[] {
  return readItems<GridChanges & { changes?: GridChanges }>(value, "variants").map((variant) => {
    // Models like to put the changes one level deeper, next to a name.
    const { changes, ...others } = variant;
    return withPoints(changes === undefined ? variant : { ...others, ...changes });
  });
}

/** Some apps only know fields with a single type, so their models send the points of a curve as text. */
function withPoints<T extends object>(lists: T): T {
  const { staticGenerators: items } = lists as Item;
  if (!Array.isArray(items)) return lists;
  const read = (item: unknown): unknown => {
    const isText = isObject(item) && typeof item.qCurve === "string" && item.qCurve.trimStart().startsWith("[");
    return isText ? { ...item, qCurve: readJson(item.qCurve, "qCurve") } : item;
  };
  return { ...lists, staticGenerators: items.map(read) };
}

export function readOutages(value: unknown): OutageKind[] {
  return readNames(value, "outages").map((name) => {
    const kind = OUTAGES.find((known) => known === name);
    if (kind === undefined) throw new ToolError(`outages can be ${OUTAGES.join(", ")}, not "${name}".`);
    return kind;
  });
}

/** Models sometimes send JSON as text. */
export function readJson(value: unknown, name: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new ToolError(`${name} is not valid JSON: ${(error as Error).message}`);
  }
}

export function readObject<T extends object>(value: unknown, name: string, form = "with lists such as buses and lines"): T {
  const data = readJson(value, name);
  if (!isObject(data)) throw new ToolError(`${name} must be an object ${form}.`);
  return data as T;
}

export const isObject = (value: unknown): value is Item => typeof value === "object" && value !== null && !Array.isArray(value);

const isGiven = (value: unknown): boolean => value !== undefined && value !== null;

/** Names equipment after what it connects, in case the model left names out. */
function withDefaultNames(grid: object): GridInput {
  const named = (items: unknown): unknown => {
    if (!Array.isArray(items)) return items;
    const taken = new Set(items.map((item) => item?.name));
    return items.map((item: Item | null) => {
      if (typeof item !== "object" || item === null || isGiven(item.name)) return item;
      const others = item.toBus ?? item.lvBus ?? item.line ?? item.transformer ?? item.threeWindingTransformer;
      const ends = [item.fromBus ?? item.hvBus ?? item.bus, [item.mvBus, others].filter(isGiven).join(" and ")];
      const plain = ends.filter((end) => isGiven(end) && end !== "").join(" to ");
      let name = plain;
      for (let i = 2; taken.has(name); i++) name = `${plain} (${i})`;
      taken.add(name);
      return { ...item, name };
    });
  };
  return Object.fromEntries(
    Object.entries(grid).map(([field, value]) => [field, field === "buses" ? value : named(value)]),
  ) as unknown as GridInput;
}
