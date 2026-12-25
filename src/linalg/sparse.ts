/** Real square matrix stored by columns. The entries of column j run from start[j] to start[j + 1]. */
export interface SparseMatrix {
  readonly size: number;
  readonly start: Int32Array;
  readonly row: Int32Array;
  readonly value: Float64Array;
}

/** Builds a matrix from its entries, in any order. Entries at the same place add up. */
export function fromEntries(
  size: number,
  entries: ReadonlyArray<readonly [row: number, column: number, value: number]>,
): SparseMatrix {
  const start = new Int32Array(size + 1);
  for (const [, j] of entries) start[j + 1]++;
  for (let j = 0; j < size; j++) start[j + 1] += start[j];
  const next = start.slice(0, size);
  const row = new Int32Array(entries.length);
  const value = new Float64Array(entries.length);
  for (const [i, j, entry] of entries) {
    row[next[j]] = i;
    value[next[j]++] = entry;
  }
  return { size, start, row, value };
}
