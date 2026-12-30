import { describe, expect, test } from "vitest";
import {
  type GridInput, Network, runShortCircuit, type ShortCircuitBusResult, type StaticGeneratorInput,
} from "../../src/index.ts";

/*
 * The three example grids with the results that IEC TR 60909-4 publishes for them. The numbers are those in pandapower's own
 * tests (test_iec60909_4.py, test_sgen.py and test_1ph.py), and its licence is in PANDAPOWER-LICENSE.
 */

const kaToMva = (ka: number, kv: number): number => Math.sqrt(3) * ka * kv;

const LINE = { rOhmPerKm: 0.12, xOhmPerKm: 0.39, cNfPerKm: 0, endtempDegree: 80 };
const LARGE = {
  snHvMva: 350, snMvMva: 350, snLvMva: 50, vnHvKv: 400, vnMvKv: 120, vnLvKv: 30, vkHvPercent: 21, vkrHvPercent: 0.26,
  vkMvPercent: 7, vkrMvPercent: 0.16, vkLvPercent: 10, vkrLvPercent: 0.16, pfeKw: 0, i0Percent: 0,
  vk0HvPercent: 44.1, vk0MvPercent: 6.299627, vk0LvPercent: 6.299627, vkr0HvPercent: 0.26, vkr0MvPercent: 0.03714286,
  vkr0LvPercent: 0.03714286,
};
const SMALL = {
  snHvMva: 31.5, snMvMva: 31.5, snLvMva: 31.5, vnHvKv: 115, vnMvKv: 10.5, vnLvKv: 10.5, vkHvPercent: 12, vkrHvPercent: 0.5,
  vkMvPercent: 12, vkrMvPercent: 0.5, vkLvPercent: 12, vkrLvPercent: 0.5, pfeKw: 0, i0Percent: 0,
  vk0HvPercent: 12, vk0MvPercent: 12, vk0LvPercent: 12, vkr0HvPercent: 0.5, vkr0MvPercent: 0.5, vkr0LvPercent: 0.5,
};
const MOTOR = { bus: "7", vnKv: 10, rx: 0.1, pnMechMw: 2, cosPhi: 0.89, efficiencyNPercent: 96.8, lrcPu: 5.2 };

/** Two external grids, two power stations with a transformer of their own, a generator without one, and three motors. */
const GRID: GridInput = {
  buses: Object.entries({
    1: 380, 2: 110, 3: 110, 4: 110, 5: 110, 6: 10, 7: 10, 8: 30, HG1: 20, HG2: 10, T5: 10, T6: 10, H: 30,
  }).map(([name, vnKv]) => ({ name, vnKv })),
  externalGrids: [
    { bus: "1", sScMaxMva: kaToMva(38, 380), sScMinMva: kaToMva(3.8, 380), rxMax: 0.1, x0xMax: 3, r0x0Max: 0.15 },
    { bus: "5", sScMaxMva: kaToMva(16, 110), sScMinMva: kaToMva(1.6, 110), rxMax: 0.1, x0xMax: 3.3, r0x0Max: 0.2 },
  ],
  lines: [
    { ...LINE, fromBus: "2", toBus: "3", lengthKm: 20, r0OhmPerKm: 0.32, x0OhmPerKm: 1.26 },
    { ...LINE, fromBus: "3", toBus: "4", lengthKm: 10, r0OhmPerKm: 0.32, x0OhmPerKm: 1.26 },
    { ...LINE, fromBus: "2", toBus: "5", lengthKm: 5, parallel: 2, r0OhmPerKm: 0.52, x0OhmPerKm: 1.86 },
    {
      ...LINE, fromBus: "5", toBus: "3", lengthKm: 10, rOhmPerKm: 0.096, xOhmPerKm: 0.388, r0OhmPerKm: 0.22, x0OhmPerKm: 1.1,
    },
    { ...LINE, fromBus: "5", toBus: "4", lengthKm: 15, xOhmPerKm: 0.386, r0OhmPerKm: 0.22, x0OhmPerKm: 1.1 },
    {
      ...LINE, fromBus: "6", toBus: "7", lengthKm: 1, rOhmPerKm: 0.082, xOhmPerKm: 0.086, r0OhmPerKm: 0.082, x0OhmPerKm: 0.086,
    },
  ],
  transformers: [
    {
      name: "T1", hvBus: "4", lvBus: "HG1", snMva: 150, vnHvKv: 115, vnLvKv: 21, vkPercent: 16, vkrPercent: 0.5, pfeKw: 0,
      i0Percent: 0, oltc: true, vectorGroup: "YNd", vk0Percent: 15.2, vkr0Percent: 0.5, xnHvOhm: 22,
    },
    {
      name: "T2", hvBus: "3", lvBus: "HG2", snMva: 100, vnHvKv: 120, vnLvKv: 10.5, vkPercent: 12, vkrPercent: 0.5, pfeKw: 0,
      i0Percent: 0, oltc: false, vectorGroup: "Yd",
    },
  ],
  threeWindingTransformers: [
    { ...LARGE, hvBus: "1", mvBus: "2", lvBus: "H", vectorGroup: "YNyd", rnHvOhm: 0 },
    { ...LARGE, hvBus: "1", mvBus: "2", lvBus: "8", vectorGroup: "Yynd", rnMvOhm: 0 },
    { ...SMALL, hvBus: "5", mvBus: "6", lvBus: "T5", vectorGroup: "Yyd" },
    { ...SMALL, hvBus: "5", mvBus: "6", lvBus: "T6", vectorGroup: "Yynd", xnMvOhm: 100 },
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
const PUBLISHED: Array<["3ph" | "2ph" | "1ph", "max" | "min", keyof ShortCircuitBusResult, number[]]> = [
  ["3ph", "max", "ikssKa", [40.6447, 31.7831, 19.673, 16.2277, 33.1894, 37.5629, 25.5895, 13.5778, 52.4438, 80.572]],
  ["3ph", "max", "ipKa", [100.5677, 80.6079, 45.8111, 36.8427, 83.4033, 98.1434, 51.6899, 36.9227]],
  ["2ph", "max", "ikssKa", [35.1994, 27.5249, 17.0373, 14.0536, 28.7429, 32.5304, 22.1611, 11.7586, 45.4177, 69.7774]],
  ["2ph", "max", "ipKa", [87.0941, 69.8085, 39.6736, 31.9067, 72.2294, 84.9946, 44.7648, 31.976, 118.0221, 182.1389]],
  ["3ph", "min", "ikssKa", [5.0257, 12.0645, 10.2108, 9.382, 11.6761, 27.7655, 18.393, 10.9024, 44.431, 67.8216]],
  ["1ph", "max", "ikssKa", [24.6526, 15.9722, 10.4106, 9.0498, 17.0452, 0.0634, 0.0633, 0, 0, 0]],
  ["1ph", "max", "ipKa", [60.9982, 40.5086, 24.2424, 20.5464, 42.8337, 0.1656, 0.1279, 0, 0, 0]],
];

describe("the example grid", () => {
  const network = Network.fromJSON(GRID);

  test.each(PUBLISHED)("%s %s: %s is as published", (fault, extreme, field, published) => {
    const { buses, warnings, assumptions } = runShortCircuit(network, { fault, case: extreme });
    // They have four decimals, and the last one can be off by one.
    published.forEach((value, i) => expect(Math.abs((buses[i][field] as number) - value), buses[i].name).toBeLessThan(1.5e-4));
    expect(warnings).toEqual([]);
    const ofGenerators = 'a star point without a connection to earth for Generator "G1", Generator "G2" and Generator "G3".';
    expect(assumptions).toEqual(fault === "1ph" ? [ofGenerators] : []);
  });

  test("gives something else if the power stations count as separate generators and transformers", () => {
    const apart = Network.fromJSON({ ...GRID, generators: GRID.generators!.map((item) => ({ ...item, powerStationTrafo: undefined })) });
    const { buses } = runShortCircuit(apart);
    const off = PUBLISHED[0][3].map((value, i) => Math.abs(buses[i].ikssKa / value - 1));
    expect(Math.max(...off)).toBeGreaterThan(0.01);
  });
});

describe("the wind farm", () => {
  const cable = (fromBus: string, toBus: string, lengthKm: number) =>
    ({ fromBus, toBus, lengthKm, rOhmPerKm: 0.211, xOhmPerKm: 0.122, cNfPerKm: 0 });
  /** Ten wind turbines at these buses, each with a transformer of its own that its data includes. */
  const PLACES = ["4", "5", "6", "8", "9", "10", "12", "13", "3", "14"];
  const INVERTER = { snMva: 2.5, k: 1.3 };
  const DOUBLY_FED = { snMva: 2.5, generatorType: "async_doubly_fed", maxIkKa: 0.388, kappa: 1.7, rx: 0.1 } as const;

  test.each<[string, (place: number) => Omit<StaticGeneratorInput, "bus" | "pMw">, number[]]>([
    ["with full-size converters", () => INVERTER,
      [10.671, 8.387, 6.161, 5.728, 5.522, 5.852, 5.787, 5.633, 5.577, 5.797, 5.708, 5.6, 5.419, 5.651]],
    ["with doubly fed generators", () => DOUBLY_FED,
      [10.745, 9.045, 6.978, 6.385, 6.095, 6.568, 6.478, 6.262, 6.184, 6.513, 6.394, 6.247, 5.993, 6.313]],
    ["with five of each", (place) => (place < 5 ? DOUBLY_FED : INVERTER),
      [10.713, 8.734, 6.57, 6.078, 5.834, 6.232, 6.157, 5.976, 5.91, 6.124, 6.015, 5.884, 5.666, 5.946]],
  ])("%s is as published", (_farm, turbineAt, published) => {
    const { buses, warnings, assumptions } = runShortCircuit(Network.fromJSON({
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
      staticGenerators: PLACES.map((bus, place) => ({ bus, pMw: 0, ...turbineAt(place) })),
    }));
    published.forEach((value, i) => expect(Math.abs(buses[i].ikssKa - value), buses[i].name).toBeLessThan(5.01e-4));
    expect([warnings, assumptions]).toEqual([[], []]);
  });
});

test("faults to earth in the 400 V grid are as published", () => {
  const { buses, warnings, assumptions } = runShortCircuit(Network.fromJSON({
    buses: Object.entries({ Q: 20, T2LV: 0.4, F1: 0.4, F2: 0.4, L: 0.4, F3: 0.4 }).map(([name, vnKv]) => ({ name, vnKv })),
    externalGrids: [{ bus: "Q", sScMaxMva: kaToMva(10, 20), rxMax: 0.1, x0xMax: 1, r0x0Max: 0.1 }],
    transformers: [
      {
        hvBus: "Q", lvBus: "F1", snMva: 0.63, vnHvKv: 20, vnLvKv: 0.41, vkPercent: 4, vkrPercent: 1.031746, vectorGroup: "YNyn",
        vk0Percent: 3.8136322, vkr0Percent: 1.031746, mag0Percent: 10_000, si0HvPartial: 0.9, rnHvOhm: 0,
      },
      {
        hvBus: "Q", lvBus: "T2LV", snMva: 0.4, vnHvKv: 20, vnLvKv: 0.41, vkPercent: 4, vkrPercent: 1.15, vectorGroup: "Dyn",
        vk0Percent: 3.8169284, vkr0Percent: 1.15,
      },
    ],
    lines: [
      { from: "F1", to: "F2", km: 0.01, r: 0.077, x: 0.079, r0: 0.2849, x0: 0.14299, parallel: 2 },
      { from: "T2LV", to: "F2", km: 0.004, r: 0.208, x: 0.068, r0: 0.87984, x0: 0.08228, parallel: 2 },
      { from: "F2", to: "L", km: 0.02, r: 0.271, x: 0.087, r0: 0.813, x0: 0.38802 },
      { from: "L", to: "F3", km: 0.05, r: 0.3704, x: 0.297, r0: 0.7408, x0: 0.891 },
    ].map(({ from, to, km, r, x, r0, x0, parallel }) => {
      const perKm = { rOhmPerKm: r, xOhmPerKm: x, r0OhmPerKm: r0, x0OhmPerKm: x0, cNfPerKm: 0 };
      return { fromBus: from, toBus: to, lengthKm: km, parallel, ...perKm };
    }),
  }), { fault: "1ph" });
  const known = [10.05957231, 34.467353142, 35.53066312, 34.89135137, 16.362586813, 5.0321033105];
  known.forEach((value, i) => expect(Math.abs(buses[i].ikssKa / value - 1), buses[i].name).toBeLessThan(1e-6));
  expect([warnings, assumptions]).toEqual([[], []]);
});
