import type { GridInput } from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import { gridSchema } from "./grid-schema.ts";
import { listed, type Named, probablyMeant } from "./names.ts";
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
  loads: "Load",
  staticGenerators: "Static generator",
  generators: "Generator",
  shunts: "Shunt",
} as const;
export type ListName = keyof typeof KIND_OF;
const LISTS = Object.keys(KIND_OF) as ListName[];
export const isList = (field: string): field is ListName => Object.hasOwn(KIND_OF, field);

const tableOf = (network: Network, list: ListName): AnyTable => network[list] as unknown as AnyTable;

/** The fields that equipment in this list can have. */
export const fieldsOf = (list: ListName): readonly string[] => FIELDS[list];
const FIELDS = Object.fromEntries(
  LISTS.map((list) => [list, Object.keys(gridSchema.properties[list].items.properties)]),
) as { [list: string]: string[] } as Record<ListName, string[]>;
/** The fields that equipment in this list needs. */
export const requiredFieldsOf = (list: ListName): readonly string[] => gridSchema.properties[list].items.required;
export const GRID_FIELDS = Object.keys(gridSchema.properties);

export function unknownGridField(field: string): string {
  const meant = probablyMeant(field, GRID_FIELDS);
  const hint = meant ? `Did you mean "${meant}"?` : `The fields are ${listed(GRID_FIELDS)}.`;
  return `"${field}" is not a field of the grid. ${hint}`;
}

const isBusField = (field: string): boolean => /^bus$|Bus$/.test(field);
const isName = (field: string): boolean => field === "name" || isBusField(field);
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
      items.forEach((item, i) => problems.push(...add(network, list, item, `${list}[${i}]`)));
    }
  }
  return problems;
}

function add(network: Network, list: ListName, item: unknown, place: string): readonly string[] {
  if (!isObject(item)) return [`${place} must be an object, got ${JSON.stringify(item)}.`];
  const input = readItem(item);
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

/** The opposite of addEverything. Buses without a name get one. */
export function writeGrid(network: Network): GridInput {
  const names: string[] = [];
  for (const { id, name } of network.buses) {
    let unique = name ?? `Bus ${id}`;
    while (name === undefined && network.buses.has(unique)) unique += "*";
    names.push(unique);
  }
  const grid: Record<string, unknown> = {};
  if (network.name !== undefined) grid.name = network.name;
  grid.frequencyHz = network.frequencyHz;
  for (const list of LISTS) {
    const items = tableOf(network, list).inputs.map((input, id) => {
      if (list === "buses") return { ...input, name: names[id] };
      const fields = Object.entries(input);
      return Object.fromEntries(
        fields.map(([field, value]) => [field, isBusField(field) ? names[value as number] : value]),
      );
    });
    if (items.length > 0 || (gridSchema.required as readonly string[]).includes(list)) grid[list] = items;
  }
  return grid as unknown as GridInput;
}
