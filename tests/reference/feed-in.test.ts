import { describe, expect, test } from "vitest";
import { type BatteryInput, type BusId, Network, runTimeSeries, type TransformerModel } from "../../src/index.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";
import { byDay, EVERY, furthest, madeUpYear, sumOf, YEAR } from "./made-up-values.ts";
import { converged, differences } from "./over-time.ts";
import { read } from "./short-circuit-data.ts";

type Battery = Omit<BatteryInput, "bus">;

/** Written by tools/reference/feed_in.py. */
interface FeedIn {
  /** Homes of their own, with what a separate calculation finds for their roofs. Those without a percentage have no limit. */
  readonly homes: ReadonlyArray<{
    readonly roofs: ReadonlyArray<{ readonly kw: number; readonly percent?: number; readonly steady?: boolean }>;
    readonly needs: boolean;
    readonly batteries: readonly Battery[];
    /** For each roof with a limit: what it cannot feed in on each day in kWh, for how many hours, and its power at some steps in kW. */
    readonly expected: ReadonlyArray<{ readonly heldBack: readonly number[]; readonly hours: number; readonly powers: readonly number[] }>;
  }>;
  /** The village of batteries.json with limits, in pandapower or power-grid-model. */
  readonly villages: ReadonlyArray<{
    readonly name: string;
    readonly onPhases: boolean;
    readonly every: number;
    readonly transformerModel: TransformerModel;
    /** The limit of each roof. */
    readonly percents: ReadonlyArray<number | null>;
    readonly batteries: ReadonlyArray<Battery & { readonly bus: number }>;
    readonly expected: {
      /** Lowest and highest voltage in per unit. */
      readonly buses: ReadonlyArray<readonly [number, number]>;
      /** Highest loading in percent, as far as the program counts it in the same way. */
      readonly lines?: readonly number[];
      readonly transformers?: readonly number[];
      /** In MWh: from the grid, back into it, lost, into the batteries, out of them, and held back by limits. */
      readonly energy: readonly number[];
    };
  }>;
}
const { homes, villages } = read<FeedIn>("feed-in.json");

test("limits hold back the same as in a separate calculation", () => {
  const numbers = [...homes.keys()];
  // Each roof at a home has its own clouds.
  const profiles = madeUpYear(numbers, [...numbers, ...numbers.map((i) => i + 20)]);
  const network = new Network();
  network.addBus({ name: "Grid", vnKv: 0.4 });
  network.addExternalGrid({ bus: "Grid" });
  homes.forEach(({ roofs, needs, batteries }, i) => {
    const bus = network.addBus({ name: `Home ${i}`, vnKv: 0.4 });
    network.addSwitch({ bus, toBus: "Grid" });
    if (needs) network.addLoad({ bus, pMw: 0.003, profile: `needed ${i}` });
    roofs.forEach(({ kw, percent, steady }, n) => {
      network.addStaticGenerator({ bus, pMw: kw / 1000, maxFeedInPercent: percent, ...(steady ? {} : { profile: `made ${i + 20 * n}` }) });
    });
    for (const battery of batteries) network.addBattery({ bus, ...battery });
  });
  const limited = [...network.staticGenerators].filter(({ maxFeedInPercent }) => maxFeedInPercent !== undefined);
  const kw = limited.map(() => new Float64Array(YEAR));
  const year = runTimeSeries(network, {
    profiles,
    onMoment({ step, result }) {
      const { staticGenerators } = converged(result);
      limited.forEach(({ id }, i) => (kw[i][step] = staticGenerators[id].pMw * 1000));
    },
  });

  const expected = homes.flatMap((home) => home.expected);
  expect(year.heldBack!.map(({ id }) => id)).toEqual(limited.map(({ id }) => id));
  expected.forEach(({ heldBack, hours, powers }, i) => {
    const { pMw, profile } = limited[i];
    const could = profile === undefined ? new Float64Array(YEAR).fill(pMw * 1000) : profiles.values[profile].map((share) => share * pMw * 1000);
    expect(furthest(byDay(could.map((each, step) => each - kw[i][step])), heldBack)).toBeLessThan(1e-7);
    expect(furthest(kw[i].filter((_, step) => step % EVERY === 0), powers)).toBeLessThan(1e-7);
    const found = year.heldBack![i];
    expect(found.mwh).toBeCloseTo(sumOf(heldBack) / 1000, 8);
    expect(found.percent).toBeCloseTo((100 * sumOf(heldBack)) / sumOf(byDay(could)), 6);
    expect(found.hours).toBe(hours);
    expect(found.sizeMw).toBe(pMw);
  });
  expect(year.energy.heldBackMwh).toBeCloseTo(sumOf(expected.flatMap(({ heldBack }) => heldBack)) / 1000, 7);
}, 30_000);

describe("a village with limits over a year: the same as in another program", () => {
  const file = read<GridFile[]>("single-phase.json").find(({ name }) => name === "village")!;
  const profiles = madeUpYear([...Array(7).keys()]);

  test.each(villages.map((village) => [village.name, village] as const))("%s", (_, { onPhases, every, transformerModel, percents, batteries, expected }) => {
    const { network, busOf } = buildNetwork(file);
    const phase = onPhases ? {} : { phase: undefined };
    const count = [...network.loads].filter((load) => load.phase === undefined).length;
    for (const { id, phase: own } of network.loads) {
      // The chargers come after the homes.
      const number = own === undefined ? id : id - count;
      network.loads.update(id, { profile: `needed ${number % 7}`, ...(own !== undefined && { scaling: 0.2 }), ...phase });
    }
    for (const { id } of network.staticGenerators) {
      network.staticGenerators.update(id, { profile: `made ${id % 7}`, scaling: 1, maxFeedInPercent: percents[id] ?? undefined, ...phase });
    }
    for (const { bus, ...battery } of batteries) network.addBattery({ bus: busOf.get(bus) as BusId, ...battery });

    const year = runTimeSeries(network, { profiles, every, transformerModel, toleranceMva: 1e-10 });
    const { buses, lines, transformers, energy } = year;
    const compared = [...(expected.lines ? lines : []), ...(expected.transformers ? transformers : [])];
    const found = {
      lowestVmPu: buses.map(({ lowest }) => lowest!.value), highestVmPu: buses.map(({ highest }) => highest!.value),
      loadingPercent: compared.map(({ highest }) => highest!.value),
      energyMwh: [
        energy.fromExternalGridsMwh, energy.toExternalGridsMwh, energy.lossesMwh, energy.toBatteriesMwh!, energy.fromBatteriesMwh!,
        energy.heldBackMwh!,
      ],
    };
    expect(year.calculated).toBe(Math.ceil(YEAR / every));
    expect(differences(found, {
      lowestVmPu: expected.buses.map(([lowest]) => lowest), highestVmPu: expected.buses.map(([, highest]) => highest),
      loadingPercent: [...(expected.lines ?? []), ...(expected.transformers ?? [])], energyMwh: expected.energy,
    })).toEqual([]);
  }, 30_000);
});
