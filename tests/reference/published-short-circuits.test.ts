import { describe, expect, test } from "vitest";
import { type GridInput, Network, runShortCircuit, type ShortCircuitBusResult } from "../../src/index.ts";

/*
 * The two example grids with the results that IEC TR 60909-4 publishes for them. The numbers are those in pandapower's own
 * tests (test_iec60909_4.py and test_sgen.py), and its licence is in PANDAPOWER-LICENSE.
 */

const kaToMva = (ka: number, kv: number): number => Math.sqrt(3) * ka * kv;

const LINE = { rOhmPerKm: 0.12, xOhmPerKm: 0.39, cNfPerKm: 0, endtempDegree: 80 };
const LARGE = {
  snHvMva: 350, snMvMva: 350, snLvMva: 50, vnHvKv: 400, vnMvKv: 120, vnLvKv: 30, vkHvPercent: 21, vkrHvPercent: 0.26,
  vkMvPercent: 7, vkrMvPercent: 0.16, vkLvPercent: 10, vkrLvPercent: 0.16, pfeKw: 0, i0Percent: 0,
};
const SMALL = {
  snHvMva: 31.5, snMvMva: 31.5, snLvMva: 31.5, vnHvKv: 115, vnMvKv: 10.5, vnLvKv: 10.5, vkHvPercent: 12, vkrHvPercent: 0.5,
  vkMvPercent: 12, vkrMvPercent: 0.5, vkLvPercent: 12, vkrLvPercent: 0.5, pfeKw: 0, i0Percent: 0,
};
const MOTOR = { bus: "7", vnKv: 10, rx: 0.1, pnMechMw: 2, cosPhi: 0.89, efficiencyNPercent: 96.8, lrcPu: 5.2 };

/** Two external grids, two power stations with a transformer of their own, a generator without one, and three motors. */
const GRID: GridInput = {
  buses: Object.entries({
    1: 380, 2: 110, 3: 110, 4: 110, 5: 110, 6: 10, 7: 10, 8: 30, HG1: 20, HG2: 10, T5: 10, T6: 10, H: 30,
  }).map(([name, vnKv]) => ({ name, vnKv })),
  externalGrids: [
    { bus: "1", sScMaxMva: kaToMva(38, 380), sScMinMva: kaToMva(3.8, 380), rxMax: 0.1 },
    { bus: "5", sScMaxMva: kaToMva(16, 110), sScMinMva: kaToMva(1.6, 110), rxMax: 0.1 },
  ],
  lines: [
    { ...LINE, fromBus: "2", toBus: "3", lengthKm: 20 },
    { ...LINE, fromBus: "3", toBus: "4", lengthKm: 10 },
    { ...LINE, fromBus: "2", toBus: "5", lengthKm: 5, parallel: 2 },
    { ...LINE, fromBus: "5", toBus: "3", lengthKm: 10, rOhmPerKm: 0.096, xOhmPerKm: 0.388 },
    { ...LINE, fromBus: "5", toBus: "4", lengthKm: 15, xOhmPerKm: 0.386 },
    { ...LINE, fromBus: "6", toBus: "7", lengthKm: 1, rOhmPerKm: 0.082, xOhmPerKm: 0.086 },
  ],
  transformers: [
    {
      name: "T1", hvBus: "4", lvBus: "HG1", snMva: 150, vnHvKv: 115, vnLvKv: 21, vkPercent: 16, vkrPercent: 0.5, pfeKw: 0,
      i0Percent: 0, oltc: true,
    },
    {
      name: "T2", hvBus: "3", lvBus: "HG2", snMva: 100, vnHvKv: 120, vnLvKv: 10.5, vkPercent: 12, vkrPercent: 0.5, pfeKw: 0,
      i0Percent: 0, oltc: false,
    },
  ],
  threeWindingTransformers: [
    { ...LARGE, hvBus: "1", mvBus: "2", lvBus: "H" },
    { ...LARGE, hvBus: "1", mvBus: "2", lvBus: "8" },
    { ...SMALL, hvBus: "5", mvBus: "6", lvBus: "T5" },
    { ...SMALL, hvBus: "5", mvBus: "6", lvBus: "T6" },
  ],
  generators: [
    {
      name: "G1", bus: "HG1", pMw: 127.5, snMva: 150, vnKv: 21, xdssPu: 0.14, rdssOhm: 0.002, cosPhi: 0.85,
      powerStationTrafo: "T1",
    },
    {
      name: "G2", bus: "HG2", pMw: 90, snMva: 100, vnKv: 10.5, xdssPu: 0.16, rdssOhm: 0.005, cosPhi: 0.9, pgPercent: 7.5,
      powerStationTrafo: "T2",
    },
    { name: "G3", bus: "6", pMw: 0, snMva: 10, vnKv: 10.5, xdssPu: 0.1, rdssOhm: 0.018, cosPhi: 0.8 },
  ],
  motors: [{ ...MOTOR, pnMechMw: 5, cosPhi: 0.88, efficiencyNPercent: 97.5, lrcPu: 5 }, MOTOR, MOTOR],
};

/** In kA, for buses 1 to 8 and then the terminals of both power stations. */
const PUBLISHED: Array<["3ph" | "2ph", "max" | "min", keyof ShortCircuitBusResult, number[]]> = [
  ["3ph", "max", "ikssKa", [40.6447, 31.7831, 19.673, 16.2277, 33.1894, 37.5629, 25.5895, 13.5778, 52.4438, 80.572]],
  ["3ph", "max", "ipKa", [100.5677, 80.6079, 45.8111, 36.8427, 83.4033, 98.1434, 51.6899, 36.9227]],
  ["2ph", "max", "ikssKa", [35.1994, 27.5249, 17.0373, 14.0536, 28.7429, 32.5304, 22.1611, 11.7586, 45.4177, 69.7774]],
  ["2ph", "max", "ipKa", [87.0941, 69.8085, 39.6736, 31.9067, 72.2294, 84.9946, 44.7648, 31.976, 118.0221, 182.1389]],
  ["3ph", "min", "ikssKa", [5.0257, 12.0645, 10.2108, 9.382, 11.6761, 27.7655, 18.393, 10.9024, 44.431, 67.8216]],
];

describe("the example grid", () => {
  const network = Network.fromJSON(GRID);

  test.each(PUBLISHED)("%s %s: %s is as published", (fault, extreme, field, published) => {
    const { buses, warnings, assumptions } = runShortCircuit(network, { fault, case: extreme });
    // They have four decimals, and the last one can be off by one.
    published.forEach((value, i) => expect(Math.abs((buses[i][field] as number) - value), buses[i].name).toBeLessThan(1.5e-4));
    expect([warnings, assumptions]).toEqual([[], []]);
  });

  test("gives something else if the power stations count as separate generators and transformers", () => {
    const apart = Network.fromJSON({ ...GRID, generators: GRID.generators!.map((item) => ({ ...item, powerStationTrafo: undefined })) });
    const { buses } = runShortCircuit(apart);
    const off = PUBLISHED[0][3].map((value, i) => Math.abs(buses[i].ikssKa / value - 1));
    expect(Math.max(...off)).toBeGreaterThan(0.01);
  });
});

test("the wind farm with full-size converters is as published", () => {
  const cable = (fromBus: string, toBus: string, lengthKm: number) =>
    ({ fromBus, toBus, lengthKm, rOhmPerKm: 0.211, xOhmPerKm: 0.122, cNfPerKm: 0 });
  const farm = Network.fromJSON({
    buses: Array.from({ length: 14 }, (_, i) => ({ name: String(i + 1), vnKv: i === 0 ? 110 : 20 })),
    externalGrids: [{ bus: "1", sScMaxMva: kaToMva(10.5, 110), rxMax: 0.1 }],
    transformers: [{
      hvBus: "1", lvBus: "2", snMva: 31.5, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.6, pfeKw: 0, i0Percent: 0,
    }],
    lines: [
      { ...cable("2", "3", 13.1), rOhmPerKm: 0.0681, xOhmPerKm: 0.102, parallel: 2 },
      cable("3", "4", 1.1), cable("4", "5", 0.55), cable("3", "6", 0.79), cable("6", "7", 0.17), cable("7", "8", 0.4),
      cable("7", "9", 0.55), cable("3", "10", 0.95), cable("10", "11", 0.24), cable("11", "12", 0.29),
      cable("11", "14", 0.15), cable("12", "13", 0.495),
    ],
    staticGenerators: ["4", "5", "6", "8", "9", "10", "12", "13", "3", "14"].map((bus) => ({ bus, pMw: 0, snMva: 2.5, k: 1.3 })),
  });
  const { buses, warnings, assumptions } = runShortCircuit(farm);
  expect(buses.map(({ ikssKa }) => Number(ikssKa.toFixed(3)))).toEqual([
    10.671, 8.387, 6.161, 5.728, 5.522, 5.852, 5.787, 5.633, 5.577, 5.797, 5.708, 5.6, 5.419, 5.651,
  ]);
  expect([warnings, assumptions]).toEqual([[], []]);
});
