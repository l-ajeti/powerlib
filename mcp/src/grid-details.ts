import { type GridInput, Network, type PowerFlowResult, summarize, summarizeUnknownPhases } from "powerlib";
import { shorter, tableOf, toTables } from "./grid-tables.ts";
import type { GridWithPhases } from "./unknown-phases.ts";

type Item = Record<string, unknown>;

const power = ({ pMw = 0, qMvar = 0, scaling = 1 }: Item): number => Math.hypot(Number(pMw), Number(qMvar)) * Number(scaling);
const isOpen = ({ closed }: Item): boolean => closed === false;
const followsCurve = ({ qCurve, inService }: Item): boolean => qCurve !== undefined && inService !== false;

interface Order {
  readonly order: string;
  readonly weight: (item: Item) => number;
}

/** These have no results of their own, only data, apart from inverters that follow a curve. What matters most comes first. */
const WITHOUT_RESULTS: Readonly<Record<string, Order>> = {
  loads: { order: "largest first", weight: power },
  motors: { order: "largest first", weight: ({ pnMechMw }) => Number(pnMechMw) },
  staticGenerators: { order: "largest first", weight: power },
  batteries: { order: "largest first", weight: ({ capacityMwh }) => Number(capacityMwh) },
  shunts: { order: "largest first", weight: power },
  switches: { order: "open ones first", weight: (item) => Number(isOpen(item)) },
  earthingTransformers: { order: "in the given order", weight: () => 0 },
};
/** Without a solution, nothing has results. Then the data can show why, such as a length in metres at the top. */
const WITHOUT_SOLUTION: Readonly<Record<string, Order>> = {
  ...WITHOUT_RESULTS,
  buses: { order: "highest voltage first", weight: ({ vnKv }) => Number(vnKv) },
  lines: { order: "longest first", weight: ({ lengthKm }) => Number(lengthKm) },
  transformers: { order: "largest first", weight: ({ snMva = 0 }) => Number(snMva) },
  threeWindingTransformers: { order: "largest first", weight: ({ snHvMva = 0 }) => Number(snHvMva) },
  externalGrids: { order: "in the given order", weight: () => 0 },
  generators: { order: "largest first", weight: power },
};
const { buses: _buses, ...WITHOUT_CURRENTS } = WITHOUT_SOLUTION;
const { externalGrids, generators } = WITHOUT_SOLUTION;
const { batteries: _batteries, ...WITHOUT_ENERGY } = WITHOUT_RESULTS;
const { staticGenerators: _staticGenerators, ...WITHOUT_LOSSES } = WITHOUT_ENERGY;
const ORDERS = {
  most: WITHOUT_RESULTS, "over time": { ...WITHOUT_ENERGY, externalGrids, generators },
  "over time, with limits": { ...WITHOUT_LOSSES, externalGrids, generators }, buses: WITHOUT_CURRENTS, none: WITHOUT_SOLUTION,
};
const LONGEST_TABLE = 100;
/** With more switches than this, only the open ones get a row. */
const MOST_SWITCHES = 20;
const MOST_ITEMS = 50;
/** More items than this in one list are shorter as a table. */
const MOST_OBJECTS = 3;
/** Longer than this, a grid would fill up the chat. */
const MOST_CHARACTERS = 20_000;

export interface Details {
  /** What the grid itself says, as parts of the answer. */
  readonly data: readonly string[];
  /** The names in show that are left to look up in the results. */
  readonly others: string[];
}

export interface DetailOptions {
  /**
   * What has results that say more than the data: most lists in a power flow, but only buses in a short circuit. Over time,
   * there are none for single external grids and generators, but for batteries, and for static generators with a limit.
   */
  readonly results: keyof typeof ORDERS;
  /** Which grid it is, if there are several. */
  readonly where?: string | undefined;
  /** Leaves out what is connected to the names. Comparisons are long enough. */
  readonly isBrief?: boolean;
}

/**
 * What the grid itself says about the names in show. Without that, a model could not find out which cable a line in a
 * file is, which loads there are at a bus, or which switches are open.
 */
export function detailsOf(
  network: Network, show: readonly string[], { results, where = "in the grid", isBrief = false }: DetailOptions,
): Details {
  if (show.length === 0) return { data: [], others: [] };
  const lists = Object.entries(network.toJSON()).filter((entry): entry is [string, Item[]] => Array.isArray(entry[1]));
  const listsIn = (table: string): string[] => {
    if (table === "sources") return ["externalGrids", "generators"];
    if (table !== "transformers" && table !== "tapChangers") return [table];
    return ["transformers", ...(network.threeWindingTransformers.size > 0 ? ["threeWindingTransformers"] : [])];
  };
  const wanted = results === "most" ? show : show.flatMap(listsIn);
  const orders: Readonly<Record<string, Order>> = ORDERS[results];
  const tables = wanted.filter((name) => Object.hasOwn(orders, name));
  const names = wanted.filter((name) => !tables.includes(name));

  // Everything that has one of these names, or refers to it.
  const found = lists.flatMap(([list, items]) => {
    const about = items.filter((item) => names.some((name) => Object.values(item).includes(name)));
    return about.map((item) => ({ list, item }));
  });
  const hasResult = ({ list, item }: { list: string; item: Item }): boolean =>
    !Object.hasOwn(orders, list) || (results === "most" && followsCurve(item));
  const hasOnlyData = (name: string): boolean => {
    const itsItems = found.filter(({ item }) => item.name === name);
    return itsItems.length > 0 && !itsItems.some(hasResult);
  };
  const others = names.filter((name) => !hasOnlyData(name));
  // The table of sources also has what inverters feed in that follow a curve.
  const asked = tables.includes("staticGenerators") ? (new Map(lists).get("staticGenerators") ?? []) : [];
  if (results === "most" && asked.some(followsCurve) && !others.includes("sources")) others.push("sources");
  const data = tables.map((list) => write(list, new Map(lists).get(list) ?? [], orders[list], where));
  if (results === "none" && others.length > 0) data.push(others.map((name) => `The grid has nothing named "${name}".`).join("\n"));

  const shown = isBrief ? found.filter(({ list, item }) => Object.hasOwn(orders, list) && names.includes(String(item.name))) : found;
  if (shown.length > 0) {
    const byList: Record<string, Item[]> = {};
    for (const { list, item } of shown.slice(0, MOST_ITEMS)) (byList[list] ??= []).push(item);
    const which = shown.length > MOST_ITEMS ? `, the first ${MOST_ITEMS} of ${shown.length} items` : "";
    const short = Object.entries(byList).map(([list, items]) => [list, items.length > MOST_OBJECTS ? tableOf(items) : items]);
    data.push(`${where[0].toUpperCase()}${where.slice(1)}${which}:\n${JSON.stringify(Object.fromEntries(short), withoutRest)}`);
  }
  return { data, others };
}

/** Nobody types more than ten digits. Values over time that multiply a power have up to 17. */
const withoutRest = (_field: string, value: unknown): unknown =>
  typeof value === "number" ? Number(value.toPrecision(10)) : value;

export const IN_TYPICAL_DRAW = "in the typical draw";

/** The results, and what the grid itself says about the names in show, with everything that is connected to them. */
export function summarizeWithData({ network, drawn }: GridWithPhases, result: PowerFlowResult, show: readonly string[]): string {
  const where = drawn?.evenly.converged ? IN_TYPICAL_DRAW : undefined;
  const { data, others } = detailsOf(network, show, { results: result.converged ? "most" : "none", where });
  const text = drawn === undefined
    ? summarize(network, result, { show: others })
    : summarizeUnknownPhases(drawn, { show: others, inFull: result });
  return [text, ...data].join("\n\n");
}

function write(list: string, items: readonly Item[], { order, weight }: Order, where: string): string {
  if (items.length === 0) return `The grid has no ${list}.`;
  const onlyOpen = list === "switches" && items.length > MOST_SWITCHES;
  const worth = onlyOpen ? items.filter(isOpen) : items;
  if (worth.length === 0) return `All ${items.length} switches ${where} are closed. Ask for single ones by name.`;
  const rows = [...worth].sort((a, b) => weight(b) - weight(a)).slice(0, LONGEST_TABLE);
  const fields = [...new Set(worth.flatMap((item) => Object.keys(item)))];
  const count = rows.length < items.length ? `, ${rows.length} of ${items.length}` : "";
  return [
    `${list} ${where}, ${onlyOpen ? "only the open ones" : order}${count}:`,
    fields.join(", "),
    ...rows.map((item) => fields.map((field) => inTable(item[field])).join(", ")),
  ].join("\n");
}

const inTable = (value: unknown): unknown => (Array.isArray(value) ? JSON.stringify(value) : (shorter(value) ?? "default"));

/** The whole grid in the form of gridTables, so that a model can use it again. */
export function gridAsTables(grid: GridInput): string {
  const json = JSON.stringify(toTables(Network.fromJSON(grid).toJSON()));
  if (json.length <= MOST_CHARACTERS) return `\nThe grid in the form of gridTables:\n${json}`;
  const batteries = (grid.batteries ?? []).length > 0 ? ' "batteries",' : "";
  return `\nThe grid is too large to show in full. Put "loads", "motors", "staticGenerators",${batteries} "shunts" or "switches" in ` +
    "show for a table of them, or names of buses, lines and transformers for their data.";
}
