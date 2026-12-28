import { createHash } from "node:crypto";
import type { GridInput } from "powerlib";
import { ToolError } from "./tool.ts";

const MOST_GRIDS = 200;

/** Remembers grids, so that a model does not have to send the same one again for every variant. */
export class GridStore {
  readonly #grids = new Map<string, GridInput>();

  /** The id follows from the content. So a grid never changes under its id, and chats that share a server stay apart. */
  keep(grid: GridInput): string {
    const id = `grid-${createHash("sha256").update(JSON.stringify(grid)).digest("hex").slice(0, 10)}`;
    this.#grids.delete(id);
    this.#grids.set(id, grid);
    if (this.#grids.size > MOST_GRIDS) this.#grids.delete(this.#grids.keys().next().value!);
    return id;
  }

  get(id: string): GridInput {
    const grid = this.#grids.get(id);
    if (grid === undefined) {
      // Models sometimes send the name of the grid instead.
      const hint = /^grid-[0-9a-f]{10}$/.test(id)
        ? "Ids are forgotten when the server restarts, so send the grid or its file again."
        : "Use the gridId from the first line of an earlier answer.";
      throw new ToolError(`There is no "${id}". ${hint}`);
    }
    return grid;
  }
}
