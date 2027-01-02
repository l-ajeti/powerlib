import { describe, expect, test } from "vitest";
import { Network, type Phase, type WorstValues } from "../../src/index.ts";
import { inverterLevels, withoutCurves } from "../../src/inverter-levels.ts";
import { PHASES } from "../../src/model/phases.ts";
import { type RepeatedGrid, repeatedGrid } from "../../src/moments.ts";
import { emptyMoment } from "../../src/results/collect-over-time.ts";
import { watchPhases } from "../../src/results/measure-moment.ts";
import type { PhaseModel } from "../../src/results/phase-flows.ts";
import { badness, type Kind, KINDS, worstFinder } from "../../src/results/worst-values.ts";
import { type Candidate, type PowerOnPhases, type ValuesOverTime, worstStepsFinder } from "../../src/worst-steps.ts";
import { randomNumbers } from "./random-numbers.ts";

const HOMES = 12;
/** The first home is on all three phases. Of all after these, nobody knows the phase. */
const KNOWN = [undefined, "L2", "L3"] as const;
const STEPS = 1000;

/** Two streets behind a transformer. Its taps start away from where the rated voltages apply. */
function twoStreets(): Network {
  const network = new Network();
  for (const [name, vnKv] of [["Station", 20], ["Village", 0.4]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "Station", sScMaxMva: 500 });
  network.addTransformer({
    name: "T1", hvBus: "Station", lvBus: "Village", snMva: 0.16, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 1.4, shiftDegree: 150,
    vectorGroup: "Dyn5", tapSide: "hv", tapPos: 3, tapMin: -6, tapMax: 6, tapStepPercent: 0.01, controlSide: "lv", vmLowerPu: 0.9, vmUpperPu: 1.1,
  });
  for (let i = 0; i < HOMES; i++) {
    network.addBus({ name: `House ${i}`, vnKv: 0.4 });
    network.addLine({
      name: `Cable ${i}`, fromBus: i < 2 ? "Village" : `House ${i - 2}`, toBus: `House ${i}`, lengthKm: 0.05, rOhmPerKm: 0.2, xOhmPerKm: 0.08,
      cNfPerKm: 0, r0OhmPerKm: 0.8, x0OhmPerKm: 0.3, maxIKa: 0.1 + 0.01 * i,
    });
    network.addLoad({ name: `Home ${i}`, bus: `House ${i}`, pMw: 0, phase: i < KNOWN.length ? KNOWN[i] : "unknown" });
  }
  return network;
}

const follow = (grid: RepeatedGrid, powers: readonly PowerOnPhases[], phases: ReadonlyArray<Phase | undefined>): void =>
  grid.follow(powers.map((power) => (power.number === undefined ? power : { ...power, item: { ...power.item, phase: phases[power.number] } as typeof power.item })));

/** The worst values of each step, calculated one after the other. */
function everyStep(grid: RepeatedGrid, network: Network, over: ValuesOverTime): WorstValues[] {
  const [measure, moment, findWorst] = [watchPhases(grid.model as PhaseModel, grid.solver, network), emptyMoment(network), worstFinder(network)];
  return Array.from(over.steps, (step) => {
    expect(grid.solveAt(over.valuesAt(step), over.positionsAt(step))).toBeUndefined();
    measure(moment);
    return findWorst(moment);
  });
}

test("with little power, the estimates for the worst steps are as good as a calculation of every step", () => {
  const network = twoStreets();
  const random = randomNumbers(11);
  // Values above 0 draw power, and those below 0 feed in, as batteries do.
  const values = Array.from({ length: STEPS }, () => Float64Array.from({ length: HOMES }, () => 2 * random() - 1));
  const positions = values.map(() => [Math.floor(7 * random())]);
  const over: ValuesOverTime = { steps: Int32Array.from(values.keys()), valuesAt: (step) => values[step], positionsAt: (step) => positions[step] };
  const powers = [...network.loads].map((item, i): PowerOnPhases => ({
    list: "loads", item, column: i, reactiveColumn: (i + 1) % HOMES, size: "pMw", mwPerValue: 5e-5, mvarPerValue: 2e-5, mvarAlways: 0,
    number: i < KNOWN.length ? undefined : i - KNOWN.length,
  }));
  const grid = repeatedGrid(network, { toleranceMva: 1e-13 });
  const worstSteps = worstStepsFinder(grid, network, powers, over, { most: 100, ofEachSide: 0 })!;

  for (let draw = 0; draw < 5; draw++) {
    const phases = Array.from({ length: HOMES - KNOWN.length }, (): Phase | undefined => (random() < 0.2 ? undefined : PHASES[Math.floor(3 * random())]));
    const estimated = worstSteps(phases);
    follow(grid, powers, phases);
    const exact = everyStep(grid, network, over);
    for (const kind of KINDS) {
      const badAt = exact.map((worst) => badness(kind, worst));
      const sorted = [...badAt].sort((a, b) => b - a);
      const close = 0.002 * (sorted[0] - sorted.at(-1)!);
      expect(estimated[kind]).toHaveLength(100);
      for (const [i, { step, value }] of estimated[kind].entries()) {
        expect(Math.abs(value - badAt[step]), `${kind} at step ${step}`).toBeLessThan(close);
        expect(Math.abs(value - sorted[i]), `${kind}, number ${i}`).toBeLessThan(close);
      }
    }
  }
});

describe("with inverters that go by the voltage", () => {
  const network = twoStreets();
  network.externalGrids.update("Grid", { vmPu: 1.02 });
  // They start at 1.03 pu, which most houses only get to on sunny days.
  for (let i = 0; i < HOMES; i++) {
    network.addStaticGenerator({ name: `Roof ${i}`, bus: `House ${i}`, pMw: 0.006, phase: i === 0 ? "L1" : "unknown", qCurve: "Q(V)" });
  }
  const random = randomNumbers(11);
  const values = Array.from({ length: STEPS }, (_, step) => Float64Array.of(...Array.from({ length: HOMES }, () => random()), (step % 5) / 4));
  const over: ValuesOverTime = { steps: Int32Array.from(values.keys()), valuesAt: (step) => values[step], positionsAt: (step) => [step % 7] };
  let number = 0;
  const powers = [...network.loads, ...network.staticGenerators].map((item, i): PowerOnPhases => ({
    list: i < HOMES ? "loads" : "staticGenerators", item, column: Math.min(i, HOMES), reactiveColumn: Math.min(i, HOMES), size: "pMw",
    mwPerValue: i < HOMES ? 1e-3 : 6e-3, mvarPerValue: 0, mvarAlways: 0, number: item.phase === "unknown" ? number++ : undefined,
  }));
  const grid = repeatedGrid(network, { toleranceMva: 1e-13 });
  const phases = Array.from({ length: number }, () => PHASES[Math.floor(3 * random())]);

  /** The worst steps with levels. */
  function estimate(most: number, ofEachLevel: number): Record<string, Candidate[]> {
    const levels = inverterLevels(grid, powers, over);
    const plain = withoutCurves(network, powers);
    const limits = { most, ofEachSide: 0, ofEachLevel };
    const worstSteps = worstStepsFinder(repeatedGrid(plain.grid, {}), plain.grid, plain.powers, over, limits, () => {}, levels)!;
    follow(grid, powers, phases);
    return worstSteps(phases);
  }

  test("the estimates follow them from level to level", () => {
    follow(grid, powers, phases);
    const exact = everyStep(grid, network, over);
    /** The largest error, as a share of the difference between the worst and the best step. */
    const mostOff = (found: Record<string, Candidate[]>, kind: Kind): number => {
      const badAt = exact.map((worst) => badness(kind, worst));
      return Math.max(...found[kind].map(({ step, value }) => Math.abs(value - badAt[step]))) / (Math.max(...badAt) - Math.min(...badAt));
    };
    const withLevels = estimate(STEPS, 0);
    for (const kind of KINDS) {
      expect(withLevels[kind]).toHaveLength(STEPS);
      expect(mostOff(withLevels, kind), kind).toBeLessThan(0.02);
    }
    // Without levels, estimates only know what inverters do at one moment.
    const without = worstStepsFinder(grid, network, powers, over, { most: STEPS, ofEachSide: 0 })!(phases);
    for (const kind of ["highestVoltage", "highestUnbalance"] as const) expect(mostOff(without, kind), kind).toBeGreaterThan(0.1);
  });

  test("at least so many steps are from each level, however good it looks there", () => {
    const [all, few, more] = [estimate(STEPS, 0), estimate(20, 0), estimate(20, 5)];
    const levels = [...new Set(all.lowestVoltage.map(({ level }) => level))];
    expect(levels.length).toBeGreaterThan(4);
    const countIn = (found: readonly Candidate[]): number[] => levels.map((level) => found.filter((one) => one.level === level).length);
    // Many steps have the same voltage as the grid. Which one of those comes first does not matter.
    const expectSame = (found: readonly Candidate[], wanted: readonly Candidate[]): void =>
      expect(found.map(({ value }) => value)).toEqual(wanted.map(({ value }) => expect.closeTo(value, 9)));
    for (const kind of KINDS) {
      const worst = all[kind].slice(0, 20);
      expectSame(few[kind], worst);
      const ofLevels = levels.flatMap((level) => all[kind].filter((one) => one.level === level).slice(0, 5));
      expectSame(more[kind], [...new Set([...worst, ...ofLevels])].sort((a, b) => b.value - a.value));
      expect(Math.min(...countIn(few[kind])), kind).toBe(0);
      expect(Math.min(...countIn(more[kind])), kind).toBeGreaterThanOrEqual(5);
    }
  });
});

/** The worst steps of a cable. 200 noons come first, from the sunniest one on, and then 200 nights. It is as busy as at noon then, times this. */
function noonsAndNights(nights: number, ofEachSide: number): Record<string, number[]> {
  const network = new Network();
  for (const name of ["Village", "House"]) network.addBus({ name, vnKv: 0.4 });
  network.addExternalGrid({ bus: "Village" });
  network.addLine({
    fromBus: "Village", toBus: "House", lengthKm: 0.1, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, r0OhmPerKm: 0.8, x0OhmPerKm: 0.3, maxIKa: 0.27,
  });
  // Estimates are only for grids in which each phase has voltages of its own.
  network.addLoad({ bus: "House", pMw: 0, phase: "L1" });
  const common = { bus: "House", pMw: 0.01 };
  const items = [network.staticGenerators.get(network.addStaticGenerator(common)), network.loads.get(network.addLoad(common))] as const;
  const powers = items.map((item, column): PowerOnPhases => ({
    list: column === 0 ? "staticGenerators" : "loads", item, column, reactiveColumn: column, size: "pMw", mwPerValue: 0.01, mvarPerValue: 0, mvarAlways: 0, number: undefined,
  }));
  const values = Array.from({ length: 400 }, (_, i) => Float64Array.of(i < 200 ? 1 - 0.0005 * i : 0, i < 200 ? 0 : nights * (1 - 0.0005 * (i - 200))));
  const over = { steps: Int32Array.from(values.keys()), valuesAt: (step: number) => values[step], positionsAt: () => [] };
  const found = worstStepsFinder(repeatedGrid(network, {}), network, powers, over, { most: 100, ofEachSide })!([]);
  for (const kind of KINDS) {
    const all = found[kind].map(({ value }) => value);
    expect(all, kind).toEqual([...all].sort((a, b) => b - a));
  }
  return Object.fromEntries(KINDS.map((kind) => [kind, found[kind].map(({ step }) => step)]));
}

test("the worst steps are from both sides, unless one is so far from the worst that no error can make up for it", () => {
  const from = (first: number, count: number): number[] => Array.from({ length: count }, (_, i) => first + i);
  expect(noonsAndNights(0.9, 20).busiestLine).toEqual([...from(0, 100), ...from(200, 20)]);
  expect(noonsAndNights(0.9, 0).busiestLine).toEqual(from(0, 100));
  expect(noonsAndNights(0.5, 20).busiestLine).toEqual(from(0, 100));
  // At night, the highest voltage is always that of the grid, and at noon, the lowest one is.
  expect(noonsAndNights(0.9, 20)).toMatchObject({ highestVoltage: from(0, 100), lowestVoltage: from(200, 100) });

  // Half of these are from nights already.
  const mixed = noonsAndNights(1, 20).busiestLine;
  expect(mixed).toHaveLength(100);
  expect(mixed.filter((step) => step >= 200).length).toBeGreaterThan(20);
  const few = mixed.filter((step) => step < 200).length;
  expect(noonsAndNights(1, 60).busiestLine.filter((step) => step < 200)).toEqual(from(0, Math.max(few, 60)));
});

test("a day that comes up again counts only once", () => {
  const network = twoStreets();
  const over: ValuesOverTime = { steps: Int32Array.from({ length: 90 }, (_, i) => i), valuesAt: (step) => Float64Array.of(1 + (step % 30)), positionsAt: () => [0] };
  const [item] = network.loads;
  const power = { list: "loads", item, column: 0, reactiveColumn: 0, size: "pMw", mwPerValue: 5e-5, mvarPerValue: 0, mvarAlways: 0, number: undefined } as const;
  const { busiestLine } = worstStepsFinder(repeatedGrid(network, {}), network, [power], over, { most: 100, ofEachSide: 0 })!([]);
  expect(busiestLine.map(({ step }) => step)).toEqual(Array.from({ length: 30 }, (_, i) => 29 - i));
});
