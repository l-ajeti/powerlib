import { shortList } from "../checks/findings.ts";
import type { GridInput } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import type { ListName } from "../network/grid-json.ts";

/** Where something comes from: its table and number in the file, such as line 12, and the name it has there, if any. */
export interface Origin {
  readonly table: string;
  readonly number: number;
  readonly name?: unknown;
}

interface Item {
  readonly origin: Origin;
  /** Tells apart what became of the same thing, such as the two ends of a DC line. */
  readonly suffix: string;
  readonly write: () => object;
}

/** Collects the equipment in a file and gives everything a name, because that is how powerlib refers to it. */
export class GridDraft {
  readonly #lists = new Map<ListName, Item[]>();
  readonly #names = new Map<string, string>();
  readonly #notes = new Map<string, Origin[]>();
  readonly #problems = new Map<string, Origin[]>();

  /** The input is written at the end, once everything has a name. */
  add(list: ListName, origin: Origin, write: () => object, suffix = ""): void {
    const items = this.#lists.get(list);
    if (items) items.push({ origin, suffix, write });
    else this.#lists.set(list, [{ origin, suffix, write }]);
  }

  /** The name that something got. Only for the functions that write the input. */
  nameOf(list: ListName, table: string, number: unknown): string {
    const name = this.#names.get(`${list} ${table} ${number}`);
    if (name === undefined) throw new NetworkError(`refers to ${table} ${number}, which is not in the file.`);
    return name;
  }

  /** Something to know before using the results. */
  note(origin: Origin, text: string): void {
    addTo(this.#notes, text, origin);
  }

  /** A reason why the grid cannot be calculated. */
  problem(origin: Origin, text: string): void {
    addTo(this.#problems, text, origin);
  }

  finish(): { lists: Pick<GridInput, ListName>; notes: string[] } {
    const examples = [...this.#lists].map(([list, items]) => this.#giveNames(list, items));
    const lists = [...this.#lists].map(([list, items]) => [list, items.flatMap((item) => this.#write(list, item))]);
    if (this.#problems.size > 0) throw new NetworkError(inWords(this.#problems));
    const example = examples.find((name) => name !== undefined);
    const numbers = `Equipment without a name of its own is called by its number in the file, such as "${example}".`;
    return {
      lists: { buses: [], externalGrids: [], ...Object.fromEntries(lists) },
      notes: [...inWords(this.#notes), ...(example === undefined ? [] : [numbers])],
    };
  }

  #write(list: ListName, { origin, suffix, write }: Item): object[] {
    try {
      return [{ name: this.nameOf(list, origin.table + suffix, origin.number), ...write() }];
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      this.problem(origin, error.message);
      return [];
    }
  }

  /** Returns an example of something that is called by its number, if there is any. */
  #giveNames(list: ListName, items: readonly Item[]): string | undefined {
    const wanted = items.map(({ origin, suffix }) => (clean(origin.name) || numbered(origin)) + suffix);
    const howMany = new Map<string, number>();
    for (const name of wanted) howMany.set(name, (howMany.get(name) ?? 0) + 1);
    const used = new Set<string>();
    let example: string | undefined;
    items.forEach(({ origin, suffix }, i) => {
      const own = clean(origin.name);
      let name = own || numbered(origin);
      if (own !== "" && howMany.get(wanted[i])! > 1) name += ` (${numbered(origin)})`;
      while (used.has(name + suffix)) name += ` (${numbered(origin)})`;
      if (name !== own) example ??= name;
      used.add(name + suffix);
      this.#names.set(`${list} ${origin.table}${suffix} ${origin.number}`, name + suffix);
    });
    return example;
  }
}

function addTo(groups: Map<string, Origin[]>, text: string, origin: Origin): void {
  const group = groups.get(text);
  if (group) group.push(origin);
  else groups.set(text, [origin]);
}

/** Says the same thing about several pieces of equipment only once. */
const inWords = (groups: Map<string, Origin[]>): string[] =>
  Array.from(groups, ([text, origins]) => {
    const labels = origins.map((origin) => {
      const name = clean(origin.name);
      return name === "" ? numbered(origin) : `${origin.table} "${name}"`;
    });
    return `${shortList(labels)}: ${text}`;
  });

const numbered = ({ table, number }: Origin): string => `${table} ${number}`;

/** A name on one line that is not too long, so that a file cannot fill a chat with text. */
export function clean(name: unknown): string {
  if (typeof name !== "string" && typeof name !== "number") return "";
  return [...String(name).replace(/[\s\p{C}]+/gu, " ").trim()].slice(0, 100).join("");
}
