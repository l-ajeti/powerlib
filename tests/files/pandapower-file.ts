/** A row of one of pandapower's tables. Without an index, it gets the number of its place. */
export type Row = Record<string, unknown>;

function table(rows: readonly Row[]): object {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((column) => column !== "index");
  const content = {
    columns,
    index: rows.map(({ index }, i) => index ?? i),
    data: rows.map((row) => columns.map((column) => row[column] ?? null)),
  };
  return { _module: "pandas.core.frame", _class: "DataFrame", _object: JSON.stringify(content), orient: "split" };
}

/** What pandapower writes for a grid with these tables. */
export function pandapowerFile(tables: Record<string, readonly Row[]>, more: object = {}): string {
  const content = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, table(rows)]));
  const net = { ...content, f_hz: 50, version: "3.5.6", user_pf_options: {}, ...more };
  return JSON.stringify({ _module: "pandapower.auxiliary", _class: "pandapowerNet", _object: net });
}
