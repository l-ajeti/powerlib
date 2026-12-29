import { describe, expect, test } from "vitest";
import { type GridInput, Network, runShortCircuit } from "../../src/index.ts";

/*
 * Faults from one line to earth for each way to connect the windings of a transformer. The grids and the currents, which
 * come from PowerFactory, are those in pandapower's own tests (test_1ph.py). Its licence is in PANDAPOWER-LICENSE.
 */

/** Two transformers in parallel, with long cables behind them. */
const twoWindings = (vectorGroup: string): GridInput => {
  const cable = {
    rOhmPerKm: 0.122, xOhmPerKm: 0.112, cNfPerKm: 304, endtempDegree: 70, r0OhmPerKm: 0.244, x0OhmPerKm: 0.336, c0NfPerKm: 2000,
  };
  return {
    buses: [110, 20, 20, 20].map((vnKv, i) => ({ name: String(i + 1), vnKv })),
    externalGrids: [{ bus: "1", sScMaxMva: 100, sScMinMva: 100, rxMax: 0.35, x0xMax: 1, r0x0Max: 0.4 }],
    transformers: [{
      hvBus: "1", lvBus: "2", snMva: 25, vnHvKv: 110, vnLvKv: 20, vkPercent: 11.2, vkrPercent: 0.282, parallel: 2, vectorGroup,
      vk0Percent: 5, vkr0Percent: 0.4, mag0Percent: 1000, mag0Rx: 0.4, si0HvPartial: 0.9,
    }],
    lines: [
      { ...cable, fromBus: "2", toBus: "3", lengthKm: 10 },
      { ...cable, fromBus: "3", toBus: "4", lengthKm: 15 },
    ],
  };
};

const threeWindings = (vectorGroup: string): GridInput => ({
  buses: [380, 110, 30].map((vnKv, i) => ({ name: String(i + 1), vnKv })),
  externalGrids: [{ bus: "1", sScMaxMva: 1000, rxMax: 0.1, x0xMax: 1, r0x0Max: 0.1 }],
  threeWindingTransformers: [{
    hvBus: "1", mvBus: "2", lvBus: "3", snHvMva: 350, snMvMva: 350, snLvMva: 50, vnHvKv: 400, vnMvKv: 120, vnLvKv: 30,
    vkHvPercent: 21, vkrHvPercent: 0.26, vkMvPercent: 7, vkrMvPercent: 0.16, vkLvPercent: 10, vkrLvPercent: 0.16, vectorGroup,
    vk0HvPercent: 44.1, vkr0HvPercent: 0.26, vk0MvPercent: 6.2996, vkr0MvPercent: 0.03714, vk0LvPercent: 6.2996,
    vkr0LvPercent: 0.03714,
    // PowerFactory lets no current through the core. Without a delta winding, that has to be said.
    mag0Percent: 1e9,
  }],
});

function expectCurrents(grid: GridInput, extreme: "max" | "min", known: readonly number[]): void {
  const { buses, warnings } = runShortCircuit(Network.fromJSON(grid), { fault: "1ph", case: extreme });
  buses.forEach(({ name, ikssKa }, i) => expect(Math.abs(ikssKa - known[i]), `bus ${name}`).toBeLessThan(1e-6));
  // These cables have more capacitance to earth than in total, which no real one has.
  expect(warnings.filter((text) => !text.includes("c0NfPerKm"))).toEqual([]);
}

describe("two windings", () => {
  test.each([
    ["Yy", [0.52209347337, 0.74400073149, 0.74563682772, 0.81607276962]],
    ["Yyn", [0.52209347337, 2.5145986133, 1.6737892808, 1.1117955913]],
    ["Yd", [0.52209347337, 0.74400073149, 0.74563682772, 0.81607276962]],
    ["YNy", [0.6291931171, 0.74400073149, 0.74563682772, 0.81607276962]],
    ["YNyn", [0.62623661918, 2.9829679356, 1.8895041867, 1.2075537026]],
    ["YNd", [0.75701600162, 0.74400073149, 0.74563682772, 0.81607276962]],
    ["Dy", [0.52209347337, 0.74400073149, 0.74563682772, 0.81607276962]],
    ["Dyn", [0.52209347337, 3.5054043285, 2.1086590382, 1.2980120038]],
    ["Dd", [0.52209347337, 0.74400073149, 0.74563682772, 0.81607276962]],
  ])("%s, highest currents", (group, known) => expectCurrents(twoWindings(group), "max", known));

  test.each([
    ["Yy", [0.52209345151, 0.66680074537, 0.66803609106, 0.72571559085]],
    ["Yyn", [0.52209345151, 2.40601861813, 1.54211362172, 0.99258179645]],
    ["YNy", [0.62305132639, 0.66680074537, 0.66803609106, 0.72571559085]],
    ["YNyn", [0.62019004941, 2.9061534829, 1.75300032937, 1.07961489722]],
    ["YNd", [0.7537263107, 0.66680074537, 0.66803609106, 0.72571559085]],
    ["Dyn", [0.52209345151, 3.42429321754, 1.94906060941, 1.15434123431]],
  ])("%s, lowest currents", (group, known) => expectCurrents(twoWindings(group), "min", known));
});

describe("three windings", () => {
  test.each([
    ["Ddd", [1.5193429, 0, 0]],
    ["Ddy", [1.5193429, 0, 0]],
    ["Yyy", [1.5193429, 0, 0]],
    ["YNyd", [1.783257, 0, 0]],
    ["YNdy", [1.7937647, 0, 0]],
    ["Yynd", [1.5193429, 3.339398, 0]],
    ["Ydyn", [1.5193429, 0, 8.836452]],
    ["YNynd", [1.783257, 3.499335, 0]],
    ["YNdyn", [1.7937647, 0, 9.04238714]],
    ["YNdd", [1.843545, 0, 0]],
    ["YNyy", [1.5193429, 0, 0]],
    ["Dynyn", [1.51934281, 3.4130868, 8.86290334]],
  ])("%s", (group, known) => expectCurrents(threeWindings(group), "max", known));
});
