import { NetworkError } from "./errors.ts";

/** What everything with an id and an optional name has in common. */
export type Named = { readonly id: number; readonly name: string | undefined };

/** 'Line "Main street"' or, without a name, "Line 3". */
export const labelOf = (kind: string, id: number, name: string | undefined): string =>
  name === undefined ? `${kind} ${id}` : `${kind} "${name}"`;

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
  typeof ref === "string" ? `There is no ${kind} named "${ref}".${closestNames(ref, items)}` : `There is no ${kind} ${ref}.`;

/** ' Closest names: "Village", "Mill".' or nothing when no item has a name. */
export function closestNames(wanted: string, items: Iterable<Named>): string {
  const names = Array.from(items, (item) => item.name).filter((name) => name !== undefined);
  if (names.length === 0) return "";
  const byDistance = names.map((name) => ({ name, distance: distance(wanted.toLowerCase(), name.toLowerCase()) }));
  byDistance.sort((a, b) => a.distance - b.distance);
  return ` Closest names: ${byDistance.slice(0, 3).map(({ name }) => `"${name}"`).join(", ")}.`;
}

/** How many letters to change, add or remove to turn one name into the other. A name inside the other counts as close. */
function distance(a: string, b: string): number {
  if (a.length > 0 && (a.includes(b) || b.includes(a))) return a === b ? 0 : 1;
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
