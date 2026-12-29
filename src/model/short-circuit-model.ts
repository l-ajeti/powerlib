import { add, type Complex, inverse, scale, subtract, times } from "../linalg/complex.ts";
import { eliminationOrder } from "../linalg/elimination-order.ts";
import {
  type ComplexList, factoriseSymmetric, type Factors, inverseColumn, inverseDiagonal,
} from "../linalg/factorise-symmetric.ts";
import type { BusId, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import { buildAdmittance } from "./admittance.ts";
import { type BranchEquipment, buildBranches } from "./grid-model.ts";
import { highestVoltageFactor, type ShortCircuitCase, USUAL } from "./short-circuit-case.ts";
import { findSources, findUnits, inverterCurrents, type PowerStationUnit, type Source } from "./short-circuit-sources.ts";
import { findSupply, isMachine, type Supply } from "./supply.ts";

/** What a fault at each node meets on its way to all sources together. */
export interface ShortCircuitModel {
  /** Node of each bus, or -1 for a bus that no source reaches. Buses that closed switches join share a node. */
  readonly nodeOfBus: Int32Array;
  readonly openEnds: readonly OpenEnd[];
  /** Impedance in per unit of the voltage of the node. */
  readonly impedance: ComplexList;
  /** The impedance whose resistance and reactance tell how high the first peak is. */
  readonly peakImpedance: ComplexList;
  /** What inverters add to the current, as the power in MVA that it would carry at the nominal voltage. */
  readonly inverterMva: Float64Array;
  /** The generators with a transformer of their own, by node. Their rated voltage drives a fault right at them. */
  readonly unitAt: ReadonlyMap<number, PowerStationUnit>;
}

/** The far end of a line that is open only there. It still has voltage, so a fault can happen at it too. */
export interface OpenEnd {
  readonly line: Line;
  /** The bus that the line would lead to. */
  readonly bus: BusId;
  readonly node: number;
}

/**
 * The share of the grid's frequency at which impedances give the peak. Currents that take different ways fade at
 * different speeds, and at this frequency the impedance of all ways together stands for them best.
 */
const PEAK_FREQUENCY = 0.4;

export function buildShortCircuitModel(network: Network, which: ShortCircuitCase): ShortCircuitModel {
  const { baseMva, buses, lines } = network;
  const supply = findSupply(network, isMachine);
  const { nodeOfBus, from } = supply;
  const openEnds = connectOpenEnds(network, supply);
  const size = supply.vaUnloaded.length + openEnds.length;
  const units = findUnits(network, supply, which);
  const sources = findSources(network, supply, which, units);
  let order: Int32Array | undefined;

  const impedancesAt = (frequency: number): Impedances => {
    const branches = buildBranches(network, supply, "pi", correctedEquipment(network, which, frequency, units));
    const admittanceOf = ({ bus, r, x, rFading }: Source): Complex =>
      scale(inverse([frequency === 1 ? r : rFading, x * frequency]), buses.get(bus).vnKv ** 2 / baseMva);
    const [g, b] = [new Float64Array(size), new Float64Array(size)];
    for (const source of sources) {
      const [real, imaginary] = admittanceOf(source);
      g[nodeOfBus[source.bus]] += real;
      b[nodeOfBus[source.bus]] += imaginary;
    }
    const admittance = buildAdmittance(size, branches, g, b);
    order ??= eliminationOrder(admittance.start, admittance.column);
    const changes = units.map(({ transformer, source, correction, ownCorrection }): UnitChange => {
      const branch = lines.size + transformer.id;
      const { y } = branches;
      const entry = (i: number): Complex => scale([y[8 * branch + i], y[8 * branch + i + 1]], correction - 1);
      return {
        node: nodeOfBus[source.bus],
        hvNode: from[branch],
        own: add(entry(6), scale(admittanceOf(source), 1 / ownCorrection - 1 / correction)),
        across: entry(2),
        hv: entry(0),
      };
    });
    return withUnits(factoriseSymmetric(admittance, order), changes);
  };

  const { diagonal: impedance, column } = impedancesAt(1);
  const { re, im } = impedancesAt(PEAK_FREQUENCY).diagonal;
  const peakImpedance = { re, im: im.map((x) => x / PEAK_FREQUENCY) };

  const inverterMva = new Float64Array(size);
  if (which.extreme === "max") {
    for (const [node, mva] of inverterCurrents(network, supply)) {
      const between = column(node);
      for (let i = 0; i < size; i++) inverterMva[i] += mva * sizeOf(between, i);
    }
    for (let i = 0; i < size; i++) inverterMva[i] /= sizeOf(impedance, i);
  }
  const unitAt = new Map(units.map((unit) => [nodeOfBus[unit.generator.bus], unit]));
  return { nodeOfBus, openEnds, impedance, peakImpedance, inverterMva, unitAt };
}

/** Gives each open end a node of its own, after those of the buses. */
function connectOpenEnds(network: Network, { vaUnloaded, from, to }: Supply): OpenEnd[] {
  const openEnds: OpenEnd[] = [];
  for (const line of network.lines) {
    const { id, fromBus, toBus } = line;
    if (from[id] < 0 === to[id] < 0) continue;
    const [ends, bus] = from[id] < 0 ? [from, fromBus] : [to, toBus];
    ends[id] = vaUnloaded.length + openEnds.length;
    openEnds.push({ line, bus, node: ends[id] });
  }
  return openEnds;
}

const at = ({ re, im }: ComplexList, i: number): Complex => [re[i], im[i]];
const sizeOf = ({ re, im }: ComplexList, i: number): number => Math.sqrt(re[i] * re[i] + im[i] * im[i]);

/** The impedances that a fault at each node meets. */
interface Impedances {
  /** To all sources together. */
  readonly diagonal: ComplexList;
  /** Between the fault and one node: how much a current into that node changes the voltage at the fault. */
  column(node: number): ComplexList;
}

/**
 * How the admittances differ for a fault right at a generator with a transformer of its own. The standard corrects the
 * impedances of the two separately there.
 */
interface UnitChange {
  /** The node of the generator, and the one on the other side of its transformer. */
  readonly node: number;
  readonly hvNode: number;
  readonly own: Complex;
  readonly across: Complex;
  readonly hv: Complex;
}

/**
 * The impedances of a grid, which is a little different for faults at the nodes of some generators.
 *
 * Such a change only concerns the two nodes n and h. With S for the impedances between them and D for the change, the
 * impedances from n and h to any other node become (1 + S * D)^-1 times what they were.
 */
function withUnits(factors: Factors, changes: readonly UnitChange[]): Impedances {
  const diagonal = inverseDiagonal(factors);
  const ONE: Complex = [1, 0];
  const rows = changes.map(({ node, hvNode, own, across, hv }) => {
    const [nn, nh, hh] = [at(diagonal, node), at(inverseColumn(factors, node), hvNode), at(diagonal, hvNode)];
    const a = add(ONE, add(times(nn, own), times(nh, across)));
    const b = add(times(nn, across), times(nh, hv));
    const c = add(times(nh, own), times(hh, across));
    const d = add(ONE, add(times(nh, across), times(hh, hv)));
    const perDeterminant = inverse(subtract(times(a, d), times(b, c)));
    const [share, hvShare] = [times(d, perDeterminant), scale(times(b, perDeterminant), -1)];
    return { node, hvNode, share, hvShare, impedance: add(times(share, nn), times(hvShare, nh)) };
  });
  for (const { node, impedance } of rows) [diagonal.re[node], diagonal.im[node]] = impedance;
  return {
    diagonal,
    column: (from) => {
      const column = inverseColumn(factors, from);
      const changed = rows.map(({ node, hvNode, share, hvShare }) =>
        add(times(share, at(column, node)), times(hvShare, at(column, hvNode))),
      );
      rows.forEach(({ node }, i) => ([column.re[node], column.im[node]] = changed[i]));
      return column;
    },
  };
}

/** Lines and transformers with the values that count in a short circuit, at a share of the grid's frequency. */
function correctedEquipment(
  network: Network, which: ShortCircuitCase, frequency: number, units: readonly PowerStationUnit[],
): BranchEquipment {
  const { buses } = network;
  const isMax = which.extreme === "max";
  const unitOf = new Map(units.map((unit) => [unit.transformer.id, unit]));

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

  /**
   * How high the voltage was before the fault depends on the load of a transformer and on its taps. The standard covers
   * both with this factor for its impedance, which it calls K_T. It takes a reactance that belongs to a real rating.
   */
  const usualCorrection = (item: Transformer | ThreeWindingTransformer, vk: number, vkr: number, lvKv: number): number =>
    isMax && hasLimit(item)
      ? (0.95 * highestVoltageFactor(lvKv, which)) / (1 + (0.6 * Math.sqrt(vk * vk - vkr * vkr)) / 100)
      : 1;
  /** The short-circuit voltage between two windings and its resistive part, in percent. */
  const windings = (vk: number, vkr: number, correction: number): [vk: number, vkr: number] => {
    const reactance = Math.sqrt(vk * vk - vkr * vkr);
    return [Math.sign(vk) * Math.hypot(vkr, reactance * frequency) * correction, vkr * correction];
  };
  const withoutNoLoad = { pfeKw: 0, i0Percent: 0 };

  const transformer = (item: Transformer): Transformer => {
    const { vkPercent: vk, vkrPercent: vkr } = item;
    const correction = unitOf.get(item.id)?.correction ?? usualCorrection(item, vk, vkr, buses.get(item.lvBus).vnKv);
    const [vkPercent, vkrPercent] = windings(vk, vkr, correction);
    return { ...item, ...withoutNoLoad, vkPercent, vkrPercent, tapPos: item.tapNeutral, shiftDegree: 0 };
  };
  const threeWindings = (item: ThreeWindingTransformer): ThreeWindingTransformer => {
    const pair = (vk: number, vkr: number, lvKv: number) => windings(vk, vkr, usualCorrection(item, vk, vkr, lvKv));
    const [mvKv, lvKv] = [buses.get(item.mvBus).vnKv, buses.get(item.lvBus).vnKv];
    const [vkHvPercent, vkrHvPercent] = pair(item.vkHvPercent, item.vkrHvPercent, mvKv);
    const [vkMvPercent, vkrMvPercent] = pair(item.vkMvPercent, item.vkrMvPercent, lvKv);
    const [vkLvPercent, vkrLvPercent] = pair(item.vkLvPercent, item.vkrLvPercent, lvKv);
    const pairs = { vkHvPercent, vkrHvPercent, vkMvPercent, vkrMvPercent, vkLvPercent, vkrLvPercent };
    return { ...item, ...withoutNoLoad, ...pairs, tapPos: item.tapNeutral, shiftMvDegree: 0, shiftLvDegree: 0 };
  };

  return {
    lines: Array.from(network.lines, line),
    transformers: Array.from(network.transformers, transformer),
    threeWindingTransformers: Array.from(network.threeWindingTransformers, threeWindings),
  };
}
