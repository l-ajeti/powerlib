import { describe, expect, test } from "vitest";
import type { WorstValues } from "../../src/index.ts";
import { KINDS, NO_SOLUTION } from "../../src/results/worst-values.ts";
import { type Care, careFor, searchWorst } from "../../src/search-worst.ts";
import type { Candidate } from "../../src/worst-steps.ts";
import { randomNumbers } from "./random-numbers.ts";

const USUAL = careFor({ hasCurves: false, hasLimits: false });
const WITH_LIMITS = careFor({ hasCurves: false, hasLimits: true });
/** With inverters that go by the voltage. */
const WITH_CURVES = careFor({ hasCurves: true, hasLimits: false });

/** One step: how busy a line looks, how busy it is, and the power of sun and cars. Without a loading, there is no solution. */
interface Step { looks: number; is: number | undefined; powers: readonly [sun: number, cars: number, ...others: number[]]; level?: number }

/** Searches for the busiest line. Of the other kinds of values, there are no candidates. Returns what was found, and the steps it calculated. */
function searchIn(steps: readonly Step[], care: Care): { found: number | undefined; calls: number[] } {
  const calls: number[] = [];
  const calculateAt = (step: number): WorstValues => {
    const { is } = steps[step];
    calls.push(step);
    return is === undefined ? NO_SOLUTION : { ...NO_SOLUTION, converged: true, busiestLine: { value: is, id: 0, step } as WorstValues["busiestLine"] };
  };
  const { candidates: { most, ofEachSide, ofEachLevel = 0 } } = care;
  const inOrder = steps.map(({ looks, level }, step): Candidate => ({ step, value: looks, ...(level !== undefined && { level }) }));
  inOrder.sort((a, b) => b.value - a.value);
  const sides = [true, false].map((isDay) => inOrder.filter(({ step }) => steps[step].powers[0] > steps[step].powers[1] === isDay).slice(0, ofEachSide));
  const levels = [...new Set(inOrder.map(({ level }) => level))].map((level) => inOrder.filter((one) => one.level === level).slice(0, ofEachLevel));
  const wanted = new Set([...inOrder.slice(0, most), ...sides.flat(), ...levels.flat()]);
  const busiestLine = inOrder.filter((one) => wanted.has(one));
  const candidates = { ...Object.fromEntries(KINDS.map((kind) => [kind, []])), busiestLine } as unknown as Parameters<typeof searchWorst>[0];
  const worst = searchWorst(candidates, care, (step) => Float64Array.from(steps[step].powers), calculateAt);
  return { found: worst?.busiestLine?.value, calls };
}
function search(steps: readonly Step[], care: Care): { found: number | undefined; count: number } {
  const { found, calls } = searchIn(steps, care);
  return { found, count: calls.length };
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

describe("with a few levels of inverters, the worst step", () => {
  test("is looked for at each level: at its two worst steps, and at the one that has the least in common with those", () => {
    const steps = [0, 1, 2].flatMap((level) => Array.from({ length: 40 }, (_, i): Step => {
      const looks = 30 - 5 * level - 0.1 * i;
      return { looks, is: looks, level, powers: [100 * level, i === 25 ? 80 : 0.1 * i] };
    }));
    const { found, calls } = searchIn(steps, WITH_CURVES);
    expect(found).toBe(30);
    expect(calls.slice(0, 9)).toEqual([0, 1, 25, 40, 41, 65, 80, 81, 105]);
    expect(calls).toHaveLength(9 + WITH_CURVES.fewest);
  });

  test("gets found at a level where all look far better than they are", () => {
    // Hundreds of steps at the other two levels look worse.
    const steps = Array.from({ length: 3000 }, (_, i): Step => {
      const level = i % 3;
      const looks = [30, 20, 27][level] - 0.001 * i;
      return { looks, is: looks * (level === 1 ? 1.6 : 1), level, powers: [100 * level, 0.01 * i] };
    });
    expect(search(steps, WITH_CURVES).found).toBe(worstOf(steps));
    expect(search(steps, { ...WITH_CURVES, candidates: { ...WITH_CURVES.candidates, ofEachLevel: 0 } }).found).toBeLessThan(worstOf(steps));
  });

  test("gets found if others were much better than they looked, because that also says how far off estimates can be", () => {
    // For each step its power, how busy the line looks, and how busy it is.
    const all = [[0, 30, 30], [1, 29.5, 28.5], [2, 29.4, 28.4], [3, 29.3, 28.3], [4, 29.2, 28.2], [5, 29.1, 28.1], [10, 28.7, 31], [30, 28, 27]] as const;
    const steps = all.map(([sun, looks, is]): Step => ({ looks, is, level: 0, powers: [sun, 0] }));
    expect(search(steps, WITH_CURVES).found).toBe(31);
    expect(search(steps, { ...WITH_CURVES, bothWays: false }).found).toBe(30);
  });

  test("gets found if estimates are off by something else at each level, and differently for each step there", () => {
    const wrongWith = (care: Care): number => {
      const random = randomNumbers(17);
      let wrong = 0;
      for (let round = 0; round < 100; round++) {
        const levels = Array.from({ length: 4 }, () => ({ off: 4 * random() - 2, bySun: 0.2 * random() - 0.1, byCars: 0.2 * random() - 0.1, turn: 6 * random() }));
        const steps = Array.from({ length: 2000 }, (): Step => {
          const [level, sun, cars] = [Math.floor(4 * random()), 30 * random() - 15, 30 * random() ** 3];
          const looks = 30 + 0.2 * Math.abs(sun) + 0.1 * cars - level;
          const { off, bySun, byCars, turn } = levels[level];
          return { looks, is: looks + off + bySun * sun + byCars * cars + 0.3 * Math.cos(turn + 0.1 * sun), level, powers: [100 * level + sun, cars] };
        });
        const { found, count } = search(steps, care);
        if (Math.abs(found! - worstOf(steps)) > 1e-4) wrong++;
        expect(count).toBeLessThan(80);
      }
      return wrong;
    };
    expect(wrongWith(WITH_CURVES)).toBe(0);
    expect(wrongWith({ ...WITH_CURVES, moreSurprising: 0 })).toBeGreaterThan(0);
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
  expect(USUAL).toEqual({ candidates: { most: 100, ofEachSide: 0 }, first: 0, unlike: 0, fewest: 8, moreSurprising: 0, bothWays: false });
});

test("inverters that go by the voltage get the same close look with and without limits", () => {
  expect(careFor({ hasCurves: true, hasLimits: true })).toEqual(WITH_CURVES);
  expect(WITH_CURVES.moreSurprising).toBeGreaterThan(WITH_LIMITS.moreSurprising);
});
