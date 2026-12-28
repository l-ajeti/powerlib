import { type Network, type PowerFlowResult, summarize } from "powerlib";

type Item = Record<string, unknown>;

const power = ({ pMw = 0, qMvar = 0, scaling = 1 }: Item): number => Math.hypot(Number(pMw), Number(qMvar)) * Number(scaling);

interface Order {
  readonly order: string;
  readonly weight: (item: Item) => number;
}

/** These have no results of their own, only data. What matters most comes first. */
const WITHOUT_RESULTS: Readonly<Record<string, Order>> = {
  loads: { order: "largest first", weight: power },
  staticGenerators: { order: "largest first", weight: power },
  shunts: { order: "largest first", weight: power },
  switches: { order: "open ones first", weight: ({ closed }) => (closed === false ? 1 : 0) },
};
/** Without a solution, nothing has results. Then the data can show why, such as a length in metres at the top. */
const WITHOUT_SOLUTION: Readonly<Record<string, Order>> = {
  ...WITHOUT_RESULTS,
  buses: { order: "highest voltage first", weight: ({ vnKv }) => Number(vnKv) },
  lines: { order: "longest first", weight: ({ lengthKm }) => Number(lengthKm) },
  transformers: { order: "largest first", weight: ({ snMva = 0 }) => Number(snMva) },
  threeWindingTransformers: { order: "largest first", weight: ({ snHvMva = 0 }) => Number(snHvMva) },
  externalGrids: { order: "as in the grid", weight: () => 0 },
  generators: { order: "largest first", weight: power },
};
const LONGEST_TABLE = 100;
const MOST_ITEMS = 50;
/** Longer than this, a grid would fill up the chat. */
const MOST_CHARACTERS = 40_000;

/**
 * The results, and what the grid itself says about the names in show, with everything that is connected to them. Without
 * that, a model could not find out which cable a line in a file is, or which loads there are at a bus.
 */
export function summarizeWithData(network: Network, result: PowerFlowResult, show: readonly string[]): string {
  if (show.length === 0) return summarize(network, result);
  const lists = Object.entries(network.toJSON()).filter((entry): entry is [string, Item[]] => Array.isArray(entry[1]));
  const listsIn = (table: string): string[] => {
    if (table === "sources") return ["externalGrids", "generators"];
    return table === "transformers" && network.threeWindingTransformers.size > 0 ? [table, "threeWindingTransformers"] : [table];
  };
  const wanted = result.converged ? show : show.flatMap(listsIn);
  const orders = result.converged ? WITHOUT_RESULTS : WITHOUT_SOLUTION;
  const tables = wanted.filter((name) => Object.hasOwn(orders, name));
  const names = wanted.filter((name) => !tables.includes(name));

  // Everything that has one of these names, or refers to it.
  const found = lists.flatMap(([list, items]) => {
    const about = items.filter((item) => names.some((name) => Object.values(item).includes(name)));
    return about.map((item) => ({ list, item }));
  });
  const hasOnlyData = (name: string): boolean => {
    const itsLists = found.filter(({ item }) => item.name === name).map(({ list }) => list);
    return itsLists.length > 0 && itsLists.every((list) => Object.hasOwn(orders, list));
  };
  const parts = [summarize(network, result, { show: names.filter((name) => !hasOnlyData(name)) })];
  for (const list of tables) parts.push(tableOf(list, new Map(lists).get(list) ?? [], orders[list]));
  if (!result.converged) {
    const unknown = names.filter((name) => !hasOnlyData(name)).map((name) => `The grid has nothing named "${name}".`);
    if (unknown.length > 0) parts.push(unknown.join("\n"));
  }
  if (found.length > 0) {
    const data: Record<string, Item[]> = {};
    for (const { list, item } of found.slice(0, MOST_ITEMS)) (data[list] ??= []).push(item);
    const which = found.length > MOST_ITEMS ? `, the first ${MOST_ITEMS} of ${found.length} items` : "";
    parts.push(`In the grid${which}:\n${JSON.stringify(data)}`);
  }
  return parts.join("\n\n");
}

function tableOf(list: string, items: readonly Item[], { order, weight }: Order): string {
  if (items.length === 0) return `The grid has no ${list}.`;
  const rows = [...items].sort((a, b) => weight(b) - weight(a)).slice(0, LONGEST_TABLE);
  const fields = [...new Set(items.flatMap((item) => Object.keys(item)))];
  const count = rows.length < items.length ? `, ${rows.length} of ${items.length}` : "";
  const cell = (value: unknown): unknown => (typeof value === "number" ? Number(value.toPrecision(6)) : (value ?? "default"));
  return [
    `${list} in the grid, ${order}${count}:`,
    fields.join(", "),
    ...rows.map((item) => fields.map((field) => cell(item[field])).join(", ")),
  ].join("\n");
}

export function gridAsJson(network: Network): string {
  const json = JSON.stringify(network);
  return json.length <= MOST_CHARACTERS
    ? `\nThe grid as JSON:\n${json}`
    : "\nThe grid is too large to show as JSON. Put names in show to see what the grid says about them.";
}
