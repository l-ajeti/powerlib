import { NetworkError } from "./errors.ts";
import { doesNotExist, labelOf, type Named } from "./names.ts";
import { lineTypes, threeWindingTransformerTypes, transformerTypes } from "./standard-types.ts";

/** All equipment of one kind. Loop over it, look one up by id or name, or change one. */
export class EquipmentTable<T extends Named, Input extends { name?: string | undefined }> implements Iterable<T> {
  readonly #kind: string;
  readonly #build: (id: number, input: Input, label: string) => T;
  #items: T[] = [];
  /** What was given for each item, with ids in place of the names of other equipment. */
  #inputs: Input[] = [];
  #idOfName = new Map<string, number>();
  /** Whether another table uses these too. Then this one needs its own before anything changes. */
  #isShared = false;

  /** @internal */
  constructor(kind: string, build: (id: number, input: Input, label: string) => T) {
    this.#kind = kind;
    this.#build = build;
  }

  get size(): number {
    return this.#items.length;
  }

  has(ref: T["id"] | string): boolean {
    return this.#find(ref) !== undefined;
  }

  get(ref: T["id"] | string): T {
    const item = this.#find(ref);
    if (item === undefined) throw new NetworkError(doesNotExist(this.#kind.toLowerCase(), ref, this.#items));
    return item;
  }

  /** Changes some fields and keeps the rest. A new stdType replaces all values that depend on the type. */
  update(ref: T["id"] | string, changes: Partial<Input>): void {
    const { id } = this.get(ref);
    this.#store(id, withChanges(this.#inputs[id], changes));
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.#items.values();
  }

  /** The place names an item that has no name, in case something is wrong with it. @internal */
  add(input: Input, place?: string): T["id"] {
    const id = this.size;
    this.#store(id, input, place);
    return id;
  }

  /** @internal */
  get inputs(): readonly Input[] {
    return this.#inputs;
  }

  /** Replaces everything in this table with what is in another one. Both can change on their own after that. @internal */
  copyFrom(other: EquipmentTable<T, Input>): void {
    this.#items = other.#items;
    this.#inputs = other.#inputs;
    this.#idOfName = other.#idOfName;
    this.#isShared = other.#isShared = true;
  }

  #find(ref: T["id"] | string): T | undefined {
    const id = typeof ref === "string" ? this.#idOfName.get(ref) : ref;
    return id === undefined ? undefined : this.#items[id];
  }

  #store(id: number, input: Input, place = labelOf(this.#kind, id, undefined)): void {
    const label = input.name === undefined ? place : labelOf(this.#kind, id, input.name);
    const item = this.#build(id, input, label);
    if (item.name !== undefined && (this.#idOfName.get(item.name) ?? id) !== id) {
      throw new NetworkError(`${label}: another ${this.#kind.toLowerCase()} already has this name.`);
    }
    if (this.#isShared) {
      this.#items = this.#items.slice();
      this.#inputs = this.#inputs.slice();
      this.#idOfName = new Map(this.#idOfName);
      this.#isShared = false;
    }
    const oldName = this.#items[id]?.name;
    if (oldName !== undefined) this.#idOfName.delete(oldName);
    if (item.name !== undefined) this.#idOfName.set(item.name, id);
    this.#items[id] = item;
    this.#inputs[id] = withIds(input, item);
  }
}

/** Values that are different for each type. Standard types do not have those for currents to earth. */
const BELONGS_TO_TYPE = new Set([
  ...[lineTypes, transformerTypes, threeWindingTransformerTypes].flatMap((types) => Object.values(types).flatMap(Object.keys)),
  "r0OhmPerKm", "x0OhmPerKm", "c0NfPerKm", "vk0Percent", "vkr0Percent", "mag0Percent", "mag0Rx", "si0HvPartial",
  ...["Hv", "Mv", "Lv"].flatMap((side) => [`vk0${side}Percent`, `vkr0${side}Percent`]),
]);
// A grid needs the same star points, whatever size its transformers have.
BELONGS_TO_TYPE.delete("vectorGroup");

/** Two ways to say how thick the neutral of a line is, each with the other one. */
const SAYS_THE_SAME: Readonly<Record<string, string>> = { neutralPercent: "r0OhmPerKm", r0OhmPerKm: "neutralPercent" };
/** Whether the changes have a new value that takes the place of this field. */
export function isReplaced(field: string, changes: object): boolean {
  const value = (changes as Record<string, unknown>)[SAYS_THE_SAME[field]];
  return value !== undefined && value !== null;
}

/** Values that are given come before those of the type, so the old ones have to go, or a new type would change nothing. */
export function withChanges<Input extends object>(input: Input, changes: Partial<Input>): Input {
  const [before, after] = [input, changes].map((item) => (item as { stdType?: unknown }).stdType);
  const isNewType = after !== undefined && after !== before;
  const kept = Object.entries(input).filter(([field]) => !(isNewType && BELONGS_TO_TYPE.has(field)) && !isReplaced(field, changes));
  return { ...Object.fromEntries(kept), ...changes } as Input;
}

/**
 * Keeps the ids of buses and other equipment instead of their names, because they can be renamed later. Lists are copies
 * too, because whoever has given one can still change it.
 */
function withIds<Input extends object>(input: Input, item: object): Input {
  const built = item as Record<string, unknown>;
  const entries = Object.entries(input)
    .filter(([, value]) => value !== undefined)
    .map(([field, value]) => [field, typeof built[field] === "number" || Array.isArray(value) ? built[field] : value]);
  return Object.fromEntries(entries) as Input;
}
