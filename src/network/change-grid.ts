import { shortList } from "../checks/findings.ts";
import type { GridInput } from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import {
  fieldsOf, GRID_FIELDS, isList, isObject, KIND_OF, type ListName, readItem, requiredFieldsOf, unknownGridField,
} from "./grid-json.ts";
import { closestNames, labelOf, listed, probablyMeant, unknownFields } from "./names.ts";
import { withChanges } from "./table.ts";

/** Null takes a value away, so that the default applies again. */
type ChangeTo<Item> = { name: string } & { [Field in keyof Item]?: Item[Field] | null };

/**
 * Changes to a grid. An item changes the equipment that has its name. With a new name it adds equipment. The name "*"
 * changes everything in the list, such as the scaling of all loads.
 */
export type GridChanges = {
  [Field in keyof GridInput]?: NonNullable<GridInput[Field]> extends ReadonlyArray<infer Item>
    ? ReadonlyArray<ChangeTo<Item>>
    : GridInput[Field];
};

export interface ChangedGrid {
  readonly grid: GridInput;
  /** What was done, such as 'Load "Mill": pMw 0.05 -> 0.2.' */
  readonly notes: readonly string[];
}

type Item = Record<string, unknown>;

const EVERYTHING = "*";

/** Copies a grid with changes made to it. To take equipment out, set its inService to false. */
export function changeGrid(grid: GridInput, changes: GridChanges): ChangedGrid {
  const copy: Item = { ...grid };
  const notes: string[] = [];
  const problems: string[] = [];
  for (const [field, value] of Object.entries(changes)) {
    if (value === undefined || value === null) continue;
    if (isList(field)) {
      if (Array.isArray(value)) copy[field] = changeList(field, copy[field], value, notes, problems);
      else problems.push(`${field} must be a list.`);
    } else if (GRID_FIELDS.includes(field)) {
      notes.push(`${field} is now ${JSON.stringify(value)}.`);
      copy[field] = value;
    } else {
      problems.push(unknownGridField(field));
    }
  }
  if (problems.length > 0) throw new NetworkError(problems);
  return { grid: copy as unknown as GridInput, notes };
}

function changeList(list: ListName, old: unknown, changes: unknown[], notes: string[], problems: string[]): unknown[] {
  const kind = KIND_OF[list];
  const items = Array.isArray(old) ? [...old] : [];
  const placeOf = new Map(items.map((item, i) => [isObject(item) ? readItem(item).name : undefined, i]));
  changes.forEach((given, i) => {
    const change = isObject(given) ? readItem(given) : {};
    const { name } = change;
    if (typeof name !== "string") {
      problems.push(`${list}[${i}] needs a name. An existing one changes that ${kind.toLowerCase()}, a new one adds it.`);
      return;
    }
    const label = labelOf(kind, i, name);
    const unknown = unknownFields(change, fieldsOf(list));
    if (unknown.length > 0) {
      problems.push(`${label}: ${unknown.join(" ")}`);
      return;
    }
    const names = [...placeOf.keys()].filter((other) => other !== undefined);
    const { name: _, ...fields } = given as Item;
    const apply = (place: number): string => {
      const before = readItem(items[place] as Item);
      const after = readItem(withChanges(withoutCorrected(before, change, fieldsOf(list)), fields));
      items[place] = after;
      return difference(before, after, change);
    };
    const place = placeOf.get(name);
    if (place !== undefined) {
      notes.push(`${label}: ${apply(place)}.`);
      return;
    }
    if (name === EVERYTHING) {
      if (items.length === 0) problems.push(`There is nothing in ${list} to change.`);
      else notes.push(`Every ${kind.toLowerCase()} (${items.length}): ${together([...items.keys()].map(apply))}.`);
      return;
    }
    const missing = requiredFieldsOf(list).filter((field) => change[field] === undefined);
    if (missing.length > 0) {
      const hint = `${closestNames(name, names)} To add a new one, give ${listed(missing)} as well.`;
      problems.push(`There is no ${kind.toLowerCase()} named "${name}".${hint}`);
      return;
    }
    placeOf.set(name, items.push(change) - 1);
    const similar = probablyMeant(name, names);
    notes.push(`${label} added${similar === undefined ? "" : `, although there is a "${similar}" already`}.`);
  });
  return items;
}

/** A field that was given under a wrong name goes away when the change gives the right one. */
const withoutCorrected = (item: Item, change: Item, fields: readonly string[]): Item =>
  Object.fromEntries(
    Object.entries(item).filter(
      ([field]) => fields.includes(field) || change[probablyMeant(field, fields) ?? ""] === undefined,
    ),
  );

const NO_DIFFERENCE = "already like that";

/** Notes about what really changed. */
export const realChanges = (notes: readonly string[]): string[] => notes.filter((note) => !note.endsWith(`: ${NO_DIFFERENCE}.`));

/** What changed in all items of a list. The same thing is only said once. */
function together(differences: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const text of differences) counts.set(text, (counts.get(text) ?? 0) + 1);
  if (counts.size === 1) return differences[0];
  const mostFirst = [...counts].sort(([, a], [, b]) => b - a);
  return shortList(mostFirst.map(([text, count]) => `${text} (${count} of them)`));
}

function difference(before: Item, after: Item, change: Item): string {
  // Everything is in service and every switch closed, unless it says otherwise.
  const isOnByDefault = (field: string): boolean => field === "inService" || field === "closed";
  const valueIn = (item: Item, field: string): unknown => item[field] ?? (isOnByDefault(field) ? true : undefined);
  const inWords = (value: unknown): string => (value === undefined ? "unset" : JSON.stringify(value));
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (field) => JSON.stringify(valueIn(before, field)) !== JSON.stringify(valueIn(after, field)),
  );
  if (fields.length === 0) return NO_DIFFERENCE;
  const isSetByType = (field: string): boolean => change.stdType !== undefined && after[field] === undefined;
  const changed = fields.filter((field) => !isSetByType(field));
  const list = changed
    .map((field) => `${field} ${inWords(valueIn(before, field))} -> ${inWords(valueIn(after, field))}`)
    .join(", ");
  const byType = fields.filter(isSetByType);
  return byType.length === 0 ? list : `${list}, which also sets ${listed(byType)}`;
}
