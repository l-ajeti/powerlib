import { NetworkError } from "./errors.ts";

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

/** What to say about each given field that does not exist. */
export const unknownFields = (input: object, fields: readonly string[]): string[] =>
  Object.entries(input)
    .filter(([field, value]) => value !== undefined && !fields.includes(field))
    .map(([field]) => {
      const meant = probablyMeant(field, fields);
      return `"${field}" is not a field here. ${meant ? `Did you mean "${meant}"?` : `The fields are ${listed(fields)}.`}`;
    });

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
