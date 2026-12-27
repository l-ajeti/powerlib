import type { SparseMatrix } from "../../src/linalg/sparse.ts";

/** Gaussian elimination on the full table of numbers, which is slow but simple. It is here to check solveSparse. */
export function solveDense(
  matrix: SparseMatrix, rhs: Float64Array,
): { x: Float64Array; /** The sign of the determinant. */ sign: number } | undefined {
  const n = matrix.size;
  const a = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let k = matrix.start[j]; k < matrix.start[j + 1]; k++) a[matrix.row[k] * n + j] += matrix.value[k];
  }
  const x = rhs.slice();
  let sign = 1;
  for (let j = 0; j < n; j++) {
    let pivot = j;
    for (let i = j + 1; i < n; i++) if (Math.abs(a[i * n + j]) > Math.abs(a[pivot * n + j])) pivot = i;
    const top = a[pivot * n + j];
    if (top === 0 || !Number.isFinite(top)) return undefined;
    // The determinant is the product of the pivots, and every swap of two rows changes its sign.
    if (top < 0 !== (pivot !== j)) sign = -sign;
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
  return { x, sign };
}
