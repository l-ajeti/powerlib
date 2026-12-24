import { NetworkError } from "./errors.ts";

type Item = { readonly id: number; readonly name: string | undefined };

/** "Line 3" or, when it has a name, 'Line 3 ("Main street")'. */
export const labelOf = (kind: string, id: number, name: string | undefined): string =>
  name === undefined ? `${kind} ${id}` : `${kind} ${id} ("${name}")`;

/** All equipment of one kind. Loop over it, look one up, or change one. */
export class EquipmentTable<T extends Item, Input extends { name?: string | undefined }> implements Iterable<T> {
  readonly #kind: string;
  readonly #build: (id: number, input: Input, label: string) => T;
  readonly #items: T[] = [];

  /** @internal */
  constructor(kind: string, build: (id: number, input: Input, label: string) => T) {
    this.#kind = kind;
    this.#build = build;
  }

  get size(): number {
    return this.#items.length;
  }

  has(id: T["id"]): boolean {
    return this.#items[id] !== undefined;
  }

  get(id: T["id"]): T {
    const item = this.#items[id];
    if (item === undefined) throw new NetworkError(`${this.#kind} ${id} does not exist.`);
    return item;
  }

  /** Changes some fields and keeps the rest. */
  update(id: T["id"], changes: Partial<Input>): void {
    const input = { ...this.get(id), ...changes } as unknown as Input;
    this.#items[id] = this.#build(id, input, labelOf(this.#kind, id, input.name));
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.#items.values();
  }

  /** @internal */
  add(input: Input): T["id"] {
    const id = this.#items.length;
    this.#items.push(this.#build(id, input, labelOf(this.#kind, id, input.name)));
    return id;
  }
}
