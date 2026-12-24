/** Real square matrix stored by columns. The entries of column j run from start[j] to start[j + 1]. */
export interface SparseMatrix {
  readonly size: number;
  readonly start: Int32Array;
  readonly row: Int32Array;
  readonly value: Float64Array;
}
