import type { SparseMatrix } from "./sparse.ts";

/** Solves matrix * x = rhs by Gaussian elimination with row pivoting. Returns undefined if there is no unique answer. */
export function solveDense(matrix: SparseMatrix, rhs: Float64Array): Float64Array | undefined {
  const n = matrix.size;
  const a = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let k = matrix.start[j]; k < matrix.start[j + 1]; k++) a[matrix.row[k] * n + j] += matrix.value[k];
  }
  const x = rhs.slice();
  for (let j = 0; j < n; j++) {
    let pivot = j;
    for (let i = j + 1; i < n; i++) if (Math.abs(a[i * n + j]) > Math.abs(a[pivot * n + j])) pivot = i;
    const top = a[pivot * n + j];
    if (top === 0 || !Number.isFinite(top)) return undefined;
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
  return x;
}
