import { changeGrid, type GridChanges, type GridInput, gridSchema, Network, runPowerFlow } from "powerlib";
import { type Base, compareOutages, compareVariants, OPTIONS } from "./compare.ts";
import { gridAsTables, summarizeWithData } from "./grid-details.ts";
import { GridStore } from "./grid-store.ts";
import { EXAMPLE } from "./grid-tables.ts";
import { OUTAGES, readChanges, readOutages, readShow, readStart, readVariants } from "./read-arguments.ts";
import { correctable, type Tool, ToolError } from "./tool.ts";

type Item = Record<string, unknown>;
type ItemSchema = { readonly properties: Item; readonly required: readonly string[] };

const DESCRIPTION = `Calculates voltages, power flows, loading and losses of a balanced three-phase AC grid, with the same results as pandapower. Use it for every question that depends on these numbers. Generators stop at minQMvar and maxQMvar.

Send the whole grid once, as grid, gridTables or gridFile. The answer contains its gridId. After that, send only the gridId and changes. To compare options, send them all as variants in one call. To see what failures do, use outages. Both also work in the first call, together with the grid.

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

/** Fields that only count in a short circuit, by the list they are in. A model can also do without `slack`. */
const FOR_SHORT_CIRCUITS: Record<string, readonly string[]> = {
  externalGrids: ["sScMaxMva", "sScMinMva", "rxMax", "rxMin"],
  lines: ["endtempDegree"],
  transformers: ["oltc", "ptPercent"],
  staticGenerators: ["snMva", "k", "generatorType"],
  generators: ["slack", "snMva", "vnKv", "xdssPu", "rdssOhm", "cosPhi", "pgPercent", "powerStationTrafo", "k"],
};

/** Names are optional in powerlib itself. Here every item needs one, because changes refer to equipment by name. */
function describeList(name: string, { items, ...list }: { items: ItemSchema }): object {
  const left = Object.entries(items.properties).filter(([field]) => !FOR_SHORT_CIRCUITS[name]?.includes(field));
  const properties = { ...Object.fromEntries(left), name: { type: "string" } };
  return { ...list, items: { ...items, properties, required: [...new Set(["name", ...items.required])] } };
}

/**
 * What a model has to know. The circuit for transformers makes a tiny difference, so it is not worth a line here, although
 * files can set it. Without a short circuit, a motor is only another load.
 */
const { transformerModel: _model, motors: _motors, ...DESCRIBED } = gridSchema.properties;

const eachField = (change: (schema: Item, isList: boolean, field: string) => object): Item =>
  Object.fromEntries(
    Object.entries(DESCRIBED).map(([field, schema]) => [field, change(schema, schema.type === "array", field)]),
  );

const gridFields = eachField((schema, isList, field) => {
  return isList ? describeList(field, schema as { items: ItemSchema }) : schema;
});

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    grid: {
      ...gridSchema,
      properties: { ...gridFields, threeWindingTransformers: THREE_WINDINGS },
      description:
        "The whole grid. Names are unique within a list. Leave out what you do not know, except for required fields.",
    },
    gridTables: {
      type: "object",
      description:
        `In place of grid if it has more than about 10 buses. The same lists and fields, but as tables, which are much ` +
        `shorter: {"buses": ${EXAMPLE}}. null stands for what you do not know.`,
    },
    gridFile: {
      type: "string",
      description:
        "Path of a grid file, in place of grid, exactly as the user gave it, such as ~/Documents/grid.json. From " +
        "pandapower (to_json), MATPOWER (.m), or JSON like grid or gridTables. Do not read or copy the file yourself.",
    },
    gridId: { type: "string", description: "The gridId of an earlier answer, in place of grid." },
    changes: {
      type: "object",
      properties: eachField((schema, isList) => (isList ? { type: "array", items: { type: "object" } } : schema)),
      additionalProperties: false,
      description:
        "Changes to make first, with the same lists and fields as in grid. An item with an existing name changes only the " +
        'fields it gives, one with a new name is added, and "*" changes every item in the list. Numbers can be relative: ' +
        'loads [{"name": "*", "scaling": "+20%"}] is 20% more load everywhere. inService: false takes equipment out. null ' +
        "sets a field back to its default.",
    },
    variants: {
      type: "array",
      items: { type: "object" },
      description:
        "Options to compare, such as cable types, tap positions or loads. Each one has the form of changes and is made to " +
        "the same grid on its own. A name is optional. To find a limit, send about 20 values at once, then finer ones.",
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
        'Details to add: a list such as "buses" or "switches", or "sources", for a table, names for single items, ' +
        'their data and what is connected to them, or "grid" for the whole grid. A small grid comes with its tables.',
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
    run: ({ changes, variants, outages, show, ...ways }) => {
      const [options, kinds, details] = [readVariants(variants), readOutages(outages), readShow(show)];
      if (options.length > 0 && kinds.length > 0) {
        throw new ToolError("Send either variants or outages. For the outages of one variant, make it with changes.");
      }
      const { start, about } = readStart(store, ways);
      const base = calculate(store, start, about, readChanges(changes));
      const names = details.filter((name) => name !== "grid");
      const answer =
        options.length > 0
          ? compareVariants(base, options, names)
          : kinds.length > 0
            ? compareOutages(base, kinds, names)
            : summarizeWithData(base.network, base.result, names);
      const inFull = details.includes("grid") ? [gridAsTables(base.network)] : [];
      return [`gridId: ${base.id}`, ...base.done, answer, ...inFull].join("\n");
    },
  };
}

interface Calculated extends Base {
  readonly id: string;
  /** Says what is in the file, and what the changes did. */
  readonly done: readonly string[];
}

function calculate(store: GridStore, start: GridInput, about: readonly string[], changes: GridChanges): Calculated {
  const startId = store.keep(start);
  const { grid, notes } = correctable(
    () => changeGrid(start, changes),
    (mistakes) =>
      [...about, "Nothing was calculated, because of mistakes in changes:", mistakes, `The grid is still ${startId}.`].join("\n"),
  );
  const id = store.keep(grid);
  const done = [...about, ...(notes.length === 0 ? [] : ["Changes:", ...notes.map((note) => `- ${note}`)])];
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
