import { gridSchema } from "powerlib";
import { ToolError } from "./tool.ts";

type Item = Record<string, unknown>;
type Table = { readonly columns: readonly string[]; readonly rows: ReadonlyArray<readonly unknown[]> };

/** Shown to the model, so that it knows the form. */
export const EXAMPLE = '{"columns": ["name", "vnKv"], "rows": [["A", 20], ["B", 20]]}';
const MOST_ROWS = 5;

/** The opposite of withoutTables, with six digits for each number. */
export function toTables(grid: object): Item {
  const filled = Object.entries(grid).filter(([, value]) => !Array.isArray(value) || value.length > 0);
  return Object.fromEntries(filled.map(([list, value]) => [list, Array.isArray(value) ? tableOf(value) : value]));
}

export function tableOf(items: readonly Item[]): Table {
  const columns = [...new Set(items.flatMap((item) => Object.keys(item)))];
  return { columns, rows: items.map((item) => columns.map((column) => shorter(item[column]))) };
}

/** Converted values can have 17 digits, which would be most of a table. */
export const shorter = (value: unknown): unknown =>
  typeof value === "number" ? Number(value.toPrecision(6)) : (value ?? null);

/** Turns the tables in a grid into lists. A long list takes a model more than twice as much typing as a table. */
export function withoutTables(grid: Item): Item {
  const problems: string[] = [];
  const lists = Object.entries(grid).map(([list, value]) => {
    const isTable = typeof value === "object" && value !== null && !Array.isArray(value);
    return [list, isTable ? itemsOf(list, value as Item, problems) : value];
  });
  if (problems.length > 0) throw new ToolError(["Nothing was calculated, because of mistakes in tables:", ...problems].join("\n"));
  return Object.fromEntries(lists);
}

function itemsOf(list: string, { columns, rows }: Item, problems: string[]): Item[] {
  if (!Array.isArray(columns) || !Array.isArray(rows)) {
    problems.push(`- ${list} needs columns and rows, such as ${EXAMPLE}.`);
    return [];
  }
  const { items } = (gridSchema.properties as Record<string, { items?: { properties: object } }>)[list] ?? {};
  const fields = Object.keys(items?.properties ?? {});
  // What is wrong with a whole column is only said once. An unknown list gets its message from powerlib.
  const unknown = fields.length === 0 ? [] : columns.filter((column) => !fields.includes(column));
  if (unknown.length > 0) {
    problems.push(`- ${list} cannot have the columns ${unknown.map(String).join(", ")}. Its fields are ${fields.join(", ")}.`);
  }
  // A value that is left out in the middle of a row would move all others to a wrong column.
  const wrong = rows.flatMap((row, i) => {
    if (!Array.isArray(row)) return [`row ${i + 1} is not a list`];
    return row.length === columns.length ? [] : [`row ${i + 1} (${JSON.stringify(row[0])}) has ${row.length}`];
  });
  if (wrong.length > 0) {
    const more = wrong.length > MOST_ROWS ? ` and ${wrong.length - MOST_ROWS} more` : "";
    const which = wrong.slice(0, MOST_ROWS).join(", ") + more;
    problems.push(`- Each row in ${list} needs ${columns.length} values, one for each column, or null. But ${which}.`);
    return [];
  }
  return rows.map((row: unknown[]) =>
    Object.fromEntries(columns.map((column, i) => [column, row[i]]).filter(([, value]) => value !== null)),
  );
}
