import { describe, expect, test } from "vitest";
import { Network, type StaticGeneratorInput } from "../../src/index.ts";
import { type InverterLevels, inverterLevels, levelBelow, mostMvarOf, withoutCurves } from "../../src/inverter-levels.ts";
import { type RepeatedGrid, repeatedGrid } from "../../src/moments.ts";
import type { Moves } from "../../src/solver/repeated-solver.ts";
import type { PowerOnPhases, ValuesOverTime } from "../../src/worst-steps.ts";
import { randomNumbers } from "./random-numbers.ts";

const EXACT = { toleranceMva: 1e-12 };
const OFF = [0, 0] as const;

/** A street with a home at its first house, and a roof at each one. */
function street(...roofs: ReadonlyArray<Partial<StaticGeneratorInput>>): Network {
  const network = new Network();
  network.addBus({ name: "Village", vnKv: 0.4 });
  network.addExternalGrid({ bus: "Village", vmPu: 1.03 });
  roofs.forEach((roof, i) => {
    network.addBus({ name: `House ${i}`, vnKv: 0.4 });
    network.addLine({
      fromBus: i === 0 ? "Village" : `House ${i - 1}`, toBus: `House ${i}`, lengthKm: 0.15, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0,
      r0OhmPerKm: 0.8, x0OhmPerKm: 0.3, maxIKa: 0.27,
    });
    network.addStaticGenerator({ name: `Roof ${i}`, bus: `House ${i}`, pMw: 0.01, phase: "L1", qCurve: "Q(V)", ...roof });
  });
  network.addLoad({ name: "Home", bus: "House 0", pMw: 0.01, phase: "L2" });
  return network;
}

/** The home follows the first column, and each roof has one of its own. A value of 1 is 10 kW. */
function powersOf(network: Network): PowerOnPhases[] {
  const common = { size: "pMw", mwPerValue: 0.01, mvarPerValue: 0, mvarAlways: 0, number: undefined } as const;
  return [
    { ...common, list: "loads", item: network.loads.get("Home"), column: 0, reactiveColumn: 0 },
    ...[...network.staticGenerators].map((item, i): PowerOnPhases => ({ ...common, list: "staticGenerators", item, column: 1 + i, reactiveColumn: 1 + i })),
  ];
}
const over = (values: ReadonlyArray<readonly number[]>): ValuesOverTime =>
  ({ steps: Int32Array.from(values.keys()), valuesAt: (step) => Float64Array.from(values[step]), positionsAt: () => [] });

function levelsOf(network: Network, values: ReadonlyArray<readonly number[]>): { levels: InverterLevels; grid: RepeatedGrid } {
  const [grid, powers] = [repeatedGrid(network, EXACT), powersOf(network)];
  grid.follow(powers);
  return { levels: inverterLevels(grid, powers, over(values)), grid };
}
const close = (numbers: readonly number[], digits = 10): unknown[] => numbers.map((number) => expect.closeTo(number, digits));

describe("levels", () => {
  // The first roof faces east, and the second one west. From the night with the most power drawn to the sunniest noon, it is 30 kW.
  const nights = [0, 0.25, 0.5, 0.75, 1].map((home) => [home, ...OFF]);
  const noons = [0.25, 0.5, 0.75, 1].map((sun) => [0, sun, sun]);
  const [mornings, evenings] = [[0.5, 1].map((sun) => [0, sun, 0]), [[0, 0, 0.5]]];
  const values = [...nights, ...noons, ...mornings, ...evenings];

  test("are for steps with the same inverters on, and there are more of them where the power is further apart", () => {
    const { levels: { count, at } } = levelsOf(street({}, {}), values);
    // Nights from 10 kW drawn to nothing, noons from 5 to 20 kW, mornings from 5 to 10 kW, and one evening.
    expect(count).toBe(2 + 3 + 2 + 1);
    expect([...at]).toEqual(close([1, 0.75, 0.5, 0.25, 0, 2, 2 + 2 / 3, 3 + 1 / 3, 4, 5, 6, 7]));
  });

  test("have a typical step, for which the closest ones count the most", () => {
    const { levels: { meansOf } } = levelsOf(street({}, {}), values);
    const means = meansOf((i) => Float64Array.from(values[i])).map((mean) => [...mean!]);
    // No inverter is on that is off at all steps there.
    expect(means[0].slice(1)).toEqual(OFF);
    expect(means[0][0]).toBeGreaterThan(0.9);
    expect(means[1][0]).toBeLessThan(0.1);
    expect(means[4][1]).toBeGreaterThan(0.95);
    expect(means.slice(5)).toEqual([...mornings, ...evenings]);
    expect(means[3][1]).toBeCloseTo((0.5 + 0.75) / 2, 10);
  });

  test("are those of a similar group if only few steps have the same inverters on", () => {
    // Each time, one more roof has sun. There are more such groups than levels.
    const count = 18;
    const suns = Array.from({ length: count }, (_, i) => [0.01 * i, ...Array.from({ length: count }, (_, k) => (k <= i ? 1 / (i + 1) : 0))]);
    const { levels } = levelsOf(street(...suns.map(() => ({}))), [...suns, ...suns.slice(0, 16)]);
    expect(levels.count).toBe(16);
    expect([...levels.at]).toEqual([...Array(16).keys(), 15, 15, ...Array(16).keys()]);
    // What is typical there does not change because of those.
    const means = levels.meansOf((i) => Float64Array.of(i));
    expect([...means[15]!]).toEqual([(15 + count + 15) / 2]);
  });

  test("end where the steps of the similar group end, however much or little power there is", () => {
    const count = 18;
    const sunOnAllBut = (one: number | undefined, sun: number): number[] => [0, ...Array.from({ length: count }, (_, k) => (k === one ? 0 : sun))];
    const usual = Array.from({ length: 21 }, (_, i) => sunOnAllBut(undefined, 0.5 + 0.025 * i));
    // Too many groups for levels of their own. At the last two steps, there is less and more sun than at all usual ones.
    const rare = Array.from({ length: count }, (_, one) => sunOnAllBut(one, one < count - 2 ? 0.8 : one === count - 2 ? 0.4 : 1.2));
    const { levels: { count: all, at } } = levelsOf(street(...rare.map(() => ({}))), [...usual, ...rare]);
    expect({ all, first: at[0], last: at[usual.length - 1] }).toEqual({ all: 16, first: 0, last: 3 });
    expect([...at.slice(-2)]).toEqual([0, 3]);
  });

  test("always are at least one, even if the power never changes", () => {
    const { levels: { count, at } } = levelsOf(street({}), [[1, 1], [1, 1]]);
    expect({ count, at: [...at] }).toEqual({ count: 1, at: [0, 0] });
  });

  test("do not depend on inverters that leave the voltage alone", () => {
    const { levels: { count, at } } = levelsOf(street({}, { qCurve: "cosPhi(P)" }, { inService: false }), [[0, 1, 1, 1], [0, 1, 0, 1], [0, 1, 1, 0]]);
    expect({ count, at: [...at] }).toEqual({ count: 5, at: [4, 0, 0] });
  });

  test("get calculated with the curves, and say what a little more power changes there", () => {
    const network = street({}, {});
    const { levels, grid } = levelsOf(network, values);
    const alone = repeatedGrid(network, EXACT);
    alone.follow(powersOf(network));
    for (const [level, mean] of levels.meansOf((i) => Float64Array.from(values[i])).entries()) {
      const { voltages, respond } = levels.calculate(level)!;
      expect(alone.solveAt(mean!, [])).toBeUndefined();
      expect([...voltages.vm]).toEqual(close([...alone.solver.vm]));
      const { nodeCount, nodeOfBus, baseMva } = grid.model;
      const p = new Float64Array(nodeCount);
      // On the phase of the home.
      p[nodeOfBus[network.loads.get("Home").bus] + 1] = (-3 * 0.01) / baseMva;
      const moves: Moves = { vm: new Float64Array(nodeCount), re: new Float64Array(nodeCount), im: new Float64Array(nodeCount) };
      respond(p, new Float64Array(nodeCount), moves);
      const [before, more] = [alone.solver.vm.slice(), 1e-4];
      expect(alone.solveAt(mean!.map((value, column) => (column === 0 ? value + more : value)), [])).toBeUndefined();
      expect([...moves.vm]).toEqual(close([...alone.solver.vm.map((vm, node) => (vm - before[node]) / more)], 4));
    }
  });

  test("do not change a solution, whatever was calculated before", () => {
    const network = street({}, {}, {}, {});
    const random = randomNumbers(5);
    const some = Array.from({ length: 200 }, () => [random(), ...Array.from({ length: 4 }, () => (random() < 0.5 ? 0 : 2 * random()))]);
    const { levels, grid } = levelsOf(network, some);
    const alone = repeatedGrid(network, EXACT);
    alone.follow(powersOf(network));
    for (const one of some) {
      expect(levels.solve(one, [])).toEqual({ positions: [] });
      expect(alone.solveAt(one, [])).toBeUndefined();
      expect([...grid.solver.vm]).toEqual(close([...alone.solver.vm]));
    }
  });
});

test("a step is between two levels", () => {
  expect(levelBelow(3)).toEqual({ level: 3, share: 0 });
  expect(levelBelow(2.75)).toEqual({ level: 2, share: 0.75 });
});

test("the most reactive power of an inverter is that of its curve", () => {
  const own = [[[0.9, 0.3], [1.1, -0.2]], [[1, 0], [1.1, -0.4]]] as const;
  const network = street(
    { snMva: 0.02 }, ...own.map((qCurve) => ({ snMva: 0.02, qCurve })), { qCurve: "cosPhi(P)" }, { qCurve: undefined }, { inService: false });
  const [usual, both, onlyDraws, ...others] = Array.from(network.staticGenerators, mostMvarOf);
  expect(usual).toBeCloseTo(0.02 * Math.sqrt(1 - 0.9 ** 2), 12);
  expect(both).toBeCloseTo(0.02 * 0.3, 12);
  expect(onlyDraws).toBeCloseTo(0.02 * 0.4, 12);
  expect(others).toEqual([0, 0, 0]);
});

test("a copy without curves still says what those inverters can do", () => {
  // With a curve, qMvar does not count. It must not count without the curve either.
  const network = street({ qMvar: 0.004 }, {}, { qCurve: "cosPhi(P)" }, { inService: false });
  const before = JSON.stringify(network);
  // The power of the second roof never changes.
  const [home, first, , third, fourth] = powersOf(network);
  const { grid, powers } = withoutCurves(network, [home, first, third, fourth]);
  expect(Array.from(grid.staticGenerators, ({ qCurve }) => qCurve)).toEqual([undefined, undefined, "cosPhi(P)", "Q(V)"]);
  expect(Array.from(grid.staticGenerators, ({ qMvar }) => qMvar)).toEqual([0, 0, 0, 0]);
  expect(JSON.stringify(network)).toBe(before);
  const mostMvar = 0.01 * Math.sqrt(1 - 0.9 ** 2);
  expect(powers.slice(0, 4)).toEqual([home, { ...first, item: { ...first.item, qCurve: undefined }, mostMvar: expect.closeTo(mostMvar, 12) }, third, fourth]);
  expect(powers.slice(4)).toMatchObject([{ item: { name: "Roof 1", qCurve: undefined }, mwPerValue: 0, mostMvar: expect.closeTo(mostMvar, 12) }]);
});
