import type { GridInput } from "../../src/index.ts";

/** A correct grid with at least one of everything, written out in full so that any value can be spoiled. */
export const TOWN = {
  name: "Town",
  frequencyHz: 50,
  buses: [
    { name: "National grid", vnKv: 110 },
    { name: "Substation", vnKv: 20 },
    { name: "Market", vnKv: 20 },
    { name: "Solar park", vnKv: 20 },
    { name: "Station", vnKv: 0.4 },
    { name: "Mill", vnKv: 0.4 },
  ],
  externalGrids: [{ name: "Supply", bus: "National grid", vmPu: 1.02 }],
  lines: [
    { name: "Overhead line", fromBus: "Substation", toBus: "Market", lengthKm: 8, rOhmPerKm: 0.194, xOhmPerKm: 0.337, cNfPerKm: 11.25, maxIKa: 0.47, df: 1 },
    { name: "Solar cable", fromBus: "Market", toBus: "Solar park", lengthKm: 4.5, rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 },
    { name: "Street cable", fromBus: "Station", toBus: "Mill", lengthKm: 0.2, rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261, maxIKa: 0.27 },
  ],
  transformers: [
    {
      name: "Main transformer", hvBus: "National grid", lvBus: "Substation", snMva: 25, vnHvKv: 110, vnLvKv: 20,
      vkPercent: 12, vkrPercent: 0.41, pfeKw: 14, i0Percent: 0.07, shiftDegree: 150,
      tapSide: "hv", tapPos: -2, tapNeutral: 0, tapMin: -9, tapMax: 9, tapStepPercent: 1.5,
    },
    {
      name: "Local transformer", hvBus: "Market", lvBus: "Station", snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4,
      vkPercent: 6, vkrPercent: 1.425, pfeKw: 1.35, i0Percent: 0.3375, shiftDegree: 150,
      tapSide: "hv", tapPos: 0, tapNeutral: 0, tapMin: -2, tapMax: 2, tapStepPercent: 2.5,
    },
  ],
  loads: [
    { name: "Town load", bus: "Market", pMw: 4, qMvar: 1.2 },
    { name: "Mill load", bus: "Mill", pMw: 0.05, qMvar: 0.01 },
  ],
  staticGenerators: [{ name: "Solar", bus: "Solar park", pMw: 3, qMvar: 0 }],
  generators: [{ name: "Power plant", bus: "Substation", pMw: 5, vmPu: 1.01, minQMvar: -10, maxQMvar: 15 }],
  shunts: [{ name: "Capacitor", bus: "Substation", qMvar: -1 }],
  switches: [{ name: "Solar switch", bus: "Market", line: "Solar cable", closed: true }],
} satisfies GridInput;
