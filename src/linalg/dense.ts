import type { SparseMatrix } from "./sparse.ts";

export interface LinearSolution {
  readonly x: Float64Array;
  /** Whether the determinant of the matrix is above zero. */
  readonly positive: boolean;
}

/** Solves matrix * x = rhs by Gaussian elimination with row pivoting. Returns undefined if there is no unique answer. */
export function solveDense(matrix: SparseMatrix, rhs: Float64Array): LinearSolution | undefined {
  const n = matrix.size;
  const a = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let k = matrix.start[j]; k < matrix.start[j + 1]; k++) a[matrix.row[k] * n + j] += matrix.value[k];
  }
  const x = rhs.slice();
  let positive = true;
  for (let j = 0; j < n; j++) {
    let pivot = j;
    for (let i = j + 1; i < n; i++) if (Math.abs(a[i * n + j]) > Math.abs(a[pivot * n + j])) pivot = i;
    const top = a[pivot * n + j];
    if (top === 0 || !Number.isFinite(top)) return undefined;
    // The determinant is the product of the pivots, and every swap of two rows changes its sign.
    if (top < 0 !== (pivot !== j)) positive = !positive;
    if (pivot !== j) {
      for (let k = j; k < n; k++) [a[j * n + k], a[pivot * n + k]] = [a[pivot * n + k], a[j * n + k]];
      [x[j], x[pivot]] = [x[pivot], x[j]];
    }
    for (let i = j + 1; i < n; i++) {
      const factor = a[i * n + j] / top;
      if (factor === 0) continue;
      for (let k = j + 1; k < n; k++) a[i * n + k] -= factor * a[j * n + k];
      x[i] -= factor * x[j];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) x[i] -= a[i * n + k] * x[k];
    x[i] /= a[i * n + i];
  }
  return { x, positive };
}
