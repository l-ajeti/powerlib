import { describe, expect, test } from "vitest";
import { withoutZeros, WorstPlace } from "../../src/worst-place.ts";
import { randomNumbers } from "./random-numbers.ts";

/** What a look at every single place says. It adds up all rows in the same order, so that every digit has to be the same. */
function worstOfAll(parts: 1 | 2, matrix: Float64Array, factors: readonly number[]): number {
  const width = matrix.length / factors.length;
  const sums = Array.from({ length: width }, (_, i) => factors.reduce((sum, factor, row) => sum + factor * matrix[row * width + i], 0));
  const isStart = (i: number): boolean => i % parts === 0;
  return Math.max(...sums.filter((_, i) => isStart(i)).map((value, i) => (parts === 1 ? value : Math.sqrt(value * value + sums[2 * i + 1] ** 2))));
}

/** Each row goes up and down a little from one place to the next, as along a street. The factors are of both signs, or 0. */
function streets(random: () => number, { parts, places, rows, apart = 1 }: { parts: 1 | 2; places: number; rows: number; apart?: number }) {
  const matrix = new Float64Array(rows * places * parts);
  for (let row = 0, i = 0; row < rows; row++) {
    const now = [random() - 0.5, random() - 0.5];
    for (let place = 0; place < places; place++) {
      for (let part = 0; part < parts; part++) matrix[i++] = now[part] += 0.1 * apart * (random() - 0.5);
    }
  }
  const factors = Array.from({ length: rows }, () => (random() < 0.2 ? 0 : 2 * random() - 1));
  return { matrix, factors };
}

const worstWith = (worst: WorstPlace, factors: readonly number[], least = -Infinity): number => worst.worstWith(withoutZeros(Float64Array.from(factors)), least);
const SIZES = [1, 2, 7, 8, 9, 16, 63, 64, 65, 100, 513];

describe.each([1, 2] as const)("with %i numbers for each place", (parts) => {
  test.each(SIZES)("finds the worst of %i places", (places) => {
    const random = randomNumbers(places);
    for (const rows of [1, 2, 4, 5, 11]) {
      const { matrix, factors } = streets(random, { parts, places, rows });
      const worst = new WorstPlace(parts, rows, matrix);
      const more = [factors, factors.map((factor) => -factor), factors.map(() => 0)];
      for (const each of more) {
        const expected = worstOfAll(parts, matrix, each);
        expect(worstWith(worst, each)).toBe(expected);
        // Nothing is worse than the worst one, and only that one is worse than a little less.
        expect(worstWith(worst, each, expected)).toBe(expected);
        expect(worstWith(worst, each, expected - 1e-9)).toBe(expected);
        expect(worstWith(worst, each, expected + 1)).toBe(expected + 1);
      }
    }
  });

  test("is right to the last digit, even if neighbours only differ in that", () => {
    const random = randomNumbers(5);
    for (let i = 0; i < 300; i++) {
      const { matrix, factors } = streets(random, { parts, places: 70, rows: 9, apart: 1e-15 });
      expect(worstWith(new WorstPlace(parts, 9, matrix), factors)).toBe(worstOfAll(parts, matrix, factors));
    }
  });
});

test("where a factor is below 0, other numbers can count", () => {
  const random = randomNumbers(3);
  for (const places of SIZES) {
    const { matrix, factors } = streets(random, { parts: 1, places, rows: 7 });
    const forBelow = matrix.map((value) => value - random());
    const chosen = Float64Array.from(matrix, (value, i) => (factors[Math.floor(i / places)] > 0 ? value : forBelow[i]));
    expect(worstWith(new WorstPlace(1, 7, matrix, forBelow), factors)).toBe(worstOfAll(1, chosen, factors));
  }
});

test("only factors that are not 0 get kept, with the numbers of their rows", () => {
  expect(withoutZeros(Float64Array.of(0, 3, 0, -0, -2, NaN, 0))).toEqual({ rows: Int32Array.of(1, 4, 5), values: Float64Array.of(3, -2, NaN) });
  expect(withoutZeros(Float64Array.of(0, 0))).toEqual({ rows: new Int32Array(0), values: new Float64Array(0) });
});

test("the worst place can be anywhere, also if it is unlike its neighbours", () => {
  for (const places of [20, 70, 600]) {
    for (let i = 0; i < places; i++) {
      const matrix = new Float64Array(places).fill(1);
      matrix[i] = 2;
      expect(worstWith(new WorstPlace(1, 1, matrix), [1], 0)).toBe(2);
      // With a factor below 0, the lowest number is the worst one.
      expect(worstWith(new WorstPlace(1, 1, matrix.map((value) => -value)), [-1], 0)).toBe(2);
    }
  }
});

test("a missing number does not make it go on forever", () => {
  for (const at of [0, 5, 19]) {
    const matrix = new Float64Array(20).fill(1);
    matrix[at] = NaN;
    expect([1, NaN, -Infinity]).toContain(worstWith(new WorstPlace(1, 1, matrix), [1]));
  }
});
