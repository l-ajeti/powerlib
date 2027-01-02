import { NetworkError } from "./errors.ts";

/** What a file with something else in it can put into a message is limited. */
const MOST_FIELDS = 10;
const LONGEST_VALUE = 100;

/** What everything with an id and an optional name has in common. */
export type Named = { readonly id: number; readonly name: string | undefined };

/** 'Line "Main street"' or, without a name, "Line 3". */
export const labelOf = (kind: string, id: number, name: string | undefined): string =>
  name === undefined ? `${kind} ${id}` : `${kind} "${name}"`;

/** 'a', 'a and b' or 'a, b and c'. */
export const listed = (words: readonly string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;

/** Returns a function that looks up an item by id or name, and explains what went wrong if there is none. */
export function lookupIn<T extends Named>(kind: string, items: readonly T[]): (ref: T["id"] | string) => T {
  let byName: Map<string | undefined, T> | undefined;
  const named = (name: string): T | undefined => {
    byName ??= new Map(items.map((item) => [item.name, item]));
    return byName.get(name);
  };
  return (ref) => {
    const item = typeof ref === "string" ? named(ref) : items[ref];
    if (item === undefined) throw new NetworkError(doesNotExist(kind, ref, items));
    return item;
  };
}

/** 'There is no bus named "Vilage". Closest names: "Village", "Mill".' */
export const doesNotExist = (kind: string, ref: unknown, items: Iterable<Named>): string =>
  typeof ref === "string"
    ? `There is no ${kind} named "${ref}".${closestNames(ref, namesOf(items))}`
    : `There is no ${kind} ${ref}.`;

export const namesOf = (items: Iterable<Named>): string[] =>
  Array.from(items, (item) => item.name).filter((name) => name !== undefined);

type NameOrNone = string | undefined;

/**
 * A name for changeGrid that stands for all of these and for none of the others, such as "Home *". Undefined if there is none,
 * because their names do not start alike, or one of them has no name.
 */
export function nameForAll(names: readonly NameOrNone[], others: readonly NameOrNone[]): string | undefined {
  const [first] = names;
  if (first === undefined || names.length === 1) return first;
  let length = first.length;
  for (const name of names) {
    if (name === undefined) return undefined;
    while (!name.startsWith(first.slice(0, length))) length--;
  }
  const start = first.slice(0, length);
  if (start !== "" && !others.some((other) => other?.startsWith(start))) return `${start}*`;
  return others.length === 0 ? "*" : undefined;
}

/** ' Closest names: "Village", "Mill".' or nothing when there are no names. */
export function closestNames(wanted: string, names: readonly string[]): string {
  const closest = byDistance(wanted, names).slice(0, 3);
  return closest.length === 0 ? "" : ` Closest names: ${closest.map(({ name }) => `"${name}"`).join(", ")}.`;
}

/** The one name that was probably meant, if there is one. */
export function probablyMeant(wanted: string, names: readonly string[]): string | undefined {
  const [first] = byDistance(wanted, names);
  return first !== undefined && first.distance <= Math.max(1, wanted.length / 3) ? first.name : undefined;
}

/** A limit on feed-in goes by many names, and often comes in kW. In pandapower, max_p_mw is the most that something can make. */
const LIMIT = "maxFeedInPercent";
const [IS_LIMIT, IS_HIGHEST_POWER] = [/feed.?in|export|curtail|inject/i, /^(max.?p.?[mk]?w|p.?max)/i];

/** The field that was probably meant by one that does not exist. */
export const probablyMeantField = (field: string, fields: readonly string[]): string | undefined =>
  fields.includes(LIMIT) && (IS_LIMIT.test(field) || IS_HIGHEST_POWER.test(field)) ? LIMIT : probablyMeant(field, fields);

/** What to use instead of a field that does not exist, if that is clear. */
export function hintFor(field: string, fields: readonly string[]): string | undefined {
  const meant = probablyMeantField(field, fields);
  if (meant === LIMIT) return `Did you mean "${LIMIT}"? That is the most that may reach the grid, in percent of pMw, such as 60.`;
  if (IS_LIMIT.test(field)) return `A limit on feed-in belongs to staticGenerators, as ${LIMIT}.`;
  return meant === undefined ? undefined : `Did you mean "${meant}"?`;
}

/** What to say about given fields that do not exist. */
export function unknownFields(input: object, fields: readonly string[]): string[] {
  const unknown = Object.keys(input).filter((field) => input[field as keyof object] !== undefined && !fields.includes(field));
  const [similar, others]: [string[], string[]] = [[], []];
  for (const field of unknown.slice(0, MOST_FIELDS)) {
    const hint = hintFor(field, fields);
    if (hint === undefined) others.push(`"${field}"`);
    else similar.push(`"${field}" is not a field here. ${hint}`);
  }
  if (unknown.length > MOST_FIELDS) others.push(`${unknown.length - MOST_FIELDS} more`);
  if (others.length === 0) return similar;
  const are = others.length === 1 ? "is not a field" : "are not fields";
  return [...similar, `${listed(others)} ${are} here. The fields are ${listed(fields)}.`];
}

/** A value for a message. A long one is cut. */
export function quoted(value: unknown): string {
  const text = typeof value === "number" ? String(value) : (JSON.stringify(value) ?? String(value));
  return text.length > LONGEST_VALUE ? `${text.slice(0, LONGEST_VALUE)}...` : text;
}

/** The number in "60%", which is what to write into a field that is in percent. Undefined for anything else. */
export function numberInPercent(field: string, value: unknown): number | undefined {
  const text = typeof value === "string" && field.endsWith("Percent") ? /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(value)?.[1] : undefined;
  return text === undefined ? undefined : Number(text);
}

function byDistance(wanted: string, names: readonly string[]): Array<{ name: string; distance: number }> {
  // Capitals, spaces and underscores make no difference, so length_km finds lengthKm.
  const simple = (name: string): string => name.toLowerCase().replace(/[\s_-]/g, "");
  return names
    .map((name) => ({ name, distance: distance(simple(wanted), simple(name)) }))
    .sort((a, b) => a.distance - b.distance);
}

/** How many letters to change, add or remove to turn one name into the other. A name inside the other counts as close. */
function distance(a: string, b: string): number {
  if (a.length > 0 && b.length > 0 && (a.includes(b) || b.includes(a))) return a === b ? 0 : 1;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length];
}
