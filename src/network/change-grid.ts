import { shortList } from "../checks/findings.ts";
import type { GridInput } from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import {
  fieldsOf, GRID_FIELDS, isList, isNumberField, isObject, KIND_OF, type ListName, LISTS, missingFieldsOf, pluralOf,
  readItem, unknownGridField,
} from "./grid-json.ts";
import { closestNames, labelOf, listed, nameForAll, numberInPercent, probablyMeant, probablyMeantField, quoted, unknownFields } from "./names.ts";
import { lineTypes, threeWindingTransformerTypes, transformerTypes } from "./standard-types.ts";
import { isReplaced, withChanges } from "./table.ts";

/** "+20%" makes a number a fifth larger than it is, and "-20%" a fifth smaller. */
export type RelativeChange = `+${number}%` | `-${number}%`;

/** Null takes a value away, so that the default applies again. */
type ChangeTo<Item> = { name: string } & {
  [Field in keyof Item]?: Item[Field] | null | (number extends Item[Field] ? RelativeChange : never);
} & (Item extends { bus: unknown } ? AtLoads : unknown);

interface AtLoads {
  /**
   * Adds one at every second bus with a load if this is 2, or at each one if it is 1. 2.5 stands for two in five. The name
   * needs a "*", such as "Heat pump *", which becomes the name of the bus.
   */
  every?: number;
}

/**
 * Changes to a grid. An item changes the equipment that has its name. With a new name it adds equipment. The name "*"
 * changes everything in the list, such as the scaling of all loads, and "Heat pump *" everything with such a name. A number
 * can also change relative to what it is, so a scaling of "+20%" raises all loads by a fifth, even if each has a scaling of
 * its own. Generators and static generators are easy to mix up, so a change finds its item in either list. So it does for
 * loads and motors, and for transformers with two and three windings. "*" only gives everything a profile if nothing loses
 * another one by that.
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
/** What counts if a field is not set. A relative change of a number starts from it. */
const WHEN_UNSET: Readonly<Record<string, unknown>> = {
  inService: true, closed: true, scaling: 1, vmPu: 1, df: 1, parallel: 1, qMvar: 0, loadingPercent: 100,
  charging: "own solar",
};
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
    copy[list] = changeList(list, copy[list], given, { notes, problems, misplaced, listsFor, loads: () => copy.loads });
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
  /** The loads with the changes so far. */
  readonly loads: () => unknown;
}

function changeList(list: ListName, old: unknown, changes: unknown[], report: Report): unknown[] {
  const { notes, problems, misplaced, listsFor, loads } = report;
  const kind = KIND_OF[list];
  const items = Array.isArray(old) ? [...old] : [];
  const placeOf = new Map(items.map((item, i) => [isObject(item) ? readItem(item).name : undefined, i]));
  changes.forEach((given, i) => {
    const { every, ...change } = isObject(given) ? readItem(given) : {};
    const { name } = change;
    if (typeof name !== "string") {
      problems.push(`${list}[${i}] needs a name. An existing one changes that ${kind.toLowerCase()}, a new one adds it.`);
      return;
    }
    const label = labelOf(kind, i, name);
    const unknown = unknownFields(change, fieldsOf(list));
    const missing = missingFieldsOf(list, every === undefined ? change : { ...change, bus: "" });
    const isNew = name !== EVERYTHING && !placeOf.has(name) && every === undefined;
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
    const { name: _name, every: _every, ...fields } = given as Item;
    const entries = Object.entries(fields);
    const unclear = entries.find(([field, value]) => isNumberField(list, field) && isPercentWithoutSign(value));
    if (unclear !== undefined) {
      const [field, value] = unclear;
      const percent = numberInPercent(field, value);
      problems.push(percent === undefined
        ? `${label}: ${field} ${quoted(value)} is not clear. "+10%" means a tenth more than now, and "-10%" a tenth less.`
        : `${label}: ${field} must be a number, got ${quoted(value)}. It is in percent, so write ${percent}.`);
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
    if (every !== undefined) {
      const buses = busesWithLoad(list === "loads" ? items : loads());
      const problem = problemWithEvery(list, { ...change, every }, missing, buses);
      if (problem !== undefined) {
        problems.push(`${label}: ${problem}`);
        return;
      }
      const wanted = oneInSo(buses, every as number).map((bus) => ({ name: nameAt(bus, name), bus }));
      const added = wanted.filter((item) => !placeOf.has(item.name));
      const others = wanted.flatMap((item) => placeOf.get(item.name) ?? []);
      for (const item of added) placeOf.set(item.name, items.push({ ...change, ...item }) - 1);
      const where = `${added.length} of ${buses.length} buses with a load`;
      if (added.length > 0) notes.push(`${pluralOf(kind)} "${name}" added at ${where}${valuesIn(change)}.`);
      if (others.length > 0) applyTo(others, `${pluralOf(kind)} "${name}" that were there already (${others.length})`);
      return;
    }
    const place = placeOf.get(name);
    if (place !== undefined) {
      applyTo([place], label);
      return;
    }
    if (name === EVERYTHING) {
      const lost = problemWithProfiles(items, change.profile);
      if (items.length === 0) problems.push(`There is nothing in ${list} to change.`);
      else if (lost !== undefined) problems.push(`Every ${kind.toLowerCase()}: ${lost}`);
      else applyTo([...items.keys()], `Every ${kind.toLowerCase()} (${items.length})`);
      return;
    }
    const hasForm = name.includes("*") ? formOf(name) : undefined;
    const fitting = hasForm ? [...placeOf].flatMap(([other, at]) => (typeof other === "string" && hasForm.test(other) ? at : [])) : [];
    if (fitting.length > 0) {
      applyTo(fitting, `Every ${kind.toLowerCase()} "${name}" (${fitting.length})`);
      return;
    }
    if (missing.length > 0) {
      const hint = others.length > 0
        ? ` There is one in ${listed(others)}, so put this change there.`
        : `${closestNames(name, names)} To add ${hasForm ? "one at each bus with a load, give every: 1" : `a new one, give ${listed(missing)}`} as well.`;
      problems.push(`There is no ${kind.toLowerCase()} named "${name}".${hint}`);
      return;
    }
    placeOf.set(name, items.push(change) - 1);
    const similar = probablyMeant(name, names.filter((other) => !differsInNumber(name, other)));
    notes.push(`${label} added${valuesIn(change)}${similar === undefined ? "" : `, although there is "${similar}" already`}.`);
  });
  return items;
}

/** ' (bus "Mill", pMw 0.2)' */
function valuesIn({ name: _, ...fields }: Item): string {
  const values = Object.entries(fields).map(([field, value]) => `${field} ${quoted(value)}`);
  return values.length === 0 ? "" : ` (${values.join(", ")})`;
}

/** Fits all names of this form, in which "*" stands for anything. */
const formOf = (name: string): RegExp =>
  new RegExp(`^${name.split("*").map((part) => part.replace(/[^\w\s]/g, "\\$&")).join(".*")}$`, "s");
const nameAt = (bus: string, form: string): string => (form.includes("*") ? form.replace("*", () => bus) : `${form} ${bus}`);

/** Every second item if the number is 2, and two in five if it is 2.5. */
const oneInSo = <T>(items: readonly T[], every: number): T[] =>
  Array.from({ length: Math.ceil(items.length / every) }, (_, i) => items[Math.floor(i * every)]);

/** Every bus with a load in service, in the order of the loads. */
function busesWithLoad(loads: unknown): string[] {
  const inService = (Array.isArray(loads) ? loads : []).filter(isObject).map(readItem).filter((load) => load.inService !== false);
  return [...new Set(inService.flatMap(({ bus }) => (typeof bus === "string" ? bus : [])))];
}

/** Says what is wrong with a change that adds something at every second bus with a load. */
function problemWithEvery(
  list: ListName, { every, name, bus }: Item, missing: readonly string[], buses: readonly string[],
): string | undefined {
  if (!(typeof every === "number" && every >= 1 && Number.isFinite(every))) {
    return `every must be a number from 1 on, such as 2 for every second bus with a load, got ${quoted(every)}.`;
  }
  if (!fieldsOf(list).includes("bus") || list === "switches") return "every only works for what is at one bus, such as loads.";
  if (name === EVERYTHING) return 'every adds something new, so it needs a name such as "Heat pump *".';
  if (bus !== undefined) return "every chooses the buses, so leave bus out.";
  if (missing.length > 0) return `to add these, give ${listed(missing)} as well.`;
  return buses.length === 0 ? "every goes by the buses with a load, but the grid has no loads." : undefined;
}

/** The built-in roofs only differ in which way they face. Whoever gives all of them another one wants to compare just that. */
const IS_ROOF = /^solar( south| east| west)?$/;

/**
 * Says what would be lost if all of these got this profile. Whoever gives one to the homes of a village easily forgets that the
 * chargers have theirs already, and the result would look fine.
 */
function problemWithProfiles(items: readonly unknown[], wanted: unknown): string | undefined {
  if (typeof wanted !== "string") return undefined;
  const all = items.map((item) => (isObject(item) ? readItem(item) : {}));
  const hasAnother = ({ profile }: Item): boolean =>
    profile !== undefined && profile !== null && profile !== wanted && !(IS_ROOF.test(wanted) && IS_ROOF.test(String(profile)));
  const [others, rest] = [all.filter(hasAnother), all.filter((item) => !hasAnother(item))];
  const profiles = [...new Set(others.map(({ profile }) => quoted(profile)))];
  if (others.length === 0 || (rest.length === 0 && profiles.length === 1)) return undefined;
  const have = `${others.length} of ${all.length} have another profile already (${shortList(profiles)})`;
  const [names, otherNames] = [rest, others].map((some) => some.map(({ name }) => (typeof name === "string" ? name : undefined)));
  const name = nameForAll(names, otherNames);
  const instead = name === undefined ? "Give the names of the rest." : `"${name}" only changes the rest.`;
  return [
    `${have}, so it is not clear if they should get ${quoted(wanted)} too.`, ...(rest.length === 0 ? [] : [instead]),
    "To change all of them, set profile to null first.",
  ].join(" ");
}

/** "Bus 12" is another bus than "Bus 11", and not a slip. */
const differsInNumber = (name: string, other: string): boolean => name.replace(/\d+/g, "#") === other.replace(/\d+/g, "#");

/** A field that was given under a wrong name goes away when the change gives the right one. */
const withoutCorrected = (item: Item, change: Item, fields: readonly string[]): Item =>
  Object.fromEntries(
    Object.entries(item).filter(
      ([field]) => fields.includes(field) || change[probablyMeantField(field, fields) ?? ""] === undefined,
    ),
  );

const NO_DIFFERENCE = "already like that";

/** Whether two grids are the same, also if one of them says what counts anyway, such as scaling: 1. */
export function isSameGrid(a: GridInput, b: GridInput): boolean {
  const withoutUsual = (field: string, value: unknown): unknown => (value === null || value === WHEN_UNSET[field] ? undefined : value);
  return JSON.stringify(a, withoutUsual) === JSON.stringify(b, withoutUsual);
}

/** The notes of changeGrid about what really changed. A field that is set to what it is anyway has not. */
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
  const valueIn = (item: Item, field: string): unknown => item[field] ?? WHEN_UNSET[field];
  const inWords = (item: Item, field: string): string => {
    const value = typeof WHEN_UNSET[field] === "boolean" ? valueIn(item, field) : item[field];
    return value === undefined ? "unset" : JSON.stringify(value);
  };
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (field) => JSON.stringify(valueIn(before, field)) !== JSON.stringify(valueIn(after, field)),
  );
  if (fields.length === 0) return NO_DIFFERENCE;
  const hasType = change.stdType !== undefined;
  const isGone = (field: string): boolean => after[field] === undefined && (hasType || isReplaced(field, change));
  const isSetByType = (field: string): boolean => hasType && isGone(field) && valueByType(list, after.stdType, field) !== undefined;
  const text = fields
    .filter((field) => !isGone(field))
    .map((field) => `${field} ${inWords(before, field)} -> ${inWords(after, field)}`)
    .join(", ");
  const [set, unset] = [fields.filter(isSetByType), fields.filter((field) => isGone(field) && !isSetByType(field))];
  const effects = [set.length > 0 && `also sets ${listed(set)}`, unset.length > 0 && `unsets ${listed(unset)}`].filter(Boolean);
  return effects.length === 0 ? text : `${text}, which ${effects.join(" and ")}`;
}
