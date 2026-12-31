import { createHash } from "node:crypto";
import type { GridInput, Profiles } from "powerlib";
import { ToolError } from "./tool.ts";

const MOST_GRIDS = 200;
/** Values over time take 8 bytes each, so this is about 400 MB. */
const MOST_VALUES = 50e6;

/** A grid, and the values over time from the same file. */
export interface Stored {
  readonly grid: GridInput;
  readonly profiles: readonly Profiles[];
}

/** Remembers grids, so that a model does not have to send the same one again for every variant. */
export class GridStore {
  readonly #grids = new Map<string, Stored>();
  readonly #digests = new WeakMap<readonly Profiles[], string>();

  /** The id follows from the content. So a grid never changes under its id, and chats that share a server stay apart. */
  keep(grid: GridInput, profiles: readonly Profiles[] = []): string {
    const content = profiles.length === 0 ? [JSON.stringify(grid)] : [JSON.stringify(grid), this.#digestOf(profiles)];
    const id = `grid-${hash(content).slice(0, 10)}`;
    this.#grids.delete(id);
    this.#grids.set(id, { grid, profiles });
    while (this.#grids.size > MOST_GRIDS || (this.#grids.size > 1 && this.#countValues() > MOST_VALUES)) {
      this.#grids.delete(this.#grids.keys().next().value!);
    }
    return id;
  }

  get(id: string): Stored {
    const stored = this.#grids.get(id);
    if (stored === undefined) {
      // Models sometimes send the name of the grid instead.
      const hint = /^grid-[0-9a-f]{10}$/.test(id)
        ? "Ids are forgotten when the server restarts, so send the grid or its file again."
        : "Use the gridId from the first line of an earlier answer.";
      throw new ToolError(`There is no "${id}". ${hint}`);
    }
    return stored;
  }

  /** Variants of a grid share the same values, so they only have to be read once. */
  #digestOf(profiles: readonly Profiles[]): string {
    const known = this.#digests.get(profiles);
    if (known !== undefined) return known;
    const parts = profiles.flatMap(({ values, reactive = {}, ...others }) => [
      JSON.stringify(others),
      ...[...Object.entries(values), ...Object.entries(reactive)].flatMap(([name, all]) => [name, Float64Array.from(all)]),
    ]);
    const digest = hash(parts);
    this.#digests.set(profiles, digest);
    return digest;
  }

  #countValues(): number {
    const sources = new Set([...this.#grids.values()].flatMap(({ profiles }) => profiles));
    const all = [...sources].flatMap(({ values, reactive = {} }) => [...Object.values(values), ...Object.values(reactive)]);
    return all.reduce((sum, { length }) => sum + length, 0);
  }
}

function hash(parts: ReadonlyArray<string | Float64Array>): string {
  const sum = createHash("sha256");
  for (const part of parts) sum.update(part);
  return sum.digest("hex");
}
