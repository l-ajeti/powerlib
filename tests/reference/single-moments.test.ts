import { expect, test } from "vitest";
import {
  type ConvergedPowerFlow, type Network, type PowerFlowOptions, runPowerFlow, runTimeSeries, type TimeSeriesLimits,
} from "../../src/index.ts";
import { hasPhases } from "../../src/model/phases.ts";
import { hasLimit } from "../../src/network/has-limit.ts";
import { randomNumbers } from "../unit/random-numbers.ts";
import { buildNetwork, type GridFile, readGrid } from "./grid-file.ts";
import { BRANCHES, columns, converged, differences, follow, onPhasesOf, type Summary, summaryOf, voltagesIn } from "./over-time.ts";
import { READY } from "./ready.ts";
import { read } from "./short-circuit-data.ts";

const LIMITS: TimeSeriesLimits = { loadingPercent: 60, vmLowerPu: 0.98, vmUpperPu: 1.02, unbalancePercent: 1 };

/** Sums up hours in the simplest way. */
function addUp(moments: readonly ConvergedPowerFlow[], network: Network): Summary {
  const loadings = (moment: ConvergedPowerFlow): number[] =>
    BRANCHES.flatMap((list) => moment[list].map(({ loadingPercent }) => loadingPercent ?? NaN));
  const [lowest, highest] = [Math.min, Math.max].map((pick) => moments.map((moment) => onPhasesOf(moment, pick)));
  const loading = moments.map(loadings);
  const unbalance = moments.map(({ buses }) => buses.map(({ energised, unbalancePercent = NaN }) => (energised ? unbalancePercent : NaN)));
  const ofEach = (rows: number[][], sumUp: (values: number[]) => number): number[] =>
    rows[0].map((_, i) => sumUp(rows.map((row) => row[i])));
  const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
  const count = (isWrong: (value: number) => boolean) => (values: number[]): number => values.filter(isWrong).length;
  const isOverloaded = (percent: number): boolean => percent > LIMITS.loadingPercent;
  const isLow = (vm: number): boolean => vm < LIMITS.vmLowerPu;
  const isHigh = (vm: number): boolean => vm > LIMITS.vmUpperPu;
  const isUneven = (percent: number): boolean => percent > LIMITS.unbalancePercent;
  const isLimited = [
    ...Array.from(network.lines, (line) => hasLimit(line, network.buses.get(line.fromBus).vnKv)),
    ...Array.from([...network.transformers, ...network.threeWindingTransformers], (item) => hasLimit(item)),
  ];
  return {
    lowestVmPu: ofEach(lowest, (values) => Math.min(...values)),
    highestVmPu: ofEach(highest, (values) => Math.max(...values)),
    hoursBelow: ofEach(lowest, count(isLow)),
    hoursAbove: ofEach(highest, count(isHigh)),
    unbalancePercent: ofEach(unbalance, (values) => Math.max(...values)),
    hoursUnbalanced: ofEach(unbalance, count(isUneven)),
    loadingPercent: ofEach(loading, (values) => Math.max(...values)),
    hoursOverloaded: ofEach(loading, count(isOverloaded)),
    lossesMwh: ofEach(moments.map((moment) => BRANCHES.flatMap((list) => moment[list].map(({ plMw }) => plMw))), sum),
    hours: [
      loading.filter((row) => row.some((percent, i) => isLimited[i] && isOverloaded(percent))).length,
      lowest.filter((row) => row.some(isLow)).length,
      highest.filter((row) => row.some(isHigh)).length,
      unbalance.filter((row) => row.some(isUneven)).length,
    ],
    energyMwh: ofEach(moments.map(({ totals, generators, externalGrids }) => {
      const generated = sum(generators.map(({ pMw }) => pMw));
      const [supplied, taken] = [1, -1].map((sign) => sum(externalGrids.map(({ pMw }) => Math.max(0, sign * pMw))));
      const others = totals.generationMw - generated - supplied + taken;
      return [totals.loadMw, totals.unsuppliedLoadMw, others, generated, supplied, taken, totals.shuntMw, totals.lossesMw];
    }), sum),
  };
}

// Some small grids have nothing that could follow values.
const grids = READY.filter((name) => {
  const file = readGrid(name);
  return ["loads", "staticGenerators", "generators"].some((list) => (file[list] as unknown[]).length > 0);
});
const WITH_LIMITS = ["case14", "case30", "case_ieee30", "case39", "case57", "case118"];

/** Calculates a grid over time and then each moment alone. Returns what is different. */
function compare(network: Network, options: PowerFlowOptions, values: () => number, steps: number): string[] {
  follow(network);
  const profiles = { values: columns(steps, values), stepMinutes: 60 };
  const found: number[][][] = [];
  const noteVoltages = (moment: ConvergedPowerFlow): number[][] => [voltagesIn(moment), onPhasesOf(moment, Math.min), onPhasesOf(moment, Math.max)];
  const result = runTimeSeries(network, {
    ...options, profiles, limits: LIMITS, onMoment: ({ result: moment }) => void found.push(noteVoltages(converged(moment))),
  });
  expect(found).toHaveLength(steps);
  const alone = found.map((_, step) => converged(runPowerFlow(result.networkAt(step), options)));
  const atEachStep = alone.flatMap((moment, step) => noteVoltages(moment).flatMap((voltages, i) => {
    return differences({ lowestVmPu: found[step][i] }, { lowestVmPu: voltages });
  }));
  return [...atEachStep, ...differences(summaryOf(result), addUp(alone, network))];
}

test.each([
  ...grids.map((name) => [name, "", {}] as const),
  ...WITH_LIMITS.map((name) => [name, " with reactive limits", { enforceReactiveLimits: true }] as const),
])("%s%s: every moment of a time series is the same as when calculated alone", (name, _, more) => {
  const { network, options } = buildNetwork(readGrid(name));
  const random = randomNumbers(network.buses.size);
  // One of these grids is close to what it can carry, and one is large.
  const spread = name === "case300" ? 0.02 : 0.35;
  const steps = name === "case1354pegase" ? 4 : 24;
  expect(compare(network, { ...options, ...more }, () => 1.05 - spread * (1 + random()), steps)).toEqual([]);
});

/** Every third of them. Together they have all that the calculation with phases treats in a way of its own. */
const onPhases = read<GridFile[]>("random-single-phase.json").filter((_, i) => i % 3 === 0);

test.each(onPhases.map((grid, i) => [grid.name, grid, i] as const))("%s: the same with equipment on a single phase", (_name, grid, i) => {
  const { network, options } = buildNetwork(grid);
  // Inverters that react to the voltage of their own phase, and taps that move.
  if (i % 2 === 0) for (const { id } of network.staticGenerators) network.staticGenerators.update(id, { qCurve: id % 2 === 0 ? "Q(V)" : "cosPhi(P)" });
  if (i % 3 === 0) {
    const taps = { controlSide: "lv", vmLowerPu: 0.99, vmUpperPu: 1.01, tapMin: -4, tapMax: 4 } as const;
    for (const { id } of network.transformers) network.transformers.update(id, taps);
    for (const { id, tapSide } of network.threeWindingTransformers) if (tapSide === "hv") network.threeWindingTransformers.update(id, taps);
  }
  // Neutrals that carry more or less than the phases.
  if (i % 4 === 1) for (const { id } of network.lines) network.lines.update(id, { neutralPercent: 40 + 20 * (id % 5) });
  expect(hasPhases(network)).toBe(true);
  // Everything here is small, so the usual tolerance would already show in the sixth digit.
  const random = randomNumbers(i + 1);
  expect(compare(network, { ...options, toleranceMva: 1e-11 }, () => (1 + random()) / 2, 12)).toEqual([]);
});
