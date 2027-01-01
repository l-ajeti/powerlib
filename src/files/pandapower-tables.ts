import { NetworkError } from "../network/errors.ts";
import { isObject } from "../network/grid-json.ts";
import { parseJson } from "./parse-json.ts";

/** A row of a table, with its number. Values that are missing in the file are undefined. */
export type Row = { readonly index: number } & Readonly<Record<string, unknown>>;

interface Table {
  readonly columns: ReadonlySet<unknown>;
  readonly rows: readonly Row[];
}

/** The tables in a pandapower file, such as "line". */
export class Tables {
  readonly #net: Record<string, unknown>;
  readonly #known = new Map<string, Table>();

  constructor(net: Record<string, unknown>) {
    this.#net = net;
  }

  get names(): string[] {
    return Object.keys(this.#net).filter((name) => isTable(this.#net[name]));
  }

  rows(name: string): readonly Row[] {
    return this.#read(name).rows;
  }

  hasColumn(name: string, column: string): boolean {
    return this.#read(name).columns.has(column);
  }

  /** What the file says about a standard type, such as one of the table "line". Nothing if it has none of that name. */
  standardType(table: string, name: unknown): Readonly<Record<string, unknown>> {
    const types = isObject(this.#net.std_types) ? this.#net.std_types[table] : undefined;
    const type = isObject(types) && Object.hasOwn(types, String(name)) ? types[String(name)] : undefined;
    return isObject(type) ? Object.fromEntries(Object.entries(type).filter(([, value]) => !isMissing(value))) : {};
  }

  #read(name: string): Table {
    const known = this.#known.get(name);
    if (known) return known;
    const value = this.#net[name];
    const table = isTable(value) ? readTable(name, contentOf(value)) : { columns: new Set(), rows: [] };
    this.#known.set(name, table);
    return table;
  }
}

export const isTable = (value: unknown): value is Record<string, unknown> => isObject(value) && value._class === "DataFrame";

/** What an object in the file holds. Some of it is JSON inside of text. */
export function contentOf({ _object: content }: Record<string, unknown>): Record<string, unknown> {
  const data = typeof content === "string" ? parseJson(content) : content;
  return isObject(data) ? data : {};
}

function readTable(name: string, { columns, index, data }: Record<string, unknown>): Table {
  if (!Array.isArray(columns) || !Array.isArray(index) || !Array.isArray(data)) {
    throw new NetworkError(`The table ${name} in the file has a layout that powerlib does not know.`);
  }
  const rows = data.map((values: unknown[], i) => {
    const row: Record<string, unknown> = {};
    columns.forEach((column, j) => {
      if (!isMissing(values[j])) row[column] = values[j];
    });
    return { ...row, index: Number(index[i]) };
  });
  return { columns: new Set(columns), rows };
}

/** pandapower turns some missing values into text. */
const isMissing = (value: unknown): boolean => value === null || value === undefined || value === "nan" || value === "None";

/** powerlib uses pandapower's names in its own spelling, such as vnHvKv for vn_hv_kv. */
export const camel = (column: string): string => column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());

/** A value to calculate with. Anything that is no number becomes NaN, which powerlib refuses later. */
export const numberIn = (value: unknown, otherwise = NaN): number => (value === undefined ? otherwise : Number(value));

/** How much energy a storage can hold and give back in MWh. Undefined if the file does not say it, because pandapower can do without. */
export function capacityIn({ max_e_mwh: most, min_e_mwh: least }: Row): number | undefined {
  const mwh = numberIn(most) - numberIn(least, 0);
  return mwh > 0 ? mwh : undefined;
}
