import { expect, test } from "vitest";
import { solveSparse } from "../../src/linalg/solve-sparse.ts";
import { fromEntries, type SparseMatrix } from "../../src/linalg/sparse.ts";
import { solveDense } from "./solve-dense.ts";

/** A full matrix, given by its columns. */
const matrix = (...columns: number[][]): SparseMatrix =>
  fromEntries(columns.length, columns.flatMap((column, j) => column.map((value, i) => [i, j, value] as const)));

test("solves a system that needs row swaps", () => {
  const { x } = solveSparse(matrix([0, 2, 1], [1, 0, 3], [2, 1, 0]), Float64Array.of(8, 5, 7))!;
  [1, 2, 3].forEach((expected, i) => expect(x[i]).toBeCloseTo(expected, 12));
});

test.each([
  ["above zero, two swaps", matrix([0, 2, 1], [1, 0, 3], [2, 1, 0]), 1],
  ["below zero, one swap", matrix([0, 1], [1, 0]), -1],
  ["below zero, no swap", matrix([2, 0], [0, -1]), -1],
  ["above zero, one swap", matrix([1, 20], [-2, 1]), 1],
])("knows the sign of the determinant: %s", (_case, a, sign) => {
  expect(solveSparse(a, new Float64Array(a.size))!.signs[a.size - 1]).toBe(sign);
});

test.each([
  ["two equal directions", matrix([1, 2], [2, 4])],
  ["an empty column", matrix([1, 2], [0, 0])],
  ["a number that is not finite", matrix([1, NaN], [0, 1])],
])("reports a matrix without a unique solution: %s", (_case, a) => {
  expect(solveSparse(a, Float64Array.of(1, 1))).toBeUndefined();
});

/** Always the same numbers from 0 to 1, so that a failure can be repeated. */
function randomNumbers(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

test("agrees with a simple solver on random matrices", () => {
  const random = randomNumbers(1);
  const largest = (x: Float64Array): number => x.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  // Rounding can hide that there is no unique solution. The answer is huge then.
  const isClear = (solution: { x: Float64Array } | undefined) => solution !== undefined && largest(solution.x) < 1e9;
  let [solved, partsBelowZero] = [0, 0];
  for (let round = 0; round < 1000; round++) {
    const size = 1 + Math.floor(random() * 25);
    const entries: Array<[row: number, column: number, value: number]> = [];
    for (let j = 0; j < size; j++) {
      if (random() < 0.8) entries.push([j, j, random() - 0.3]);
      // Some of these are at the same place, and add up.
      for (let k = 0; k < 4 * random(); k++) entries.push([Math.floor(random() * size), j, 2 * random() - 1]);
    }
    const a = fromEntries(size, entries);
    const rhs = Float64Array.from({ length: size }, random);
    const [ours, simple] = [solveSparse(a, rhs), solveDense(a, rhs)];
    expect(isClear(ours)).toBe(isClear(simple));
    if (!isClear(ours)) continue;
    solved++;
    expect(largest(ours!.x.map((value, i) => value - simple!.x[i])) / largest(simple!.x)).toBeLessThan(1e-9);

    expect(ours!.signs[size - 1]).toBe(simple!.sign);
    ours!.signs.forEach((sign, last) => {
      const part = fromEntries(last + 1, entries.filter(([i, j]) => i <= last && j <= last));
      const solution = solveDense(part, rhs.slice(0, last + 1));
      if (sign === 0 || !isClear(solution)) return;
      expect(sign).toBe(solution!.sign);
      if (sign < 0) partsBelowZero++;
    });
  }
  expect(solved).toBeGreaterThan(500);
  expect(partsBelowZero).toBeGreaterThan(500);
});
