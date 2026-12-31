import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type Moment, type PowerFlowOptions, runTimeSeries, type TimeSeriesLimits } from "../../src/index.ts";
import { buildNetwork, readGrid } from "./grid-file.ts";
import { BRANCHES, columns, converged, differences, follow, summaryOf, voltagesIn } from "./over-time.ts";

type Rows = ReadonlyArray<ReadonlyArray<number | null>>;

/** A grid over time in pandapower or power-grid-model, written by tools/reference/time_series.py. */
interface Case {
  readonly name: string;
  readonly grid: string;
  readonly steps: number;
  /** The lowest value that loads and generators follow. */
  readonly lowest: number;
  readonly changes: Partial<Record<"loads" | "transformers", ReadonlyArray<{ id: number }>>>;
  readonly settings: PowerFlowOptions;
  readonly limits: TimeSeriesLimits;
  readonly expected: {
    /** Lowest and highest voltage in per unit, hours below and above the limits, and for short times the mean voltage. */
    readonly buses: Rows;
    /** Highest loading in percent, hours above the limit, and losses in MWh. */
    readonly lines?: Rows;
    readonly transformers?: Rows;
    readonly threeWindingTransformers?: Rows;
    /** Hours with something above its limit, and with a voltage that is too low or too high somewhere. */
    readonly hours?: number[];
    readonly energy: number[];
    /** In MW, in the order of the energies. */
    readonly highestPower: number[];
    /** Steps with the highest loading, the lowest and highest voltage, and each highest power. Null if that is not clear. */
    readonly peaks: Array<number | null>;
    /** For each transformer the steps at which its tap moved, and where to. */
    readonly taps?: number[][][];
  };
}
const cases = JSON.parse(readFileSync(new URL("./time-series.json", import.meta.url), "utf8")) as Case[];

/** tools/reference/time_series.py has the same formula. */
function valueAt(step: number, column: number, lowest: number): number {
  const day = Math.sin(2 * Math.PI * (step / 96 + column / 7));
  const quick = Math.sin(1 + column + step * (1.7 + column / 10));
  return lowest + (1 - lowest) * (0.5 + 0.35 * day + 0.15 * quick);
}

test.each(cases.map((item) => [item.name, item] as const))("%s: the same as in another program", (_, item) => {
  const { grid, steps, lowest, changes, settings, limits, expected } = item;
  const { network } = buildNetwork(readGrid(grid));
  follow(network);
  for (const list of ["loads", "transformers"] as const) {
    for (const { id, ...fields } of changes[list] ?? []) network[list].update(id as never, fields);
  }
  const sums = new Float64Array(network.buses.size);
  const taps: number[][][] = Array.from(network.transformers, () => []);
  const watch = ({ step, result: moment }: Moment): void => {
    const { transformers } = converged(moment);
    voltagesIn(converged(moment)).forEach((vm, i) => (sums[i] += vm));
    transformers.forEach(({ tapPos }, i) => {
      if (taps[i].at(-1)?.[1] !== tapPos) taps[i].push([step, tapPos]);
    });
  };
  const profiles = { values: columns(steps, (step, column) => valueAt(step, column, lowest)), stepMinutes: 15 };
  // Reading everything about each moment takes much longer than what a year needs otherwise.
  const result = runTimeSeries(network, { ...settings, limits, profiles, ...(steps < 10_000 && { onMoment: watch }) });

  const lists = BRANCHES.filter((list) => expected[list]);
  const [buses, branches] = [expected.buses, lists.flatMap((list) => expected[list]!)].map((rows) =>
    rows[0].map((_, column) => rows.map((row) => row[column] ?? NaN)));
  const theirs = {
    lowestVmPu: buses[0], highestVmPu: buses[1], hoursBelow: buses[2], hoursAbove: buses[3],
    loadingPercent: branches[0], hoursOverloaded: branches[1], lossesMwh: branches[2], energyMwh: expected.energy,
    highestMw: expected.highestPower.map((mw) => Math.max(0, mw)),
    ...(expected.hours && { hours: expected.hours }), ...(buses[4] && { meanVmPu: buses[4] }),
  };
  expect(result.calculated).toBe(steps);
  expect(differences({ ...summaryOf(result, lists), meanVmPu: Array.from(sums, (sum) => sum / steps) }, theirs)).toEqual([]);
  if (expected.taps) expect(taps).toEqual(expected.taps);

  const { highestLoading, lowestVoltage, highestVoltage, highestPower } = result;
  const peaks = [highestLoading, lowestVoltage, highestVoltage, ...Object.values(highestPower)].map((peak) => peak?.step);
  // Transformers of a grid in power-grid-model are left out there, and one of them can have the highest loading.
  const isKnown = (i: number): boolean => expected.peaks[i] !== null && (i > 0 || expected.hours !== undefined);
  expect(peaks.filter((_, i) => isKnown(i))).toEqual(expected.peaks.filter((_, i) => isKnown(i)));
});

test("these grids cover what matters over time", () => {
  const moves = cases.flatMap(({ expected }) => expected.taps ?? []).reduce((sum, list) => sum + list.length - 1, 0);
  expect(moves).toBeGreaterThan(400);
  expect(cases.filter(({ settings }) => settings.enforceReactiveLimits)).toHaveLength(3);
  expect(cases.filter(({ steps }) => steps === 35_040)).toHaveLength(3);
  const known = cases.flatMap(({ expected }) => expected.peaks.filter((step) => step !== null));
  expect(known.length).toBeGreaterThan(60);
  // Each limit applies for some hours, but not for all of them.
  const hours = cases.flatMap(({ expected }) => (expected.hours ? [expected.hours] : []));
  for (const kind of [0, 1, 2]) expect(hours.some((counted) => counted[kind] > 0 && counted[kind] < 1500 / 4)).toBe(true);
});
