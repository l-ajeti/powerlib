import { expect, test } from "vitest";
import { linesWithTotalOhms } from "../../src/checks/check-line.ts";
import type { Line } from "../../src/index.ts";

/** Compares all lines with each other, which takes long in a large grid. */
function simply(lines: readonly Line[]): Line[] {
  const same = (a: number, b: number): boolean => Math.abs(a / b - 1) < 0.02;
  const known = lines.filter(({ rOhmPerKm, xOhmPerKm }) => rOhmPerKm > 0 && xOhmPerKm > 0);
  const suspects = known.filter((a) =>
    known.some((b) => {
      const longer = a.lengthKm / b.lengthKm;
      if (longer > 0.8 && longer < 1.25) return false;
      return same(a.rOhmPerKm / b.rOhmPerKm, longer) && same(a.xOhmPerKm / b.xOhmPerKm, longer);
    }),
  );
  return suspects.length >= known.length / 2 ? suspects : [];
}

let seed = 1;
const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** Lines of a few types. Some have the impedance of the whole line in place of the one per km. */
function randomLines(count: number, shareWrong: number): Line[] {
  const types = Array.from({ length: 1 + Math.floor(4 * random()) }, () => [0.1 + random(), 0.05 + 0.3 * random()]);
  return Array.from({ length: count }, () => {
    const lengthKm = 0.1 + 3 * random();
    const [r, x] = types[Math.floor(types.length * random())];
    const factor = random() < shareWrong ? lengthKm : 1;
    return { lengthKm, rOhmPerKm: random() < 0.05 ? 0 : r * factor, xOhmPerKm: x * factor } as Line;
  });
}

test("lines with the impedance of the whole line are the same as when all are compared with each other", () => {
  let found = 0;
  for (let i = 0; i < 1000; i++) {
    const lines = randomLines(Math.floor(40 * random()), random());
    const expected = simply(lines);
    expect(linesWithTotalOhms(lines)).toEqual(expected);
    if (expected.length > 0) found++;
  }
  expect(found).toBeGreaterThan(200);
  expect(found).toBeLessThan(800);
});

test("a sample is enough in a large grid", () => {
  const [wrong, right] = [randomLines(3000, 1), randomLines(3000, 0)];
  expect(linesWithTotalOhms(wrong)).toEqual(simply(wrong));
  expect(linesWithTotalOhms(wrong).length).toBeGreaterThan(2700);
  expect(linesWithTotalOhms(right)).toEqual([]);
});
