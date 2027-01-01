import { describe, expect, test } from "vitest";
import { type BatteryInput, type BusId, Network, runTimeSeries, type TransformerModel } from "../../src/index.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";
import { byDay, EVERY, furthest, madeUpYear, sumOf, YEAR } from "./made-up-values.ts";
import { converged, differences } from "./over-time.ts";
import { read } from "./short-circuit-data.ts";

type Battery = Omit<BatteryInput, "bus">;

/** Written by tools/reference/batteries.py. */
interface Batteries {
  /** Homes of their own, with what a separate calculation finds for their batteries. Equal ones at one home share, others take turns. */
  readonly homes: ReadonlyArray<{
    readonly solarMw: number;
    readonly batteries: readonly Battery[];
    /** Energy on each day in kWh, and the power at some steps in kW. */
    readonly expected: ReadonlyArray<Readonly<Record<"charged" | "discharged" | "powers", readonly number[]>>>;
  }>;
  /** The village of single-phase.json in pandapower or power-grid-model. */
  readonly villages: ReadonlyArray<{
    readonly name: string;
    readonly onPhases: boolean;
    readonly every: number;
    readonly transformerModel: TransformerModel;
    readonly batteries: ReadonlyArray<Battery & { readonly bus: number }>;
    readonly expected: {
      /** Lowest and highest voltage in per unit. */
      readonly buses: ReadonlyArray<readonly [number, number]>;
      /** Highest loading in percent, as far as the program counts it in the same way. */
      readonly lines?: readonly number[];
      readonly transformers?: readonly number[];
      /** In MWh: from the grid, back into it, lost, into the batteries and out of them. */
      readonly energy: readonly number[];
    };
  }>;
}
const { homes, villages } = read<Batteries>("batteries.json");

const profiles = madeUpYear([...homes.keys()]);

test("batteries do the same as in a separate calculation", () => {
  const network = new Network();
  network.addBus({ name: "Grid", vnKv: 0.4 });
  network.addExternalGrid({ bus: "Grid" });
  homes.forEach(({ solarMw, batteries }, i) => {
    const bus = network.addBus({ name: `Home ${i}`, vnKv: 0.4 });
    network.addSwitch({ bus, toBus: "Grid" });
    network.addLoad({ bus, pMw: 0.003, profile: `needed ${i}` });
    network.addStaticGenerator({ bus, pMw: solarMw, profile: `made ${i}` });
    for (const battery of batteries) network.addBattery({ bus, ...battery });
  });
  const kw = Array.from(network.batteries, () => new Float64Array(YEAR));
  const year = runTimeSeries(network, {
    profiles,
    onMoment: ({ step, result }) => converged(result).batteries!.forEach(({ pMw }, i) => (kw[i][step] = pMw * 1000)),
  });
  homes.flatMap(({ expected }) => expected).forEach(({ charged, discharged, powers }, i) => {
    expect(furthest(byDay(kw[i].map((power) => Math.max(0, power))), charged)).toBeLessThan(1e-7);
    expect(furthest(byDay(kw[i].map((power) => Math.max(0, -power))), discharged)).toBeLessThan(1e-7);
    expect(furthest(kw[i].filter((_, step) => step % EVERY === 0), powers)).toBeLessThan(1e-7);
    expect(year.batteries![i].chargedMwh).toBeCloseTo(sumOf(charged) / 1000, 8);
    expect(year.batteries![i].dischargedMwh).toBeCloseTo(sumOf(discharged) / 1000, 8);
  });
}, 30_000);

describe("a village with batteries over a year: the same as in another program", () => {
  const file = read<GridFile[]>("single-phase.json").find(({ name }) => name === "village")!;

  test.each(villages.map((village) => [village.name, village] as const))("%s", (_, { onPhases, every, transformerModel, batteries, expected }) => {
    const { network, busOf } = buildNetwork(file);
    const phase = onPhases ? {} : { phase: undefined };
    const count = [...network.loads].filter((load) => load.phase === undefined).length;
    for (const { id, phase: own } of network.loads) {
      // The chargers come after the homes.
      const number = own === undefined ? id : id - count;
      network.loads.update(id, { profile: `needed ${number % 7}`, ...(own !== undefined && { scaling: 0.2 }), ...phase });
    }
    for (const { id } of network.staticGenerators) network.staticGenerators.update(id, { profile: `made ${id % 7}`, scaling: 1, ...phase });
    for (const { bus, ...battery } of batteries) network.addBattery({ bus: busOf.get(bus) as BusId, ...battery });

    const year = runTimeSeries(network, { profiles, every, transformerModel, toleranceMva: 1e-10 });
    const { buses, lines, transformers, energy } = year;
    const compared = [...(expected.lines ? lines : []), ...(expected.transformers ? transformers : [])];
    const found = {
      lowestVmPu: buses.map(({ lowest }) => lowest!.value), highestVmPu: buses.map(({ highest }) => highest!.value),
      loadingPercent: compared.map(({ highest }) => highest!.value),
      energyMwh: [energy.fromExternalGridsMwh, energy.toExternalGridsMwh, energy.lossesMwh, energy.toBatteriesMwh!, energy.fromBatteriesMwh!],
    };
    expect(year.calculated).toBe(Math.ceil(YEAR / every));
    expect(differences(found, {
      lowestVmPu: expected.buses.map(([lowest]) => lowest), highestVmPu: expected.buses.map(([, highest]) => highest),
      loadingPercent: [...(expected.lines ?? []), ...(expected.transformers ?? [])], energyMwh: expected.energy,
    })).toEqual([]);
  }, 30_000);
});
