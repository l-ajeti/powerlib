import { eliminationOrder } from "../linalg/elimination-order.ts";
import { type ComplexList, factoriseSymmetric, inverseDiagonal } from "../linalg/factorise-symmetric.ts";
import type { BusId, ExternalGrid, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { buildAdmittance } from "./admittance.ts";
import { type BranchEquipment, buildBranches } from "./grid-model.ts";
import { findSupply } from "./supply.ts";

/** The highest current, which switchgear has to survive, or the lowest one, which protection has to notice. */
export type Extreme = "max" | "min";

export interface ShortCircuitCase {
  readonly extreme: Extreme;
  /** How far the voltage in low-voltage grids can be above the nominal one, in percent. */
  readonly lvTolPercent: 6 | 10;
}

/** Stands in for data that the currents do not depend on much. Results list where it was used. */
export const USUAL = { rx: 0.1, endtempDegree: 80 } as const;

/** What a fault at each node meets on its way to all sources together. */
export interface ShortCircuitModel {
  /** Node of each bus, or -1 for a bus that no source reaches. Buses that closed switches join share a node. */
  readonly nodeOfBus: Int32Array;
  /** Impedance in per unit of the voltage of the node. */
  readonly impedance: ComplexList;
  /** The impedance whose resistance and reactance tell how high the first peak is. */
  readonly peakImpedance: ComplexList;
}

/** How far the voltage before the fault can be from the nominal one, as a factor. The standard calls it c. */
export function voltageFactor(vnKv: number, { extreme, lvTolPercent }: ShortCircuitCase): number {
  const isLow = vnKv <= 1;
  if (extreme === "max") return isLow && lvTolPercent === 6 ? 1.05 : 1.1;
  if (!isLow) return 1;
  return lvTolPercent === 6 ? 0.95 : 0.9;
}

/**
 * The share of the grid's frequency at which impedances give the peak. Currents that take different ways fade at
 * different speeds, and at this frequency the impedance of all ways together stands for them best.
 */
const PEAK_FREQUENCY = 0.4;

export function buildShortCircuitModel(network: Network, which: ShortCircuitCase): ShortCircuitModel {
  const { baseMva, buses, externalGrids } = network;
  const supply = findSupply(network);
  const { nodeOfBus } = supply;
  const size = supply.vaUnloaded.length;
  let order: Int32Array | undefined;

  const impedancesAt = (frequency: number): ComplexList => {
    const branches = buildBranches(network, supply, "pi", correctedEquipment(network, which, frequency));
    const [g, b] = [new Float64Array(size), new Float64Array(size)];
    const addSource = (bus: BusId, r: number, x: number): void => {
      const atFrequency = x * frequency;
      const square = r * r + atFrequency * atFrequency;
      const siemensToPu = buses.get(bus).vnKv ** 2 / baseMva;
      g[nodeOfBus[bus]] += (r / square) * siemensToPu;
      b[nodeOfBus[bus]] -= (atFrequency / square) * siemensToPu;
    };
    for (const grid of externalGrids) {
      if (!grid.inService || nodeOfBus[grid.bus] < 0) continue;
      const { r, x } = gridImpedance(grid, buses.get(grid.bus).vnKv, which);
      addSource(grid.bus, r, x);
    }
    const admittance = buildAdmittance(size, branches, g, b);
    order ??= eliminationOrder(admittance.start, admittance.column);
    return inverseDiagonal(factoriseSymmetric(admittance, order));
  };
  const peak = impedancesAt(PEAK_FREQUENCY);
  const peakImpedance = { re: peak.re, im: peak.im.map((x) => x / PEAK_FREQUENCY) };
  return { nodeOfBus, impedance: impedancesAt(1), peakImpedance };
}

/** The impedance in ohm behind which the wider grid has its nominal voltage. */
function gridImpedance(grid: ExternalGrid, vnKv: number, which: ShortCircuitCase): { r: number; x: number } {
  const { sScMaxMva, sScMinMva, rxMax = USUAL.rx, rxMin = rxMax } = grid;
  const [sScMva, rx] = which.extreme === "max" ? [sScMaxMva, rxMax] : [sScMinMva, rxMin];
  const z = (voltageFactor(vnKv, which) * vnKv ** 2) / sScMva!;
  const x = z / Math.hypot(1, rx);
  return { r: rx * x, x };
}

/** Lines and transformers with the values that count in a short circuit, at a share of the grid's frequency. */
function correctedEquipment(network: Network, which: ShortCircuitCase, frequency: number): BranchEquipment {
  const { buses } = network;
  const isMax = which.extreme === "max";

  /** Conductors are hot at the end of a fault, which makes the lowest current even lower. */
  const line = (item: Line): Line => {
    const warmer = isMax ? 1 : 1 + 0.004 * ((item.endtempDegree ?? USUAL.endtempDegree) - 20);
    return {
      ...item,
      rOhmPerKm: item.rOhmPerKm * warmer,
      xOhmPerKm: item.xOhmPerKm * frequency,
      cNfPerKm: 0,
      gUsPerKm: 0,
    };
  };

  /** The short-circuit voltage between two windings and its resistive part, in percent. */
  const windings = (vk: number, vkr: number, lvBusKv: number): [vk: number, vkr: number] => {
    const reactance = Math.sqrt(vk * vk - vkr * vkr);
    const highest = voltageFactor(lvBusKv, { ...which, extreme: "max" });
    // How high the voltage was before the fault depends on the load of the transformer and on its taps. The standard
    // covers both with this correction of the impedance, which it calls K_T.
    const factor = isMax ? (0.95 * highest) / (1 + (0.6 * reactance) / 100) : 1;
    return [Math.sign(vk) * Math.hypot(vkr, reactance * frequency) * factor, vkr * factor];
  };
  const withoutNoLoad = { pfeKw: 0, i0Percent: 0 };

  const transformer = (item: Transformer): Transformer => {
    const [vkPercent, vkrPercent] = windings(item.vkPercent, item.vkrPercent, buses.get(item.lvBus).vnKv);
    return { ...item, ...withoutNoLoad, vkPercent, vkrPercent, tapPos: item.tapNeutral, shiftDegree: 0 };
  };
  const threeWindings = (item: ThreeWindingTransformer): ThreeWindingTransformer => {
    const [vkHvPercent, vkrHvPercent] = windings(item.vkHvPercent, item.vkrHvPercent, buses.get(item.mvBus).vnKv);
    const [vkMvPercent, vkrMvPercent] = windings(item.vkMvPercent, item.vkrMvPercent, buses.get(item.lvBus).vnKv);
    const [vkLvPercent, vkrLvPercent] = windings(item.vkLvPercent, item.vkrLvPercent, buses.get(item.lvBus).vnKv);
    const pairs = { vkHvPercent, vkrHvPercent, vkMvPercent, vkrMvPercent, vkLvPercent, vkrLvPercent };
    return { ...item, ...withoutNoLoad, ...pairs, tapPos: item.tapNeutral, shiftMvDegree: 0, shiftLvDegree: 0 };
  };

  return {
    lines: Array.from(network.lines, line),
    transformers: Array.from(network.transformers, transformer),
    threeWindingTransformers: Array.from(network.threeWindingTransformers, threeWindings),
  };
}
