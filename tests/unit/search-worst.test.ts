import { describe, expect, test } from "vitest";
import type { WorstValues } from "../../src/index.ts";
import { KINDS, NO_SOLUTION } from "../../src/results/worst-values.ts";
import { type Care, careFor, searchWorst } from "../../src/search-worst.ts";
import { randomNumbers } from "./random-numbers.ts";

const USUAL = careFor({ hasCurves: false, hasLimits: false });
const WITH_LIMITS = careFor({ hasCurves: false, hasLimits: true });

/** One step: how busy a line looks, how busy it is, and the power of sun and cars. Without a loading, there is no solution. */
interface Step { looks: number; is: number | undefined; powers: readonly [sun: number, cars: number, ...others: number[]] }

/** Searches for the busiest line. Of the other kinds of values, there are no candidates. Returns what was found, and how many were calculated. */
function search(steps: readonly Step[], care: Care): { found: number | undefined; count: number } {
  let count = 0;
  const calculateAt = (step: number): WorstValues => {
    const { is } = steps[step];
    count++;
    return is === undefined ? NO_SOLUTION : { ...NO_SOLUTION, converged: true, busiestLine: { value: is, id: 0, step } as WorstValues["busiestLine"] };
  };
  const { candidates: { most, ofEachSide } } = care;
  const inOrder = steps.map(({ looks }, step) => ({ step, value: looks })).sort((a, b) => b.value - a.value);
  const sides = [true, false].map((isDay) => inOrder.filter(({ step }) => steps[step].powers[0] > steps[step].powers[1] === isDay).slice(0, ofEachSide));
  const wanted = new Set([...inOrder.slice(0, most), ...sides.flat()]);
  const busiestLine = inOrder.filter((one) => wanted.has(one));
  const candidates = { ...Object.fromEntries(KINDS.map((kind) => [kind, []])), busiestLine } as unknown as Parameters<typeof searchWorst>[0];
  const worst = searchWorst(candidates, care, (step) => Float64Array.from(steps[step].powers), calculateAt);
  return { found: worst?.busiestLine?.value, count };
}

/** Sunny hours, in which lines look 3% busier than they are, and nights with cars, in which they look 3% less busy. */
function daysAndNights(daysLook: number, nightsLook: number, count = 1200): Step[] {
  return Array.from({ length: count }, (_, i) => {
    const isDay = i % 2 === 0;
    const looks = (isDay ? daysLook : nightsLook) - 0.0005 * i;
    return { looks, is: looks * (isDay ? 0.97 : 1.03), powers: isDay ? [260 - 0.01 * i, 0] : [0, 90 - 0.01 * i] };
  });
}

const worstOf = (steps: readonly Step[]): number => Math.max(...steps.map(({ is }) => is!));

describe("the worst step", () => {
  test("does not take many calculations if all steps are off by the same", () => {
    const steps = daysAndNights(34, 34).filter(({ powers: [sun] }) => sun > 0);
    expect(search(steps, USUAL)).toEqual({ found: worstOf(steps), count: 8 });
    expect(search(steps, WITH_LIMITS)).toEqual({ found: worstOf(steps), count: 14 });
  });

  test("gets found with limits, even if hundreds of others look worse", () => {
    // By the estimates, 680 sunny hours are worse than the first night.
    const steps = daysAndNights(34, 33.65);
    expect(steps.filter(({ looks }) => looks > steps[1].looks).length).toBeGreaterThan(300);
    expect(search(steps, WITH_LIMITS).found).toBe(worstOf(steps));
  });

  test("gets found with limits, even if so many others look worse that the list would be full", () => {
    const steps = daysAndNights(34, 32.9, 4000);
    expect(steps.filter(({ looks }) => looks > steps[1].looks).length).toBeGreaterThan(WITH_LIMITS.candidates.most);
    expect(search(steps, WITH_LIMITS).found).toBe(worstOf(steps));
  });

  test("gets found even if all nights would be left out at first", () => {
    // Days and nights take turns, and every 125th step is always on a day.
    const steps = daysAndNights(34, 33.9).filter((_, i) => i % 3 !== 1);
    expect(search(steps, WITH_LIMITS).found).toBe(worstOf(steps));
  });

  test("gets found if the error changes with the power, as it does in a grid", () => {
    // The same power needs more current at night, when the voltage is lower. With limits, it is never much higher at noon.
    const random = randomNumbers(17);
    for (let round = 0; round < 50; round++) {
      const steps = Array.from({ length: 5000 }, (): Step => {
        const [sun, cars] = [Math.min(150, 250 * random()), 150 * random() ** 3];
        const looks = Math.abs(sun - cars) / 4;
        return { looks, is: looks * (1 - 0.0002 * (sun - cars)), powers: [sun, cars] };
      });
      const { found, count } = search(steps, WITH_LIMITS);
      expect(found).toBeCloseTo(worstOf(steps), 4);
      expect(count).toBeLessThan(100);
    }
  });

  test("gets found among sunny hours that look nearly the same, while cars change how wrong that is", () => {
    const random = randomNumbers(17);
    for (let round = 0; round < 50; round++) {
      const steps = Array.from({ length: 900 }, (): Step => {
        const sun = Math.min(150, 250 * random());
        const cars = Array.from({ length: 4 }, () => (random() < 0.3 ? 10 + random() : 0)) as [number, ...number[]];
        const looks = sun / 4.4 - cars.reduce((sum, car) => sum + 0.005 * car, 0);
        return { looks, is: looks * (1 - 0.0002 * sun) + cars.reduce((sum, car, i) => sum + 0.01 * Math.cos(2.4 * i) * car, 0), powers: [sun, ...cars] };
      });
      const { found, count } = search(steps, WITH_LIMITS);
      expect(found).toBeCloseTo(worstOf(steps), 4);
      expect(count).toBeLessThan(60);
    }
  });

  test("is one without a solution, if there is any among those that look bad", () => {
    const steps = daysAndNights(34, 33);
    steps[0].is = undefined;
    expect(search(steps, USUAL)).toEqual({ found: undefined, count: 1 });
    expect(search(steps, WITH_LIMITS).found).toBeUndefined();
  });

  test("is unknown without candidates", () => {
    expect(search([], WITH_LIMITS)).toEqual({ found: undefined, count: 0 });
  });
});

test("a step only gets calculated once, and what it says counts for everything", () => {
  const steps = daysAndNights(34, 33.65);
  const calls: number[] = [];
  const all = steps.map(({ looks }, step) => ({ step, value: looks }));
  const candidates = { ...Object.fromEntries(KINDS.map((kind) => [kind, []])), busiestLine: all, busiestTransformer: all };
  const worst = searchWorst(candidates as unknown as Parameters<typeof searchWorst>[0], WITH_LIMITS, (step) => Float64Array.from(steps[step].powers), (step) => {
    calls.push(step);
    const value = { value: steps[step].is!, id: 0, step };
    return { ...NO_SOLUTION, converged: true, busiestLine: value, busiestTransformer: { ...value, list: "transformers" } } as WorstValues;
  });
  expect([worst!.busiestLine!.value, worst!.busiestTransformer!.value]).toEqual([worstOf(steps), worstOf(steps)]);
  expect(new Set(calls).size).toBe(calls.length);
  const { count } = search(steps, WITH_LIMITS);
  expect(calls.length).toBeLessThanOrEqual(count + WITH_LIMITS.unlike + WITH_LIMITS.fewest);
});

test("without limits and curves, the search is still the one of version 0.7.0", () => {
  expect(USUAL).toEqual({ candidates: { most: 100, ofEachSide: 0 }, first: 0, unlike: 0, fewest: 8, expectsSurprises: false });
});

test("rough estimates get a closer look, and limits an even closer one", () => {
  const [rough, both] = [false, true].map((hasLimits) => careFor({ hasCurves: true, hasLimits }));
  expect(rough).toEqual({ ...USUAL, candidates: { most: 300, ofEachSide: 0 }, first: 30 });
  expect(both).toEqual({ ...WITH_LIMITS, first: 30 });
  expect(WITH_LIMITS.candidates.most).toBeGreaterThan(rough.candidates.most);
});
