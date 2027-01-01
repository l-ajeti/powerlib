import { describe, expect, test } from "vitest";
import { Factors } from "../../src/linalg/factors.ts";
import { fromEntries, type SparseMatrix } from "../../src/linalg/sparse.ts";
import { randomNumbers } from "./random-numbers.ts";
import { solveDense } from "./solve-dense.ts";

/** A full matrix, given by its columns. */
const matrix = (...columns: number[][]): SparseMatrix =>
  fromEntries(columns.length, columns.flatMap((column, j) => column.map((value, i) => [i, j, value] as const)));

const solve = (factors: Factors, ...rhs: number[]): number[] => {
  const x = Float64Array.from(rhs);
  factors.solve(x);
  return [...x];
};
const closeTo = (values: number[], digits = 12): unknown[] => values.map((value) => expect.closeTo(value, digits));

test("solves a system, also after its values have changed", () => {
  const a = matrix([4, 1, 0], [1, 5, 2], [0, 2, 6]);
  const factors = new Factors(a);
  expect(factors.update()).toBe(true);
  expect(solve(factors, 6, 17, 22)).toEqual(closeTo([1, 2, 3]));
  expect([...factors.signs]).toEqual([1, 1, 1]);

  a.value.forEach((value, k) => (a.value[k] = -2 * value));
  // Until update, it goes on with the values from before.
  expect(solve(factors, 6, 17, 22)).toEqual(closeTo([1, 2, 3]));
  expect(factors.update()).toBe(true);
  expect(solve(factors, 6, 17, 22)).toEqual(closeTo([-0.5, -1, -1.5]));
  expect([...factors.signs]).toEqual([-1, 1, -1]);
});

describe("gives up where only an exchange of rows would help", () => {
  test.each([
    ["a zero on the diagonal", [0, 1], [1, 0]],
    ["a tiny entry on the diagonal", [1e-7, 1], [1, 1]],
    ["two equal directions", [1, 2], [2, 4]],
    ["an empty column", [1, 2], [0, 0]],
    ["a number that is not finite", [1, NaN], [0, 1]],
  ])("%s", (_case, ...columns) => {
    const a = matrix(...columns);
    const factors = new Factors(a);
    expect(factors.update()).toBe(false);
    // Nothing of that is left once the values are fine again.
    a.value.set([3, 1, 1, 2]);
    expect(factors.update()).toBe(true);
    expect(solve(factors, 5, 5)).toEqual(closeTo([1, 2]));
  });
});

test("agrees with a simple solver on random matrices", () => {
  const random = randomNumbers(2);
  let [solved, refused] = [0, 0];
  for (let round = 0; round < 1000; round++) {
    const size = 1 + Math.floor(random() * 25);
    const entries: Array<[row: number, column: number, value: number]> = [];
    for (let j = 0; j < size; j++) {
      // A few are so small that nothing can be divided by them.
      entries.push([j, j, (random() < 0.01 ? 1e-9 : 1) * (3 * random() - 1)]);
      for (let k = 0; k < 4 * random(); k++) entries.push([Math.floor(random() * size), j, 2 * random() - 1]);
    }
    const a = fromEntries(size, entries);
    const factors = new Factors(a);
    // The second time, all values are different ones at the same places.
    for (let time = 0; time < 2; time++) {
      if (time === 1) a.value.forEach((value, k) => (a.value[k] = value * (random() - 0.3)));
      const rhs = Float64Array.from({ length: size }, random);
      if (!factors.update()) {
        refused++;
        continue;
      }
      solved++;
      const simple = solveDense(a, rhs)!;
      const largest = simple.x.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
      const x = solve(factors, ...rhs);
      expect(Math.max(...x.map((value, i) => Math.abs(value - simple.x[i]))) / largest).toBeLessThan(1e-7);
      expect(factors.signs[size - 1]).toBe(simple.sign);
      const inner = Math.floor(random() * size);
      const part: typeof entries = [];
      for (let j = 0; j <= inner; j++) {
        for (let k = a.start[j]; k < a.start[j + 1]; k++) if (a.row[k] <= inner) part.push([a.row[k], j, a.value[k]]);
      }
      expect(factors.signs[inner]).toBe(solveDense(fromEntries(inner + 1, part), rhs.slice(0, inner + 1))!.sign);
    }
  }
  expect(solved).toBeGreaterThan(1000);
  expect(refused).toBeGreaterThan(50);
});
