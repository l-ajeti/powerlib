import { expect, test } from "vitest";
import {
  type ConvergedPowerFlow, type Network, type PowerFlowOptions, runPowerFlow, runTimeSeries, type TimeSeriesLimits,
} from "../../src/index.ts";
import { hasLimit } from "../../src/network/has-limit.ts";
import { randomNumbers } from "../unit/random-numbers.ts";
import { buildNetwork, readGrid } from "./grid-file.ts";
import { BRANCHES, columns, converged, differences, follow, type Summary, summaryOf, voltagesIn } from "./over-time.ts";
import { READY } from "./ready.ts";

const LIMITS: TimeSeriesLimits = { loadingPercent: 60, vmLowerPu: 0.98, vmUpperPu: 1.02 };

/** Sums up hours in the simplest way. */
function addUp(moments: readonly ConvergedPowerFlow[], network: Network): Summary {
  const loadings = (moment: ConvergedPowerFlow): number[] =>
    BRANCHES.flatMap((list) => moment[list].map(({ loadingPercent }) => loadingPercent ?? NaN));
  const [voltage, loading] = [moments.map(voltagesIn), moments.map(loadings)];
  const ofEach = (rows: number[][], sumUp: (values: number[]) => number): number[] =>
    rows[0].map((_, i) => sumUp(rows.map((row) => row[i])));
  const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
  const count = (isWrong: (value: number) => boolean) => (values: number[]): number => values.filter(isWrong).length;
  const isOverloaded = (percent: number): boolean => percent > LIMITS.loadingPercent;
  const isLow = (vm: number): boolean => vm < LIMITS.vmLowerPu;
  const isHigh = (vm: number): boolean => vm > LIMITS.vmUpperPu;
  const isLimited = [
    ...Array.from(network.lines, (line) => hasLimit(line, network.buses.get(line.fromBus).vnKv)),
    ...Array.from([...network.transformers, ...network.threeWindingTransformers], (item) => hasLimit(item)),
  ];
  return {
    lowestVmPu: ofEach(voltage, (values) => Math.min(...values)),
    highestVmPu: ofEach(voltage, (values) => Math.max(...values)),
    hoursBelow: ofEach(voltage, count(isLow)),
    hoursAbove: ofEach(voltage, count(isHigh)),
    loadingPercent: ofEach(loading, (values) => Math.max(...values)),
    hoursOverloaded: ofEach(loading, count(isOverloaded)),
    lossesMwh: ofEach(moments.map((moment) => BRANCHES.flatMap((list) => moment[list].map(({ plMw }) => plMw))), sum),
    hours: [
      loading.filter((row) => row.some((percent, i) => isLimited[i] && isOverloaded(percent))).length,
      voltage.filter((row) => row.some(isLow)).length,
      voltage.filter((row) => row.some(isHigh)).length,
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

test.each([
  ...grids.map((name) => [name, "", {}] as const),
  ...WITH_LIMITS.map((name) => [name, " with reactive limits", { enforceReactiveLimits: true }] as const),
])("%s%s: every moment of a time series is the same as when calculated alone", (name, _, more) => {
  const { network, ...file } = buildNetwork(readGrid(name));
  const options: PowerFlowOptions = { ...file.options, ...more };
  follow(network);
  const random = randomNumbers(network.buses.size);
  // One of these grids is close to what it can carry, and one is large.
  const spread = name === "case300" ? 0.02 : 0.35;
  const steps = name === "case1354pegase" ? 4 : 24;
  const profiles = { values: columns(steps, () => 1.05 - spread * (1 + random())), stepMinutes: 60 };
  const voltages: number[][] = [];
  const result = runTimeSeries(network, {
    ...options, profiles, limits: LIMITS, onMoment: ({ result: moment }) => void voltages.push(voltagesIn(converged(moment))),
  });
  expect(voltages).toHaveLength(steps);
  const alone = voltages.map((_, step) => converged(runPowerFlow(result.networkAt(step), options)));
  expect(alone.flatMap((moment, step) => differences({ lowestVmPu: voltages[step] }, { lowestVmPu: voltagesIn(moment) }))).toEqual([]);
  expect(differences(summaryOf(result), addUp(alone, network))).toEqual([]);
});
