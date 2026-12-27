import type { SparseMatrix } from "./sparse.ts";

export interface LinearSolution {
  readonly x: Float64Array;
  /**
   * The sign of the determinant of the top left part of the matrix, up to and including each column. The last one belongs
   * to the whole matrix. 0 means unknown, because dividing by a row from further down gives another part.
   */
  readonly signs: Int8Array;
}

/**
 * Dividing by the diagonal entry keeps the most zeros, and every sign known. That is accurate enough as long as it is not
 * much smaller than the largest entry to choose from: 200,000 random systems were solved to within 4e-12.
 */
const SMALLEST_DIAGONAL = 0.01;

/**
 * Solves matrix * x = rhs. Returns undefined if there is no unique answer.
 *
 * This is Gaussian elimination, one column at a time, that only visits entries other than zero (Gilbert and Peierls,
 * 1988). It is fast if the unknowns are numbered in a good order, see eliminationOrder.
 */
export function solveSparse({ size, start, row, value }: SparseMatrix, rhs: Float64Array): LinearSolution | undefined {
  // Each column divides by one row, which moves to the same place as the column. So a row at an earlier place has been
  // used. Rows keep their number, and these two tables say where they are.
  const rowAt = Int32Array.from({ length: size }, (_, i) => i);
  const placeOf = rowAt.slice();
  const divisors = new Float64Array(size);
  // The matrix as the product of a lower and an upper triangle, both stored by columns, without their diagonals.
  const lowerStart = new Int32Array(size + 1);
  const lowerRow: number[] = [];
  const lowerValue: number[] = [];
  const upperStart = new Int32Array(size + 1);
  const upperColumn: number[] = [];
  const upperValue: number[] = [];

  const y = rhs.slice();
  const current = new Float64Array(size);
  const visitedBy = new Int32Array(size).fill(-1);
  const path = new Int32Array(size);
  const next = new Int32Array(size);
  const earlier = new Int32Array(size);
  const unused = new Int32Array(size);
  const signs = new Int8Array(size);
  let sign = 1;
  let lastRowUsed = -1;

  for (let j = 0; j < size; j++) {
    // Find the earlier columns that change this one. An entry in a row that has been used brings in the column that used
    // it, and with it all entries below. Following them to the end before noting the column itself gives the columns in
    // an order in which each comes before the ones that it changes, written from the back.
    let first = size;
    let unusedCount = 0;
    for (let k = start[j]; k < start[j + 1]; k++) {
      current[row[k]] += value[k];
      if (visitedBy[row[k]] === j) continue;
      path[0] = row[k];
      for (let depth = 0; depth >= 0; ) {
        const i = path[depth];
        const column = placeOf[i];
        if (visitedBy[i] !== j) {
          visitedBy[i] = j;
          if (column >= j) {
            unused[unusedCount++] = i;
            depth--;
            continue;
          }
          next[depth] = lowerStart[column];
        }
        const end = lowerStart[column + 1];
        let at = next[depth];
        while (at < end && visitedBy[lowerRow[at]] === j) at++;
        if (at < end) {
          next[depth] = at + 1;
          path[++depth] = lowerRow[at];
        } else {
          earlier[--first] = column;
          depth--;
        }
      }
    }

    // Subtract the right multiple of each of them.
    for (let k = first; k < size; k++) {
      const column = earlier[k];
      const factor = current[rowAt[column]];
      current[rowAt[column]] = 0;
      if (factor === 0) continue;
      upperColumn.push(column);
      upperValue.push(factor);
      for (let at = lowerStart[column]; at < lowerStart[column + 1]; at++) current[lowerRow[at]] -= lowerValue[at] * factor;
    }
    upperStart[j + 1] = upperColumn.length;

    // Choose the row to divide by.
    let best = -1;
    let largest = 0;
    for (let k = 0; k < unusedCount; k++) {
      const entry = Math.abs(current[unused[k]]);
      if (!(entry <= largest)) [best, largest] = [unused[k], entry];
    }
    if (best < 0 || !Number.isFinite(largest)) return undefined;
    if (placeOf[j] >= j && Math.abs(current[j]) >= SMALLEST_DIAGONAL * largest) best = j;
    const divisor = current[best];
    divisors[j] = divisor;
    const place = placeOf[best];
    [rowAt[place], rowAt[j]] = [rowAt[j], best];
    placeOf[rowAt[place]] = place;
    placeOf[best] = j;

    // The determinant is the product of the divisors, and every swap of two rows changes its sign.
    if (divisor < 0 !== (place !== j)) sign = -sign;
    lastRowUsed = Math.max(lastRowUsed, best);
    if (lastRowUsed === j) signs[j] = sign;

    for (let k = 0; k < unusedCount; k++) {
      const i = unused[k];
      if (i !== best && current[i] !== 0) {
        const factor = current[i] / divisor;
        lowerRow.push(i);
        lowerValue.push(factor);
        y[i] -= factor * y[best];
      }
      current[i] = 0;
    }
    lowerStart[j + 1] = lowerRow.length;
  }

  const x = new Float64Array(size);
  for (let j = size - 1; j >= 0; j--) {
    x[j] = y[rowAt[j]] / divisors[j];
    for (let at = upperStart[j]; at < upperStart[j + 1]; at++) y[rowAt[upperColumn[at]]] -= upperValue[at] * x[j];
  }
  return { x, signs };
}
