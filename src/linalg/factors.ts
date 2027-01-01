import type { SparseMatrix } from "./sparse.ts";

/**
 * How small a diagonal entry can be next to the others in its column, before dividing by it gets too inaccurate. About ten of
 * sixteen digits are left then, which is plenty for iterations that work out their errors in another way.
 */
const SMALLEST_DIAGONAL = 1e-6;

/**
 * A sparse matrix as the product of a lower and an upper triangle, for solving with it many times.
 *
 * solveSparse finds out each time where the triangles have entries, and may exchange rows. This class never exchanges
 * them, so it only has to find out once. After the values of the matrix have changed, update calculates the triangles
 * again, several times faster than solveSparse. If that needs an exchange of rows, update gives up.
 */
export class Factors {
  /** The sign of the determinant of the top left part of the matrix, up to and including each column. */
  readonly signs: Int8Array;
  readonly #matrix: SparseMatrix;
  // Both triangles are stored by columns, without their diagonals. That of the lower one is all ones.
  readonly #lowerStart: Int32Array;
  readonly #lowerRow: Int32Array;
  readonly #lowerValue: Float64Array;
  readonly #upperStart: Int32Array;
  readonly #upperRow: Int32Array;
  readonly #upperValue: Float64Array;
  readonly #diagonal: Float64Array;
  readonly #current: Float64Array;

  /** Only looks at where the matrix has entries. Call update before the first solve. */
  constructor(matrix: SparseMatrix) {
    const { size, start, row } = matrix;
    this.#matrix = matrix;
    this.#lowerStart = new Int32Array(size + 1);
    this.#upperStart = new Int32Array(size + 1);
    const lowerRow: number[] = [];
    const upperRow: number[] = [];
    const visitedBy = new Int32Array(size).fill(-1);
    const path = new Int32Array(size);
    const next = new Int32Array(size);
    for (let j = 0; j < size; j++) {
      // An entry above the diagonal brings in the column with its number, and with it all entries below that. Following
      // them to the end before noting the column itself gives the columns from last to first.
      const above: number[] = [];
      for (let k = start[j]; k < start[j + 1]; k++) {
        if (visitedBy[row[k]] === j) continue;
        path[0] = row[k];
        for (let depth = 0; depth >= 0; ) {
          const i = path[depth];
          if (visitedBy[i] !== j) {
            visitedBy[i] = j;
            if (i >= j) {
              if (i > j) lowerRow.push(i);
              depth--;
              continue;
            }
            next[depth] = this.#lowerStart[i];
          }
          const end = this.#lowerStart[i + 1];
          let at = next[depth];
          while (at < end && visitedBy[lowerRow[at]] === j) at++;
          if (at < end) {
            next[depth] = at + 1;
            path[++depth] = lowerRow[at];
          } else {
            above.push(i);
            depth--;
          }
        }
      }
      for (let k = above.length - 1; k >= 0; k--) upperRow.push(above[k]);
      this.#lowerStart[j + 1] = lowerRow.length;
      this.#upperStart[j + 1] = upperRow.length;
    }
    this.#lowerRow = Int32Array.from(lowerRow);
    this.#upperRow = Int32Array.from(upperRow);
    this.#lowerValue = new Float64Array(lowerRow.length);
    this.#upperValue = new Float64Array(upperRow.length);
    this.#diagonal = new Float64Array(size);
    this.#current = new Float64Array(size);
    this.signs = new Int8Array(size);
  }

  /** Calculates the triangles for the present values of the matrix. Returns false if that cannot be done accurately. */
  update(): boolean {
    const { size, start, row, value } = this.#matrix;
    const [lowerStart, lowerRow, lowerValue] = [this.#lowerStart, this.#lowerRow, this.#lowerValue];
    const [upperStart, upperRow, upperValue] = [this.#upperStart, this.#upperRow, this.#upperValue];
    const current = this.#current;
    let sign = 1;
    for (let j = 0; j < size; j++) {
      for (let k = start[j]; k < start[j + 1]; k++) current[row[k]] += value[k];
      for (let k = upperStart[j]; k < upperStart[j + 1]; k++) {
        const column = upperRow[k];
        const factor = current[column];
        upperValue[k] = factor;
        current[column] = 0;
        if (factor === 0) continue;
        for (let at = lowerStart[column]; at < lowerStart[column + 1]; at++) current[lowerRow[at]] -= lowerValue[at] * factor;
      }

      const own = current[j];
      let largest = Math.abs(own);
      for (let at = lowerStart[j]; at < lowerStart[j + 1]; at++) largest = Math.max(largest, Math.abs(current[lowerRow[at]]));
      if (!(largest > 0 && largest < Infinity && Math.abs(own) >= SMALLEST_DIAGONAL * largest)) {
        current.fill(0);
        return false;
      }
      if (own < 0) sign = -sign;
      this.signs[j] = sign;
      this.#diagonal[j] = own;
      current[j] = 0;
      for (let at = lowerStart[j]; at < lowerStart[j + 1]; at++) {
        lowerValue[at] = current[lowerRow[at]] / own;
        current[lowerRow[at]] = 0;
      }
    }
    return true;
  }

  /** Solves matrix * x = rhs and writes x over the right side. */
  solve(rhs: Float64Array): void {
    const [lowerStart, lowerRow, lowerValue] = [this.#lowerStart, this.#lowerRow, this.#lowerValue];
    const [upperStart, upperRow, upperValue] = [this.#upperStart, this.#upperRow, this.#upperValue];
    const { size } = this.#matrix;
    for (let j = 0; j < size; j++) {
      const factor = rhs[j];
      if (factor === 0) continue;
      for (let at = lowerStart[j]; at < lowerStart[j + 1]; at++) rhs[lowerRow[at]] -= lowerValue[at] * factor;
    }
    for (let j = size - 1; j >= 0; j--) {
      const factor = (rhs[j] /= this.#diagonal[j]);
      if (factor === 0) continue;
      for (let k = upperStart[j]; k < upperStart[j + 1]; k++) rhs[upperRow[k]] -= upperValue[k] * factor;
    }
  }
}
