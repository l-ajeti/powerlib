import { changeGrid, type GridInput, Network, type Profiles } from "powerlib";
import type { GridStore } from "./grid-store.ts";
import { readChanges, readStart } from "./read-arguments.ts";
import { correctable } from "./tool.ts";

/** A grid with the changes made to it. The store remembers it, so that the next question only has to say what is new. */
export interface KeptGrid {
  readonly grid: GridInput;
  /** Values over time from the file of the grid. */
  readonly profiles: readonly Profiles[];
  readonly id: string;
  /** Says what is in the file, and what the changes did. */
  readonly done: readonly string[];
  /** Its id for a message, and that of the grid without the changes. */
  readonly ids: string;
}

/** Reads the arguments that all tools for calculations share. */
export function keepGrid(store: GridStore, { changes, ...ways }: Record<string, unknown>): KeptGrid {
  const { start, profiles, about } = readStart(store, ways);
  const startId = store.keep(start, profiles);
  const { grid, notes } = correctable(
    () => changeGrid(start, readChanges(changes)),
    (mistakes) =>
      [...about, "Nothing was calculated, because of mistakes in changes:", mistakes, `The grid is still ${startId}.`].join("\n"),
  );
  const id = store.keep(grid, profiles);
  const done = [...about, ...(notes.length === 0 ? [] : ["Changes:", ...notes.map((note) => `- ${note}`)])];
  const ids = id === startId ? id : `${id} with these changes, and as ${startId} without them`;
  return { grid, profiles, id, done, ids };
}

/** What a model hears about a grid that cannot be calculated: why that is, and how to go on. */
export interface Refusal {
  readonly because: string;
  readonly advice: string;
}
export const CORRECT_IT: Refusal = { because: "mistakes in the grid", advice: "Send only the corrections, as changes to it." };

/** Does something with the grid, and explains it if that is not possible. */
export function calculate<Result>(
  { grid, done, ids }: KeptGrid, action: (network: Network) => Result, refuse = (_mistakes: string): Refusal => CORRECT_IT,
): { network: Network; result: Result } {
  return correctable(
    () => {
      const network = Network.fromJSON(grid);
      return { network, result: action(network) };
    },
    (mistakes) => {
      const { because, advice } = refuse(mistakes);
      return [...done, `Nothing was calculated, because of ${because}:`, mistakes, `The grid is kept as ${ids}. ${advice}`].join("\n");
    },
  );
}
