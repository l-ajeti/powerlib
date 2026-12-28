import {
  changeGrid, type GridChanges, type GridInput, gridSchema, Network, NetworkError, type OutageKind, runPowerFlow, summarize,
} from "powerlib";
import { type Base, compareOutages, compareVariants, OPTIONS } from "./compare.ts";
import { GridStore } from "./grid-store.ts";
import { type Tool, ToolError } from "./tool.ts";

const OUTAGES: readonly OutageKind[] = ["lines", "transformers", "generators"];

type Item = Record<string, unknown>;
type ItemSchema = { readonly properties: Item; readonly required: readonly string[] };

const DESCRIPTION = `Calculates voltages, power flows, loading and losses of a balanced three-phase AC grid, with the same results as pandapower. Use it for every question that depends on these numbers. Generators stop at minQMvar and maxQMvar.

Send the whole grid once. The answer contains its gridId. After that, send only the gridId and changes. To compare options, send them all as variants in one call. To see what failures do, use outages. Both also work in the first call, together with the grid.

Read the warnings before you use the numbers. They name values that are probably wrong. Do not make up electrical data. If a line or transformer comes without any, use a stdType from find_standard_types, and tell the user.`;

/** Few grids have these, so their fields are only named here. In full, they would take up a fifth of all descriptions. */
const THREE_WINDINGS = {
  type: "array",
  items: { type: "object", required: ["name", "hvBus", "mvBus", "lvBus"] },
  description:
    "Transformers with three windings: hvBus, mvBus, lvBus, and either stdType or snHvMva, snMvMva, snLvMva, vnHvKv, " +
    "vnMvKv, vnLvKv, vkHvPercent (high to medium voltage), vkMvPercent (medium to low), vkLvPercent (high to low), each " +
    "on the smaller rating of the two, and vkrHvPercent, vkrMvPercent, vkrLvPercent. Optional: shiftMvDegree, " +
    'shiftLvDegree, tapSide "hv", "mv" or "lv", tapAtStarPoint, and as in transformers inService, pfeKw, i0Percent, ' +
    "tapPos, tapNeutral, tapMin, tapMax, tapStepPercent, tapStepDegree, tapChangerType.",
};

/** Names are optional in powerlib itself. Here every item needs one, because changes refer to equipment by name. */
function withNames({ items, ...list }: { items: ItemSchema }): object {
  const properties = { ...items.properties, name: { type: "string" } };
  return { ...list, items: { ...items, properties, required: [...new Set(["name", ...items.required])] } };
}

/** The circuit for transformers makes a tiny difference. Files can set it, but it is not worth a line in the description. */
const { transformerModel: _, ...DESCRIBED } = gridSchema.properties;

const eachField = (change: (schema: Item, isList: boolean) => object): Item =>
  Object.fromEntries(Object.entries(DESCRIBED).map(([field, schema]) => [field, change(schema, schema.type === "array")]));

const gridFields = eachField((schema, isList) => (isList ? withNames(schema as { items: ItemSchema }) : schema));

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    grid: {
      ...gridSchema,
      properties: { ...gridFields, threeWindingTransformers: THREE_WINDINGS },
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
    variants: {
      type: "array",
      items: { type: "object" },
      description:
        "Options to compare, such as cable types, tap positions or loads. Each one has the form of changes and is made " +
        "to the same grid on its own. A name is optional.",
    },
    outages: {
      type: "array",
      items: { type: "string", enum: OUTAGES },
      description: "Takes out each of these, one at a time, and lists the worst outages first.",
    },
    show: {
      type: "array",
      items: { type: "string" },
      description:
        'Details to add to the short answer: "buses", "lines", "transformers" or "sources" for a whole table, names of ' +
        'equipment for single ones, or "grid" for the grid as JSON. A small grid always comes with its tables.',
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
    run: ({ grid, gridId, changes, variants, outages, show }) => {
      if ((grid ?? undefined) === undefined && typeof gridId !== "string") {
        throw new ToolError("Send a grid, or the gridId of an earlier answer.");
      }
      if ((grid ?? undefined) !== undefined && (gridId ?? undefined) !== undefined) {
        throw new ToolError("Send either grid or gridId, not both. To change the grid behind a gridId, use changes.");
      }
      const [options, kinds] = [readVariants(variants), readOutages(outages)];
      if (options.length > 0 && kinds.length > 0) {
        throw new ToolError("Send either variants or outages. For the outages of one variant, make it with changes.");
      }
      const start = typeof gridId === "string" ? store.get(gridId) : withDefaultNames(readObject(grid, "grid"));
      const base = calculate(store, start, (changes ?? undefined) && readObject(changes, "changes"));
      const names = readNames(show, "show");
      const wanted = names.filter((name) => name !== "grid");
      const answer =
        options.length > 0
          ? compareVariants(base, options, wanted)
          : kinds.length > 0
            ? compareOutages(base, kinds, wanted)
            : summarize(base.network, base.result, { show: wanted });
      const asJson = names.includes("grid") ? ["", "The grid as JSON:", JSON.stringify(base.network)] : [];
      return [`gridId: ${base.id}`, ...base.done, answer, ...asJson].join("\n");
    },
  };
}

interface Calculated extends Base {
  readonly id: string;
  /** Says what the changes did. */
  readonly done: readonly string[];
}

function calculate(store: GridStore, start: GridInput, changes: GridChanges | undefined): Calculated {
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
      return { network, result: runPowerFlow(network, OPTIONS) };
    },
    (mistakes) =>
      [
        ...done,
        "Nothing was calculated, because of mistakes in the grid:",
        mistakes,
        `The grid is kept as ${kept}. Send only the corrections, as changes to it.`,
      ].join("\n"),
  );
  return { id, done, grid, network, result };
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
function readJson(value: unknown, name: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new ToolError(`${name} is not valid JSON: ${(error as Error).message}`);
  }
}

function readObject<T extends object>(value: unknown, name: string): T {
  const data = readJson(value, name);
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new ToolError(`${name} must be an object with lists such as buses and lines.`);
  }
  return data as T;
}

function readNames(value: unknown, field: string): string[] {
  const names = typeof value === "string" ? [value] : (value ?? []);
  if (Array.isArray(names) && names.every((name) => typeof name === "string")) return names;
  throw new ToolError(`${field} must be a list of names.`);
}

function readVariants(value: unknown): GridChanges[] {
  const list = readJson(value ?? [], "variants");
  return (Array.isArray(list) ? list : [list]).map((given, i) => {
    const variant = readObject<GridChanges & { changes?: GridChanges }>(given, `variants[${i}]`);
    // Models like to put the changes one level deeper, next to a name.
    const { changes, ...others } = variant;
    return changes === undefined ? variant : { ...others, ...changes };
  });
}

function readOutages(value: unknown): OutageKind[] {
  return readNames(value, "outages").map((name) => {
    const kind = OUTAGES.find((known) => known === name);
    if (kind === undefined) throw new ToolError(`outages can be ${OUTAGES.join(", ")}, not "${name}".`);
    return kind;
  });
}

const isGiven = (value: unknown): boolean => value !== undefined && value !== null;

/** Names equipment after what it connects, in case the model left names out. */
function withDefaultNames(grid: GridInput): GridInput {
  const named = (items: unknown): unknown => {
    if (!Array.isArray(items)) return items;
    const taken = new Set(items.map((item) => item?.name));
    return items.map((item: Item | null) => {
      if (typeof item !== "object" || item === null || (item.name ?? undefined) !== undefined) return item;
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
