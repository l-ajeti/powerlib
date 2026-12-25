import { NetworkError } from "./errors.ts";
import { doesNotExist, labelOf, type Named } from "./names.ts";

/** All equipment of one kind. Loop over it, look one up by id or name, or change one. */
export class EquipmentTable<T extends Named, Input extends { name?: string | undefined }> implements Iterable<T> {
  readonly #kind: string;
  readonly #build: (id: number, input: Input, label: string) => T;
  readonly #items: T[] = [];
  readonly #idOfName = new Map<string, number>();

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

  /** Changes some fields and keeps the rest. */
  update(ref: T["id"] | string, changes: Partial<Input>): void {
    const item = this.get(ref);
    this.#store(item.id, { ...item, ...changes } as unknown as Input);
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.#items.values();
  }

  /** @internal */
  add(input: Input): T["id"] {
    const id = this.#items.length;
    this.#store(id, input);
    return id;
  }

  #find(ref: T["id"] | string): T | undefined {
    const id = typeof ref === "string" ? this.#idOfName.get(ref) : ref;
    return id === undefined ? undefined : this.#items[id];
  }

  #store(id: number, input: Input): void {
    const label = labelOf(this.#kind, id, input.name);
    const item = this.#build(id, input, label);
    if (item.name !== undefined && (this.#idOfName.get(item.name) ?? id) !== id) {
      throw new NetworkError(`${label}: another ${this.#kind.toLowerCase()} already has this name.`);
    }
    const oldName = this.#items[id]?.name;
    if (oldName !== undefined) this.#idOfName.delete(oldName);
    if (item.name !== undefined) this.#idOfName.set(item.name, id);
    this.#items[id] = item;
  }
}
