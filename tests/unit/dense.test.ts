import { expect, test } from "vitest";
import { solveDense } from "../../src/linalg/dense.ts";

/** A full matrix, given by its columns. */
const matrix = (...columns: number[][]) => ({
  size: columns.length,
  start: Int32Array.from({ length: columns.length + 1 }, (_, j) => j * columns.length),
  row: Int32Array.from(columns.flatMap((column) => [...column.keys()])),
  value: Float64Array.from(columns.flat()),
});

test("solves a system that needs row swaps", () => {
  const { x } = solveDense(matrix([0, 2, 1], [1, 0, 3], [2, 1, 0]), Float64Array.of(8, 5, 7))!;
  [1, 2, 3].forEach((expected, i) => expect(x[i]).toBeCloseTo(expected, 12));
});

test.each([
  ["above zero, two swaps", matrix([0, 2, 1], [1, 0, 3], [2, 1, 0]), true],
  ["below zero, one swap", matrix([0, 1], [1, 0]), false],
  ["below zero, no swap", matrix([2, 0], [0, -1]), false],
  ["above zero, one swap", matrix([1, 2], [-2, 1]), true],
])("knows the sign of the determinant: %s", (_case, a, positive) => {
  expect(solveDense(a, new Float64Array(a.size))!.positive).toBe(positive);
});

test("reports a matrix without a unique solution", () => {
  expect(solveDense(matrix([1, 2], [2, 4]), Float64Array.of(1, 1))).toBeUndefined();
});
