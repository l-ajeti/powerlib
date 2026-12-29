import { shortList } from "../checks/findings.ts";
import type { GridInput } from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import {
  fieldsOf, GRID_FIELDS, isList, isNumberField, isObject, KIND_OF, type ListName, LISTS, readItem, requiredFieldsOf,
  unknownGridField,
} from "./grid-json.ts";
import { closestNames, labelOf, listed, probablyMeant, quoted, unknownFields } from "./names.ts";
import { lineTypes, threeWindingTransformerTypes, transformerTypes } from "./standard-types.ts";
import { withChanges } from "./table.ts";

/** "+20%" makes a number a fifth larger than it is, and "-20%" a fifth smaller. */
export type RelativeChange = `+${number}%` | `-${number}%`;

/** Null takes a value away, so that the default applies again. */
type ChangeTo<Item> = { name: string } & {
  [Field in keyof Item]?: Item[Field] | null | (number extends Item[Field] ? RelativeChange : never);
};

/**
 * Changes to a grid. An item changes the equipment that has its name. With a new name it adds equipment. The name "*"
 * changes everything in the list, such as the scaling of all loads. A number can also change relative to what it is, so
 * a scaling of "+20%" raises all loads by a fifth, even if each has a scaling of its own. Generators and static
 * generators are easy to mix up, so a change finds its item in either list. So it does for loads and motors, and for
 * transformers with two and three windings.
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
/** In which of these two lists something is can be hard to know. */
const TWIN_OF: { readonly [list in ListName]?: ListName } = {
  loads: "motors", motors: "loads", generators: "staticGenerators", staticGenerators: "generators",
  transformers: "threeWindingTransformers", threeWindingTransformers: "transformers",
};
/** What a relative change starts from if a field is not set. */
const WHEN_UNSET: Readonly<Record<string, number>> = { scaling: 1, vmPu: 1, df: 1, qMvar: 0, loadingPercent: 100 };
/** With more different results than this, a note about all items only gives an example. */
const MOST_RESULTS = 3;

/** Copies a grid with changes made to it. To take equipment out, set its inService to false. */
export function changeGrid(grid: GridInput, changes: GridChanges): ChangedGrid {
  const copy: Item = { ...grid };
  const notes: string[] = [];
  const problems: string[] = [];
  const misplaced: Array<readonly [ListName, unknown]> = [];
  // A bus often has the same name as something at it. But taking out a load must never take out the bus.
  const listsFor = (change: Item): ListName[] => LISTS.filter((list) => {
    const items = copy[list];
    if (list === "buses" || !Array.isArray(items) || unknownFields(change, fieldsOf(list)).length > 0) return false;
    return items.some((item) => isObject(item) && readItem(item).name === change.name);
  });
  const change = (list: ListName, given: unknown[]): void => {
    copy[list] = changeList(list, copy[list], given, { notes, problems, misplaced, listsFor });
  };
  for (const [field, value] of Object.entries(changes)) {
    if (value === undefined || value === null) continue;
    if (isList(field)) {
      if (Array.isArray(value)) change(field, value);
      else problems.push(`${field} must be a list.`);
    } else if (GRID_FIELDS.includes(field)) {
      notes.push(`${field} is now ${JSON.stringify(value)}.`);
      copy[field] = value;
    } else {
      problems.push(unknownGridField(field));
    }
  }
  for (const [list, given] of misplaced) change(list, [given]);
  if (problems.length > 0) throw new NetworkError(problems);
  return { grid: copy as unknown as GridInput, notes };
}

interface Report {
  readonly notes: string[];
  readonly problems: string[];
  /** Changes to something that is in another list, which comes first. */
  readonly misplaced: Array<readonly [ListName, unknown]>;
  /** The lists in which there is something with the name and the fields of a change. */
  readonly listsFor: (change: Item) => ListName[];
}

function changeList(list: ListName, old: unknown, changes: unknown[], report: Report): unknown[] {
  const { notes, problems, misplaced, listsFor } = report;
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
    const missing = requiredFieldsOf(list).filter((field) => change[field] === undefined);
    const isNew = name !== EVERYTHING && !placeOf.has(name);
    const others = isNew && unknown.length + missing.length > 0 ? listsFor(change) : [];
    const twin = others.find((other) => other === TWIN_OF[list]);
    if (twin !== undefined) {
      misplaced.push([twin, given]);
      return;
    }
    if (unknown.length > 0) {
      problems.push(`${label}: ${unknown.join(" ")}`);
      return;
    }
    const names = [...placeOf.keys()].filter((other) => other !== undefined);
    const { name: _, ...fields } = given as Item;
    const entries = Object.entries(fields);
    const unclear = entries.find(([field, value]) => isNumberField(list, field) && isPercentWithoutSign(value));
    if (unclear !== undefined) {
      problems.push(`${label}: ${unclear[0]} ${quoted(unclear[1])} is not clear. "+10%" means a tenth more than now, and "-10%" a tenth less.`);
      return;
    }
    const relative = entries.filter(([field, value]) => isNumberField(list, field) && factorIn(value) !== undefined);
    const absolute = Object.fromEntries(entries.filter((entry) => !relative.includes(entry)));
    const nothingToStartFrom = new Set(relative.map(([field]) => field));
    const apply = (place: number): string => {
      const before = readItem(items[place] as Item);
      const after = readItem(withChanges(withoutCorrected(before, change, fieldsOf(list)), absolute));
      const unset: string[] = [];
      for (const [field, value] of relative) {
        const now = after[field] ?? valueByType(list, after.stdType, field) ?? WHEN_UNSET[field];
        if (typeof now === "number") {
          nothingToStartFrom.delete(field);
          // Without the digits that only come from rounding, as in 0.6 * 1.2.
          after[field] = Number((now * factorIn(value)!).toPrecision(12));
        } else unset.push(`${field} stays unset`);
      }
      items[place] = after;
      const text = difference(list, before, after, change);
      return unset.length === 0 ? text : [...(text === NO_DIFFERENCE ? [] : [text]), ...unset].join(", ");
    };
    /** Changes the items in these places, and says so with this name for all of them. */
    const applyTo = (places: readonly number[], what: string): void => {
      const results = places.map(apply);
      const [unset] = nothingToStartFrom;
      if (unset !== undefined) problems.push(`${what}: ${unset} is not set, so ${quoted(fields[unset])} has nothing to start from. Give a number.`);
      else notes.push(`${what}: ${together(results, relative.map(([field, value]) => `${field} ${value}`))}.`);
    };
    const place = placeOf.get(name);
    if (place !== undefined) {
      applyTo([place], label);
      return;
    }
    if (name === EVERYTHING) {
      if (items.length === 0) problems.push(`There is nothing in ${list} to change.`);
      else applyTo([...items.keys()], `Every ${kind.toLowerCase()} (${items.length})`);
      return;
    }
    if (missing.length > 0) {
      const hint = others.length > 0
        ? ` There is one in ${listed(others)}, so put this change there.`
        : `${closestNames(name, names)} To add a new one, give ${listed(missing)} as well.`;
      problems.push(`There is no ${kind.toLowerCase()} named "${name}".${hint}`);
      return;
    }
    placeOf.set(name, items.push(change) - 1);
    const similar = probablyMeant(name, names.filter((other) => !differsInNumber(name, other)));
    const values = Object.entries(change).filter(([field]) => field !== "name").map(([field, value]) => `${field} ${quoted(value)}`);
    notes.push(`${label} added (${values.join(", ")})${similar === undefined ? "" : `, although there is "${similar}" already`}.`);
  });
  return items;
}

/** "Bus 12" is another bus than "Bus 11", and not a slip. */
const differsInNumber = (name: string, other: string): boolean => name.replace(/\d+/g, "#") === other.replace(/\d+/g, "#");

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

/** What changed in all items of a list. The same thing is only said once, and relative changes as they were given. */
function together(differences: readonly string[], relative: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const text of differences) counts.set(text, (counts.get(text) ?? 0) + 1);
  if (counts.size === 1) return differences[0];
  const mostFirst = [...counts].sort(([, a], [, b]) => b - a);
  if (relative.length > 0 && counts.size > MOST_RESULTS) {
    const example = mostFirst.find(([text]) => text !== NO_DIFFERENCE)![0];
    return `${listed(relative)}, such as ${example}`;
  }
  return shortList(mostFirst.map(([text, count]) => `${text} (${count} of them)`));
}

/** 1.2 for "+20%" and 0.8 for "-20%". Undefined for everything else. */
function factorIn(value: unknown): number | undefined {
  const text = typeof value === "string" ? value.replace(/\s/g, "").replace("\u2212", "-") : "";
  return /^[+-]\d+(\.\d+)?%$/.test(text) ? 1 + Number(text.slice(0, -1)) / 100 : undefined;
}

/** "80%" could mean 80% of what it is now, or 80% more. */
const isPercentWithoutSign = (value: unknown): boolean => typeof value === "string" && /^\s*\d+(\.\d+)?\s*%\s*$/.test(value);

/** What the standard type of a line or transformer sets a field to. */
const valueByType = (list: ListName, stdType: unknown, field: string): unknown =>
  (TYPES_OF[list]?.[String(stdType)] as Item | undefined)?.[field];
const TYPES_OF: { readonly [list in ListName]?: Readonly<Record<string, object>> } = {
  lines: lineTypes, transformers: transformerTypes, threeWindingTransformers: threeWindingTransformerTypes,
};

function difference(list: ListName, before: Item, after: Item, change: Item): string {
  // Everything is in service and every switch closed, unless it says otherwise.
  const isOnByDefault = (field: string): boolean => field === "inService" || field === "closed";
  const valueIn = (item: Item, field: string): unknown => item[field] ?? (isOnByDefault(field) ? true : undefined);
  const inWords = (value: unknown): string => (value === undefined ? "unset" : JSON.stringify(value));
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (field) => JSON.stringify(valueIn(before, field)) !== JSON.stringify(valueIn(after, field)),
  );
  if (fields.length === 0) return NO_DIFFERENCE;
  const isGone = (field: string): boolean => change.stdType !== undefined && after[field] === undefined;
  const isSetByType = (field: string): boolean => isGone(field) && valueByType(list, after.stdType, field) !== undefined;
  const text = fields
    .filter((field) => !isGone(field))
    .map((field) => `${field} ${inWords(valueIn(before, field))} -> ${inWords(valueIn(after, field))}`)
    .join(", ");
  const [set, unset] = [fields.filter(isSetByType), fields.filter((field) => isGone(field) && !isSetByType(field))];
  const effects = [set.length > 0 && `also sets ${listed(set)}`, unset.length > 0 && `unsets ${listed(unset)}`].filter(Boolean);
  return effects.length === 0 ? text : `${text}, which ${effects.join(" and ")}`;
}
