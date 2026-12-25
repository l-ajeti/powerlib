import {
  changeGrid, type GridChanges, type GridInput, gridSchema, Network, NetworkError, runPowerFlow, summarize,
} from "powerlib";
import { GridStore } from "./grid-store.ts";
import { type Tool, ToolError } from "./tool.ts";

type Item = Record<string, unknown>;
type ItemSchema = { readonly properties: Item; readonly required: readonly string[] };

const DESCRIPTION = `Calculates voltages, power flows, loading and losses of a balanced three-phase AC grid, with the same results as pandapower. Use it for every question that depends on these numbers.

Send the whole grid once. The answer contains its gridId. For every variant after that, send only the gridId and changes.

Read the warnings before you use the numbers. They name values that are probably wrong. Do not make up electrical data. If a line or transformer comes without any, use a stdType from find_standard_types, and tell the user.`;

/** Names are optional in powerlib itself. Here every item needs one, because changes refer to equipment by name. */
function withNames({ items, ...list }: { items: ItemSchema }): object {
  const properties = { ...items.properties, name: { type: "string" } };
  return { ...list, items: { ...items, properties, required: [...new Set(["name", ...items.required])] } };
}

const eachField = (change: (schema: Item, isList: boolean) => object): Item =>
  Object.fromEntries(
    Object.entries(gridSchema.properties).map(([field, schema]) => [field, change(schema, schema.type === "array")]),
  );

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    grid: {
      ...gridSchema,
      properties: eachField((schema, isList) => (isList ? withNames(schema as { items: ItemSchema }) : schema)),
      description:
        "The whole grid. Names are unique within a list. Leave out what you do not know, except for required fields.",
    },
    gridId: { type: "string", description: "The gridId of an earlier answer, in place of grid." },
    changes: {
      type: "object",
      properties: eachField((schema, isList) => {
        return isList ? { type: "array", items: { type: "object", required: ["name"] } } : schema;
      }),
      additionalProperties: false,
      description:
        "Changes to make first, in the same lists and with the same fields as in grid. An item with an existing name " +
        "changes only the fields it gives. An item with a new name is added. inService: false takes equipment out. " +
        "null sets a field back to its default.",
    },
    show: {
      type: "array",
      items: { type: "string" },
      description:
        'Details to add to the short answer: "buses", "lines" or "transformers" for a whole table, names of equipment ' +
        'for single rows, or "grid" for the grid as JSON. A small grid always comes with its tables.',
    },
  },
  additionalProperties: false,
} as const;

export function runPowerFlowTool(): Tool {
  const store = new GridStore();
  return {
    name: "run_power_flow",
    title: "Run power flow",
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    run: ({ grid, gridId, changes, show }) => {
      if ((grid ?? undefined) === undefined && typeof gridId !== "string") {
        throw new ToolError("Send a grid, or the gridId of an earlier answer.");
      }
      if ((grid ?? undefined) !== undefined && (gridId ?? undefined) !== undefined) {
        throw new ToolError("Send either grid or gridId, not both. To change the grid behind a gridId, use changes.");
      }
      const start = typeof gridId === "string" ? store.get(gridId) : withDefaultNames(readObject(grid, "grid"));
      return calculate(store, start, (changes ?? undefined) && readObject(changes, "changes"), readShow(show));
    },
  };
}

function calculate(store: GridStore, start: GridInput, changes: GridChanges | undefined, show: string[]): string {
  const startId = store.keep(start);
  const { grid, notes } = correctable(
    () => changeGrid(start, changes ?? {}),
    (mistakes) => `Nothing was calculated, because of mistakes in changes:\n${mistakes}\nThe grid is still ${startId}.`,
  );
  const id = store.keep(grid);
  const done = notes.length === 0 ? [] : ["Changes:", ...notes.map((note) => `- ${note}`)];
  const kept = id === startId ? id : `${id} with these changes, and as ${startId} without them`;
  const { network, result } = correctable(
    () => {
      const network = Network.fromJSON(grid);
      return { network, result: runPowerFlow(network) };
    },
    (mistakes) =>
      [
        ...done,
        "Nothing was calculated, because of mistakes in the grid:",
        mistakes,
        `The grid is kept as ${kept}. Send only the corrections, as changes to it.`,
      ].join("\n"),
  );
  const asJson = show.includes("grid") ? ["", "The grid as JSON:", JSON.stringify(network)] : [];
  const summary = summarize(network, result, { show: show.filter((name) => name !== "grid") });
  return [`gridId: ${id}`, ...done, summary, ...asJson].join("\n");
}

/** Does something that fails with a NetworkError if the model made a mistake, and explains it to the model. */
function correctable<T>(action: () => T, explain: (mistakes: string) => string): T {
  try {
    return action();
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    throw new ToolError(explain(error.message.replace(/^/gm, "- ")));
  }
}

/** Models sometimes send JSON as text. */
function readObject<T extends object>(value: unknown, name: string): T {
  let data = value;
  if (typeof value === "string") {
    try {
      data = JSON.parse(value);
    } catch (error) {
      throw new ToolError(`${name} is not valid JSON: ${(error as Error).message}`);
    }
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new ToolError(`${name} must be an object with lists such as buses and lines.`);
  }
  return data as T;
}

function readShow(show: unknown): string[] {
  const names = typeof show === "string" ? [show] : (show ?? []);
  if (Array.isArray(names) && names.every((name) => typeof name === "string")) return names;
  throw new ToolError("show must be a list of names.");
}

/** Names equipment after the buses it connects to, in case the model left names out. */
function withDefaultNames(grid: GridInput): GridInput {
  const named = (items: unknown): unknown => {
    if (!Array.isArray(items)) return items;
    const taken = new Set(items.map((item) => item?.name));
    return items.map((item: Item | null) => {
      if (typeof item !== "object" || item === null || (item.name ?? undefined) !== undefined) return item;
      const buses = [item.fromBus ?? item.hvBus ?? item.bus, item.toBus ?? item.lvBus].filter((bus) => bus !== undefined);
      let name = buses.join(" to ");
      for (let i = 2; taken.has(name); i++) name = `${buses.join(" to ")} (${i})`;
      taken.add(name);
      return { ...item, name };
    });
  };
  return Object.fromEntries(
    Object.entries(grid).map(([field, value]) => [field, field === "buses" ? value : named(value)]),
  ) as unknown as GridInput;
}
