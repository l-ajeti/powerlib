import type { GridInput } from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import { gridSchema } from "./grid-schema.ts";
import { listed, type Named, probablyMeant, quoted } from "./names.ts";
import type { Network } from "./network.ts";
import type { EquipmentTable } from "./table.ts";

type AnyInput = { name?: string | undefined; [field: string]: unknown };
type AnyTable = EquipmentTable<Named, AnyInput>;

/** The lists in a grid, and what to call one item. */
export const KIND_OF = {
  buses: "Bus",
  externalGrids: "External grid",
  lines: "Line",
  transformers: "Transformer",
  threeWindingTransformers: "Three-winding transformer",
  loads: "Load",
  motors: "Motor",
  staticGenerators: "Static generator",
  generators: "Generator",
  shunts: "Shunt",
  switches: "Switch",
  earthingTransformers: "Earthing transformer",
  batteries: "Battery",
} as const;
export type ListName = keyof typeof KIND_OF;
/** "Loads" and "Batteries". */
export const pluralOf = (kind: string): string => (kind.endsWith("y") ? `${kind.slice(0, -1)}ies` : `${kind}s`);
export const LISTS = Object.keys(KIND_OF) as ListName[];
export const isList = (field: string): field is ListName => Object.hasOwn(KIND_OF, field);

export const tableOf = (network: Network, list: ListName): AnyTable => network[list] as unknown as AnyTable;

/** The fields that equipment in this list can have. */
export const fieldsOf = (list: ListName): readonly string[] => FIELDS[list];
const FIELDS = Object.fromEntries(
  LISTS.map((list) => [list, Object.keys(gridSchema.properties[list].items.properties)]),
) as { [list: string]: string[] } as Record<ListName, string[]>;
export function isNumberField(list: ListName, field: string): boolean {
  const { properties } = gridSchema.properties[list].items as { properties: Record<string, { type: string }> };
  return properties[field]?.type === "number";
}
/** The fields that equipment in this list needs, but this item does not have. */
export function missingFieldsOf(list: ListName, item: Readonly<Record<string, unknown>>): string[] {
  const required: readonly string[] = gridSchema.properties[list].items.required;
  // The size of a load or static generator can be in one of two fields, which the schema only says in words.
  const hasSize = !["loads", "staticGenerators"].includes(list) || (item.pMw ?? item.mwhPerYear) !== undefined;
  return [...required.filter((field) => item[field] === undefined), ...(hasSize ? [] : ["pMw"])];
}
export const GRID_FIELDS = Object.keys(gridSchema.properties);

export function unknownGridField(field: string): string {
  const meant = probablyMeant(field, GRID_FIELDS);
  const hint = meant ? `Did you mean "${meant}"?` : `The fields are ${listed(GRID_FIELDS)}.`;
  return `"${field}" is not a field of the grid. ${hint}`;
}

/** The fields that name other equipment, and the list it is in. */
const REFERS_TO: Record<string, "buses" | Switched> = {
  bus: "buses", fromBus: "buses", toBus: "buses", hvBus: "buses", mvBus: "buses", lvBus: "buses", line: "lines",
  transformer: "transformers", threeWindingTransformer: "threeWindingTransformers", powerStationTrafo: "transformers",
};
/** What a switch can be at, and the field that names it. */
const SWITCHED = {
  lines: "line", transformers: "transformer", threeWindingTransformers: "threeWindingTransformer",
} as const;
type Switched = keyof typeof SWITCHED;
const SWITCHED_LISTS = Object.keys(SWITCHED) as Switched[];
const isName = (field: string): boolean => field === "name" || Object.hasOwn(REFERS_TO, field);
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads JSON text, or data that is already an object. */
export function parseGrid(grid: unknown): GridInput {
  let data = grid;
  if (typeof grid === "string") {
    try {
      data = JSON.parse(grid);
    } catch (error) {
      throw new NetworkError(`The grid is not valid JSON: ${(error as Error).message}`);
    }
  }
  if (!isObject(data)) throw new NetworkError("The grid must be an object with lists such as buses and lines.");
  return data as unknown as GridInput;
}

/** Adds everything in the grid to an empty network, and returns all mistakes. */
export function addEverything(network: Network, grid: GridInput): string[] {
  const data = grid as unknown as Record<string, unknown>;
  const problems: string[] = [];
  const broken: Broken = { lines: new Set(), transformers: new Set(), threeWindingTransformers: new Set() };
  for (const [field, value] of Object.entries(data)) {
    if (value !== undefined && !GRID_FIELDS.includes(field)) problems.push(unknownGridField(field));
  }
  for (const list of LISTS) {
    const items = data[list] ?? undefined;
    if (items === undefined) {
      if ((gridSchema.required as readonly string[]).includes(list)) problems.push(`The grid has no ${list}.`);
    } else if (!Array.isArray(items)) {
      problems.push(`${list} must be a list.`);
    } else {
      items.forEach((item, i) => problems.push(...add(network, list, item, `${list}[${i}]`, broken)));
    }
  }
  return problems;
}

/** Puts everything from one network into another. The equipment itself never changes, so both can share it. */
export function copyEverything(from: Network, to: Network): void {
  for (const list of LISTS) tableOf(to, list).copyFrom(tableOf(from, list));
}

/** Names of lines and transformers with mistakes. */
type Broken = Record<Switched, Set<unknown>>;

function add(network: Network, list: ListName, item: unknown, place: string, broken: Broken): readonly string[] {
  if (!isObject(item)) return [`${place} must be an object, got ${quoted(item)}.`];
  const input = readItem(item);
  // What refers to something broken is not reported as well. A switch is nothing without it.
  if (SWITCHED_LISTS.some((kind) => broken[kind].has(input[SWITCHED[kind]]))) return [];
  if (broken.transformers.has(input.powerStationTrafo)) delete input.powerStationTrafo;
  try {
    if (list === "buses" && input.name === undefined) throw new NetworkError(`${place}: name is missing.`);
    tableOf(network, list).add(input, place);
    return [];
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    // A stand-in for the bus, so that what refers to it is not reported as well.
    if (list === "buses" && typeof input.name === "string" && input.name !== "" && !network.buses.has(input.name)) {
      network.addBus({ name: input.name, vnKv: 1 });
    }
    if (Object.hasOwn(broken, list) && input.name !== undefined) broken[list as Switched].add(input.name);
    return error.problems;
  }
}

/** Leaves out null. Names that are numbers become text, since ids mean nothing in a file. */
export const readItem = (item: Record<string, unknown>): AnyInput =>
  Object.fromEntries(
    Object.entries(item)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([field, value]) => [field, isName(field) && typeof value === "number" ? String(value) : value]),
  );

/** The opposite of addEverything. Buses without a name get one, and so does everything else that something refers to. */
export function writeGrid(network: Network): GridInput {
  const namesIn = (list: ListName): string[] =>
    Array.from(tableOf(network, list), ({ id, name }) => {
      let unique = name ?? `${KIND_OF[list]} ${id}`;
      while (name === undefined && tableOf(network, list).has(unique)) unique += "*";
      return unique;
    });
  const names = {
    buses: namesIn("buses"),
    lines: namesIn("lines"),
    transformers: namesIn("transformers"),
    threeWindingTransformers: namesIn("threeWindingTransformers"),
  };
  const needsName: Partial<Record<ListName, Set<number | undefined>>> = { buses: new Set(names.buses.keys()) };
  for (const kind of SWITCHED_LISTS) {
    needsName[kind] = new Set(Array.from(network.switches, (item) => item[SWITCHED[kind]]));
  }
  for (const { powerStationTrafo } of network.generators) needsName.transformers!.add(powerStationTrafo);
  const grid: Record<string, unknown> = {};
  if (network.name !== undefined) grid.name = network.name;
  grid.frequencyHz = network.frequencyHz;
  if (network.transformerModel !== "t") grid.transformerModel = network.transformerModel;
  for (const list of LISTS) {
    const items = tableOf(network, list).inputs.map((input, id) => {
      const fields = Object.entries(input).map(([field, value]) => {
        if (Object.hasOwn(REFERS_TO, field)) return [field, names[REFERS_TO[field]][value as number]];
        // The points of a curve are copies, because whoever gets the grid can change it.
        return [field, Array.isArray(value) ? value.map((point) => [...point]) : value];
      });
      const name = needsName[list]?.has(id) ? { name: names[list as keyof typeof names][id] } : {};
      return { ...name, ...Object.fromEntries(fields), ...name };
    });
    if (items.length > 0 || (gridSchema.required as readonly string[]).includes(list)) grid[list] = items;
  }
  return grid as unknown as GridInput;
}
