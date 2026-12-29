import { expect, test } from "vitest";
import { type Complex, inverse, subtract, times } from "../../src/linalg/complex.ts";
import { eliminationOrder } from "../../src/linalg/elimination-order.ts";
import {
  type Factors, factoriseSymmetric, inverseColumn, inverseDiagonal, type SymmetricMatrix,
} from "../../src/linalg/factorise-symmetric.ts";

/** The admittance matrix of some branches between nodes, and of some that lead to earth. */
function matrixOf(size: number, branches: Array<[number, number, Complex]>, toEarth: Array<[number, Complex]>): SymmetricMatrix {
  const rows = Array.from({ length: size }, (_, i) => new Map<number, Complex>([[i, [0, 0]]]));
  const add = (i: number, j: number, [g, b]: Complex, sign: 1 | -1): void => {
    const [oldG, oldB] = rows[i].get(j) ?? [0, 0];
    rows[i].set(j, [oldG + sign * g, oldB + sign * b]);
  };
  for (const [i, j, y] of branches) {
    add(i, i, y, 1);
    add(j, j, y, 1);
    add(i, j, y, -1);
    add(j, i, y, -1);
  }
  for (const [i, y] of toEarth) add(i, i, y, 1);
  const start = new Int32Array(size + 1);
  rows.forEach((row, i) => (start[i + 1] = start[i] + row.size));
  const entries = rows.flatMap((row) => [...row.values()]);
  return {
    size,
    start,
    column: Int32Array.from(rows.flatMap((row) => [...row.keys()])),
    g: Float64Array.from(entries, ([g]) => g),
    b: Float64Array.from(entries, ([, b]) => b),
  };
}

const factorsOf = (matrix: SymmetricMatrix): Factors =>
  factoriseSymmetric(matrix, eliminationOrder(matrix.start, matrix.column));
const listOf = ({ re, im }: { re: Float64Array; im: Float64Array }): Complex[] => Array.from(re, (value, i) => [value, im[i]]);
const diagonalOf = (matrix: SymmetricMatrix): Complex[] => listOf(inverseDiagonal(factorsOf(matrix)));

/** Gauss and Jordan on the full table of numbers, which is slow but simple. */
function simpleInverse({ size, start, column, g, b }: SymmetricMatrix): Complex[][] {
  const zero: Complex = [0, 0];
  const a = Array.from({ length: size }, () => Array.from({ length: size }, () => zero));
  const out = a.map((row, i) => row.map((_, j): Complex => [i === j ? 1 : 0, 0]));
  for (let i = 0; i < size; i++) for (let at = start[i]; at < start[i + 1]; at++) a[i][column[at]] = [g[at], b[at]];
  for (let j = 0; j < size; j++) {
    let best = j;
    for (let i = j; i < size; i++) if (Math.hypot(...a[i][j]) > Math.hypot(...a[best][j])) best = i;
    for (const table of [a, out]) [table[j], table[best]] = [table[best], table[j]];
    const factor = inverse(a[j][j]);
    for (const table of [a, out]) table[j] = table[j].map((value) => times(value, factor));
    for (let i = 0; i < size; i++) {
      const share = a[i][j];
      if (i === j) continue;
      for (const table of [a, out]) table[i] = table[i].map((value, k) => subtract(value, times(share, table[j][k])));
    }
  }
  return out;
}

const difference = (a: Complex, b: Complex): number => Math.hypot(...subtract(a, b)) / Math.hypot(...b);

test("agrees with a simple solver on random grids", () => {
  let seed = 1;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const below = (limit: number): number => Math.floor(random() * limit);
  const admittance = (): Complex => inverse([0.01 + random(), 0.01 + random()]);
  let largest = 0;
  for (let round = 0; round < 300; round++) {
    const size = 1 + below(25);
    const branches: Array<[number, number, Complex]> = [];
    for (let i = 1; i < size; i++) branches.push([below(i), i, admittance()]);
    for (let k = below(size); k > 0 && size > 1; k--) {
      const [i, j] = [below(size), below(size)];
      if (i !== j) branches.push([i, j, admittance()]);
    }
    const toEarth = Array.from({ length: 1 + below(3) }, (): [number, Complex] => [below(size), admittance()]);
    const matrix = matrixOf(size, branches, toEarth);
    const all = simpleInverse(matrix);
    diagonalOf(matrix).forEach((value, i) => (largest = Math.max(largest, difference(value, all[i][i]))));
    const column = below(size);
    listOf(inverseColumn(factorsOf(matrix), column)).forEach((value, i) => {
      largest = Math.max(largest, difference(value, all[i][column]));
    });
  }
  expect(largest).toBeLessThan(1e-11);
});

test("copes with impedances that cancel out", () => {
  // A capacitor makes up for the whole reactance of the line to it, so both ends see the same. Node 1 is in between.
  const matrix = matrixOf(3, [[0, 1, inverse([0, 1])], [1, 2, inverse([0, -1])]], [[0, inverse([0.1, 0.5])], [2, [1e-9, 0]]]);
  const [atStart, , atEnd] = diagonalOf(matrix);
  expect(difference(atStart, [0.1, 0.5])).toBeLessThan(1e-7);
  expect(difference(atEnd, [0.1, 0.5])).toBeLessThan(1e-7);
});
