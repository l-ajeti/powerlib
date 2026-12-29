/** A list of complex numbers. */
export interface ComplexList {
  readonly re: Float64Array;
  readonly im: Float64Array;
}

/** A symmetric complex matrix stored by rows, such as an admittance matrix without phase shifts. */
export interface SymmetricMatrix {
  readonly size: number;
  /** The entries of row i run from start[i] to start[i + 1]. */
  readonly start: Int32Array;
  readonly column: Int32Array;
  readonly g: Float64Array;
  readonly b: Float64Array;
}

/** Entries of one column below the diagonal, from top to bottom. */
interface Column {
  readonly row: number[];
  readonly re: number[];
  readonly im: number[];
}

/** A symmetric matrix as the product L * D * L^T. */
export interface Factors {
  /** Row i of the factors belongs to row order[i] of the matrix. */
  readonly order: Int32Array;
  /** L is a lower triangle with ones on its diagonal, which are not stored. */
  readonly lower: readonly Column[];
  /** D only has entries on its diagonal. This is 1 / D. */
  readonly inverseD: ComplexList;
}

/**
 * Where impedances cancel out, there can be nothing to divide by. A tiny number in its place still gives about eight
 * correct digits.
 */
const SMALLEST_DIVISOR = 1e-8;

/**
 * Splits a symmetric matrix into its factors, one row at a time. This never swaps rows, which matrices of grids do not
 * need. It is fast if the rows are in a good order, see eliminationOrder.
 */
export function factoriseSymmetric({ size, start, column, g, b }: SymmetricMatrix, order: Int32Array): Factors {
  const place = new Int32Array(size);
  order.forEach((row, i) => (place[row] = i));
  const lower = Array.from({ length: size }, (): Column => ({ row: [], re: [], im: [] }));
  const inverseD = { re: new Float64Array(size), im: new Float64Array(size) };

  const re = new Float64Array(size);
  const im = new Float64Array(size);
  // The first row below its diagonal in which a column of L has an entry. If row i has one in this column, it also has
  // one in the column of that first row, and so on.
  const next = new Int32Array(size).fill(-1);
  const visitedBy = new Int32Array(size).fill(-1);
  const path = new Int32Array(size);
  const columns = new Int32Array(size);

  for (let i = 0; i < size; i++) {
    // Find the columns in which row i of L has entries, in an order in which each comes before those that it changes.
    let first = size;
    let largest = 0;
    visitedBy[i] = i;
    for (let at = start[order[i]]; at < start[order[i] + 1]; at++) {
      largest = Math.max(largest, Math.abs(g[at]) + Math.abs(b[at]));
      const j = place[column[at]];
      if (j > i) continue;
      re[j] += g[at];
      im[j] += b[at];
      let steps = 0;
      for (let k = j; visitedBy[k] !== i; k = next[k]) {
        visitedBy[k] = i;
        path[steps++] = k;
        if (next[k] < 0) next[k] = i;
      }
      while (steps > 0) columns[--first] = path[--steps];
    }

    let dRe = re[i];
    let dIm = im[i];
    re[i] = im[i] = 0;
    for (; first < size; first++) {
      const j = columns[first];
      const yRe = re[j];
      const yIm = im[j];
      re[j] = im[j] = 0;
      const { row, re: lRe, im: lIm } = lower[j];
      for (let at = 0; at < row.length; at++) {
        re[row[at]] -= lRe[at] * yRe - lIm[at] * yIm;
        im[row[at]] -= lRe[at] * yIm + lIm[at] * yRe;
      }
      const entryRe = yRe * inverseD.re[j] - yIm * inverseD.im[j];
      const entryIm = yRe * inverseD.im[j] + yIm * inverseD.re[j];
      dRe -= entryRe * yRe - entryIm * yIm;
      dIm -= entryRe * yIm + entryIm * yRe;
      row.push(i);
      lRe.push(entryRe);
      lIm.push(entryIm);
    }

    if (Math.abs(dRe) + Math.abs(dIm) < SMALLEST_DIVISOR * largest) dRe = SMALLEST_DIVISOR * largest;
    const square = dRe * dRe + dIm * dIm;
    inverseD.re[i] = dRe / square;
    inverseD.im[i] = -dIm / square;
  }
  return { order, lower, inverseD };
}

/** One column of the inverse matrix, which is also a row of it. */
export function inverseColumn({ order, lower, inverseD }: Factors, column: number): ComplexList {
  const size = order.length;
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const first = order.indexOf(column);
  re[first] = 1;
  for (let j = first; j < size; j++) {
    const ownRe = re[j];
    const ownIm = im[j];
    if (ownRe === 0 && ownIm === 0) continue;
    const { row, re: lRe, im: lIm } = lower[j];
    for (let at = 0; at < row.length; at++) {
      re[row[at]] -= lRe[at] * ownRe - lIm[at] * ownIm;
      im[row[at]] -= lRe[at] * ownIm + lIm[at] * ownRe;
    }
    re[j] = ownRe * inverseD.re[j] - ownIm * inverseD.im[j];
    im[j] = ownRe * inverseD.im[j] + ownIm * inverseD.re[j];
  }

  const result = { re: new Float64Array(size), im: new Float64Array(size) };
  for (let j = size - 1; j >= 0; j--) {
    const { row, re: lRe, im: lIm } = lower[j];
    for (let at = 0; at < row.length; at++) {
      const i = row[at];
      re[j] -= lRe[at] * re[i] - lIm[at] * im[i];
      im[j] -= lRe[at] * im[i] + lIm[at] * re[i];
    }
    result.re[order[j]] = re[j];
    result.im[order[j]] = im[j];
  }
  return result;
}

/**
 * The diagonal of the inverse matrix, without the rest of it.
 *
 * At the places where L has entries, the inverse only depends on itself at other such places further right. Going from
 * the last column to the first gives all of them (Takahashi, Fagan and Chin, 1973).
 */
export function inverseDiagonal({ order, lower, inverseD }: Factors): ComplexList {
  const size = order.length;
  const diagonal = { re: new Float64Array(size), im: new Float64Array(size) };
  /** The inverse at the places where L has entries, column by column. */
  const inverse = lower.map(({ row }) => ({ re: new Float64Array(row.length), im: new Float64Array(row.length) }));
  const sumRe = new Float64Array(size);
  const sumIm = new Float64Array(size);
  /** Where column j of L has an entry for each row, or -1. */
  const entryOf = new Int32Array(size).fill(-1);

  for (let j = size - 1; j >= 0; j--) {
    const { row, re, im } = lower[j];
    for (let at = 0; at < row.length; at++) entryOf[row[at]] = at;
    for (let at = 0; at < row.length; at++) {
      const k = row[at];
      sumRe[k] += diagonal.re[order[k]] * re[at] - diagonal.im[order[k]] * im[at];
      sumIm[k] += diagonal.re[order[k]] * im[at] + diagonal.im[order[k]] * re[at];
      const { row: rows } = lower[k];
      const { re: zRe, im: zIm } = inverse[k];
      for (let other = 0; other < rows.length; other++) {
        const i = rows[other];
        const entry = entryOf[i];
        if (entry < 0) continue;
        // The inverse is symmetric, so this one counts for row i and for row k.
        sumRe[i] += zRe[other] * re[at] - zIm[other] * im[at];
        sumIm[i] += zRe[other] * im[at] + zIm[other] * re[at];
        sumRe[k] += zRe[other] * re[entry] - zIm[other] * im[entry];
        sumIm[k] += zRe[other] * im[entry] + zIm[other] * re[entry];
      }
    }
    let ownRe = inverseD.re[j];
    let ownIm = inverseD.im[j];
    for (let at = 0; at < row.length; at++) {
      const i = row[at];
      inverse[j].re[at] = -sumRe[i];
      inverse[j].im[at] = -sumIm[i];
      ownRe += re[at] * sumRe[i] - im[at] * sumIm[i];
      ownIm += re[at] * sumIm[i] + im[at] * sumRe[i];
      sumRe[i] = sumIm[i] = 0;
      entryOf[i] = -1;
    }
    diagonal.re[order[j]] = ownRe;
    diagonal.im[order[j]] = ownIm;
  }
  return diagonal;
}
