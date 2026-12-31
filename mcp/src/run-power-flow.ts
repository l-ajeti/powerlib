import { gridSchema, runPowerFlow } from "powerlib";
import { compareOutages, compareVariants, OPTIONS } from "./compare.ts";
import { gridAsTables, summarizeWithData } from "./grid-details.ts";
import type { GridStore } from "./grid-store.ts";
import { EXAMPLE } from "./grid-tables.ts";
import { calculate, keepGrid } from "./kept-grid.ts";
import { OUTAGES, readOutages, readShow, readVariants } from "./read-arguments.ts";
import { type Tool, ToolError } from "./tool.ts";

type Item = Record<string, unknown>;
type ItemSchema = { readonly properties: Record<string, Item>; readonly required: readonly string[] };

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
    "tapPos, tapNeutral, tapMin, tapMax, tapStepPercent, tapStepDegree, tapChangerType, controlSide, vmLowerPu, vmUpperPu.",
};

/** Fields that only count in a short circuit, by the list they are in. A model can also do without `slack`. */
const FOR_SHORT_CIRCUITS: Record<string, readonly string[]> = {
  externalGrids: [
    "sScMaxMva", "sScMinMva", "rxMax", "rxMin", "x0xMax", "r0x0Max", "x0xMin", "r0x0Min", "ik1MaxKa", "ik1MinKa",
  ],
  lines: ["endtempDegree", "r0OhmPerKm", "x0OhmPerKm", "c0NfPerKm"],
  transformers: [
    "oltc", "ptPercent", "vectorGroup", "vk0Percent", "vkr0Percent", "mag0Percent", "mag0Rx", "si0HvPartial", "rnHvOhm",
    "xnHvOhm", "rnLvOhm", "xnLvOhm",
  ],
  staticGenerators: ["snMva", "k", "generatorType", "lrcPu", "maxIkKa", "kappa", "rx"],
  generators: ["slack", "snMva", "vnKv", "xdssPu", "rdssOhm", "cosPhi", "pgPercent", "powerStationTrafo", "k"],
};

const TEXT = { type: "string" };

/** Fields in every list, which the grid describes once, and those that few loads have, which one sentence describes. */
const IN_SHORT: Record<string, Item> = {
  name: TEXT,
  inService: { type: "boolean" },
  constZPPercent: {
    type: "number",
    description:
      "Percentage of pMw with a constant impedance, such as 100 for a heater. In the next ones, I is constant current, and Q " +
      "is for qMvar.",
  },
  constIPPercent: { type: "number" },
  constZQPercent: { type: "number" },
  constIQPercent: { type: "number" },
};

/** Fields that only count over time, which this tool does not calculate. Without them, pMw is always needed. */
const OVER_TIME = ["profile", "mwhPerYear"];

/** Names are optional in powerlib itself. Here every item needs one, because changes refer to equipment by name. */
function describeList(name: string, { items, ...list }: { items: ItemSchema }): object {
  const left = Object.entries(items.properties)
    .filter(([field]) => !FOR_SHORT_CIRCUITS[name]?.includes(field) && !OVER_TIME.includes(field))
    // The grid says once which fields hold the name of a bus.
    .map(([field, schema]) => [field, IN_SHORT[field] ?? (schema.description === "Name of a bus." ? TEXT : schema)]);
  const properties = Object.fromEntries(left);
  const { pMw } = properties;
  if (pMw) properties.pMw = { ...pMw, description: (pMw.description as string).replace(" Only optional with mwhPerYear.", "") };
  const required = ["name", ...items.required, ...(pMw && name !== "shunts" ? ["pMw"] : [])];
  return { ...list, items: { ...items, properties, required: [...new Set(required)] } };
}

/**
 * What a model has to know. The circuit for transformers makes a tiny difference, so it is not worth a line here, although
 * files can set it. Without a short circuit, a motor is only another load, and an earthing transformer does nothing.
 */
const { transformerModel: _model, motors: _motors, earthingTransformers: _earthing, ...DESCRIBED } = gridSchema.properties;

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
        "The whole grid. Names are unique within a list, and fields such as bus or fromBus hold the name of a bus. inService " +
        "is true by default. Leave out what you do not know, except for required fields.",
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

export const runPowerFlowTool = (store: GridStore): Tool => ({
  name: "run_power_flow",
  title: "Run power flow",
  description: DESCRIPTION,
  inputSchema: INPUT_SCHEMA,
  run: ({ variants, outages, show, ...given }) => {
    const [options, kinds, details] = [readVariants(variants), readOutages(outages), readShow(show)];
    if (options.length > 0 && kinds.length > 0) {
      throw new ToolError("Send either variants or outages. For the outages of one variant, make it with changes.");
    }
    const kept = keepGrid(store, given);
    const { network, result } = calculate(kept, (network) => runPowerFlow(network, OPTIONS));
    const base = { grid: kept.grid, network, result };
    const names = details.filter((name) => name !== "grid");
    const answer =
      options.length > 0
        ? compareVariants(base, options, names)
        : kinds.length > 0
          ? compareOutages(base, kinds, names)
          : summarizeWithData(network, result, names);
    const inFull = details.includes("grid") ? [gridAsTables(network)] : [];
    return [`gridId: ${kept.id}`, ...kept.done, answer, ...inFull].join("\n");
  },
});
