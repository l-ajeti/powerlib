import { eliminationOrder } from "../linalg/elimination-order.ts";
import type { BusId, Line, Phase, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { labelOf, listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { type AdmittanceMatrix, type Branches, buildAdmittance, openEnd, withoutOpenEnds } from "./admittance.ts";
import { loadsAndBatteries } from "./batteries.ts";
import { writeLine } from "./line.ts";
import { drawnParts } from "./loads.ts";
import { hasPhases, phaseAdmittance, PHASES, type Sequences, THIRD_OF_A_TURN } from "./phases.ts";
import { activeMva, fedInAt, type Inverter, mvarAt, pointsOf } from "./q-curve.ts";
import { ratedMvaOf } from "./rated-power.ts";
import { findSupply, type Supply } from "./supply.ts";
import { firstPairOf, writeThreeWindings } from "./three-windings.ts";
import { radians, type TransformerModel, writeTransformer } from "./transformer.ts";
import { buildZeroSequence } from "./zero-sequence.ts";

/** Power is fixed, voltage follows. */
export const PQ = 0;
/** A generator holds the voltage. */
export const PV = 1;
/** An external grid or a slack generator holds the voltage and angle. */
export const SLACK = 2;

/**
 * The network reduced to nodes and branches in per unit, ready to solve.
 *
 * If anything is on a single phase, each place has three nodes, one for each phase. To a solver, they are like any others. All
 * powers then are in per unit of a third of baseMva, so what is spread evenly has the same number on each phase as before.
 */
export interface GridModel {
  readonly baseMva: number;
  readonly nodeCount: number;
  /**
   * Node of each bus, or -1 for a bus without supply. Buses that closed switches join share a node. With three nodes, this is
   * the one for L1, and those for L2 and L3 come right after it.
   */
  readonly nodeOfBus: Int32Array;
  /** PQ, PV or SLACK for each node. */
  readonly type: Uint8Array;
  /** Voltage to start from. PV and SLACK nodes hold it. */
  readonly vmStart: Float64Array;
  /** Angle to start from in radians. SLACK nodes hold it. */
  readonly vaStart: Float64Array;
  /** Angle of each node as long as no power flows, in radians. Transformers shift it. */
  readonly vaUnloaded: Float64Array;
  /**
   * Known generation minus load at each node, as far as it is the same at any voltage. Shunts are part of the admittance
   * matrix instead.
   */
  readonly p: Float64Array;
  readonly q: Float64Array;
  /** The same for loads with a constant current, at 1 pu. It changes in proportion to the voltage. */
  readonly pI: Float64Array;
  readonly qI: Float64Array;
  /** The same for loads with a constant impedance, at 1 pu. It changes with the square of the voltage. */
  readonly pZ: Float64Array;
  readonly qZ: Float64Array;
  /** The inverters at each node whose reactive power goes by the voltage in a way of its own. */
  readonly inverters: ReadonlyArray<readonly Inverter[] | undefined>;
  /** Lowest and highest reactive power of the generators at each PV node together. Infinite where there is no limit. */
  readonly qMin: Float64Array;
  readonly qMax: Float64Array;
  /**
   * The lines, then the transformers, then the pairs of windings of each transformer with three. They join places, so with
   * three nodes at each, place 5 has the nodes 15, 16 and 17.
   */
  readonly branches: Branches;
  readonly admittance: AdmittanceMatrix;
  /** All nodes, in the order that makes solving fast. */
  readonly order: Int32Array;
  /** What the admittance matrix is made of if each phase has nodes of its own. Otherwise undefined. */
  readonly sequences: Sequences | undefined;
}

/** Something at a bus, maybe on a single phase. */
export interface Placed {
  readonly bus: BusId;
  readonly phase?: Phase | "unknown" | undefined;
}

/** The nodes that something is connected to. It needs supply there. While its phase is unknown, it is on all three. */
export function nodesOf({ nodeOfBus, sequences }: Pick<GridModel, "nodeOfBus" | "sequences">, { bus, phase }: Placed): readonly number[] {
  const first = nodeOfBus[bus];
  if (sequences === undefined) return [first];
  return phase === undefined || phase === "unknown" ? [first, first + 1, first + 2] : [first + PHASES.indexOf(phase)];
}

/** All known generation minus load at a node with this voltage. */
export const knownP = ({ p, pI, pZ }: GridModel, node: number, vm: number): number =>
  p[node] + vm * (pI[node] + vm * pZ[node]);
export const knownQ = ({ q, qI, qZ, inverters }: GridModel, node: number, vm: number): number =>
  q[node] + vm * (qI[node] + vm * qZ[node]) + fedInAt(inverters[node], vm);

export function buildGridModel(
  network: Network, transformerModel: TransformerModel = "t", enforceReactiveLimits = false,
): GridModel {
  const { baseMva } = network;
  const supply = findSupply(network);
  const branches = buildBranches(network, supply, transformerModel);
  const usual = buildAdmittance(supply.vaUnloaded.length, branches, ...shuntsIn(network, supply));
  const sequences = hasPhases(network) ? { usual, zero: buildZeroSequence(network, supply) } : undefined;
  const perPlace = sequences === undefined ? 1 : 3;
  const nodeCount = perPlace * usual.size;
  const nodeOfBus = sequences === undefined ? supply.nodeOfBus : supply.nodeOfBus.map((place) => (place < 0 ? -1 : 3 * place));
  const vaUnloaded = sequences === undefined ? supply.vaUnloaded : Float64Array.from({ length: nodeCount }, (_, node) => {
    return supply.vaUnloaded[Math.floor(node / 3)] - (node % 3) * THIRD_OF_A_TURN;
  });
  const busAt = (node: number): string => {
    const buses = [...network.buses].filter(({ id }) => nodeOfBus[id] === node);
    const labels = buses.map(({ id, name }) => labelOf("Bus", id, name));
    return labels.length === 1 ? labels[0] : `${listed(labels)}, which closed switches join`;
  };

  const type = new Uint8Array(nodeCount);
  const vmStart = new Float64Array(nodeCount).fill(1);
  const holdVoltage = (node: number, vmPu: number, newType: number): void => {
    if (type[node] !== PQ && vmStart[node] !== vmPu) {
      throw new NetworkError(`Two different voltages are held at ${busAt(node)}: ${vmStart[node]} and ${vmPu} pu.`);
    }
    vmStart[node] = vmPu;
    type[node] = Math.max(type[node], newType);
  };

  const [p, q, pI, qI, pZ, qZ] = Array.from({ length: 6 }, () => new Float64Array(nodeCount));
  const qMin = new Float64Array(nodeCount);
  const qMax = new Float64Array(nodeCount);
  const nodesAt = (item: Placed): readonly number[] => nodesOf({ nodeOfBus, sequences }, item);
  /** Adds the power that something feeds in, in MW or Mvar. */
  const addPower = (sums: Float64Array, item: Placed, power: number): void => {
    if (perPlace === 1) {
      sums[nodeOfBus[item.bus]] += power / baseMva;
      return;
    }
    const nodes = nodesAt(item);
    for (const node of nodes) sums[node] += (power * (perPlace / nodes.length)) / baseMva;
  };
  const active = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOfBus[item.bus] >= 0;

  for (const grid of network.externalGrids) {
    if (!active(grid)) continue;
    const nodes = nodesAt(grid);
    if (vaUnloaded[nodes[0]] !== radians(grid.vaDegree)) {
      const angles = `${degrees(vaUnloaded[nodes[0]])} and ${grid.vaDegree} degrees`;
      throw new NetworkError(`Two different voltage angles are held at ${busAt(nodes[0])}: ${angles}.`);
    }
    for (const node of nodes) holdVoltage(node, grid.vmPu, SLACK);
  }
  for (const generator of network.generators) {
    if (!active(generator)) continue;
    for (const node of nodesAt(generator)) holdVoltage(node, generator.vmPu, generator.slack ? SLACK : PV);
    if (generator.slack) continue;
    addPower(p, generator, generator.pMw * generator.scaling);
    const { minQMvar = -Infinity, maxQMvar = Infinity } = enforceReactiveLimits ? generator : {};
    addPower(qMin, generator, minQMvar);
    addPower(qMax, generator, maxQMvar);
  }
  for (const load of loadsAndBatteries(network)) {
    if (!active(load)) continue;
    const drawn = drawnParts(load);
    [p, pI, pZ].forEach((sums, i) => addPower(sums, load, -drawn.p[i]));
    [q, qI, qZ].forEach((sums, i) => addPower(sums, load, -drawn.q[i]));
  }
  const inverters = Array.from({ length: nodeCount }, (): Inverter[] | undefined => undefined);
  for (const source of network.staticGenerators) {
    if (!active(source)) continue;
    const [pMw, points] = [source.pMw * source.scaling, pointsOf(source)];
    addPower(p, source, pMw);
    addPower(q, source, points ? 0 : mvarAt(source, 1));
    if (points === undefined) continue;
    const nodes = nodesAt(source);
    const size = (activeMva(ratedMvaOf(source), pMw) * (perPlace / nodes.length)) / baseMva;
    // Each phase goes by its own voltage.
    for (const node of nodes) (inverters[node] ??= []).push({ id: source.id, points, size });
  }

  const admittance = sequences === undefined ? usual : phaseAdmittance(sequences);
  const places = eliminationOrder(usual.start, usual.column);
  const order = sequences === undefined ? places : Int32Array.from({ length: nodeCount }, (_, i) => {
    return 3 * places[Math.floor(i / 3)] + (i % 3);
  });
  const start = { vmStart, vaStart: vaUnloaded, vaUnloaded };
  const known = { p, q, pI, qI, pZ, qZ, inverters };
  return { baseMva, nodeCount, nodeOfBus, type, ...start, ...known, qMin, qMax, branches, admittance, order, sequences };
}

/** The shunts at each node as an admittance to earth. */
function shuntsIn(network: Network, { nodeOfBus, vaUnloaded }: Supply): [g: Float64Array, b: Float64Array] {
  const [g, b] = [new Float64Array(vaUnloaded.length), new Float64Array(vaUnloaded.length)];
  for (const { inService, bus, pMw, qMvar, step, vnKv } of network.shunts) {
    const node = nodeOfBus[bus];
    if (!inService || node < 0) continue;
    const busKv = network.buses.get(bus).vnKv;
    const factor = (step * (busKv / (vnKv ?? busKv)) ** 2) / network.baseMva;
    g[node] += pMw * factor;
    b[node] -= qMvar * factor;
  }
  return [g, b];
}

const degrees = (angle: number): number => Number(((angle * 180) / Math.PI).toPrecision(12));

/** The equipment that becomes branches. */
export interface BranchEquipment {
  readonly lines: Iterable<Line>;
  readonly transformers: Iterable<Transformer>;
  readonly threeWindingTransformers: Iterable<ThreeWindingTransformer>;
}

/** The equipment can have other values than in the network, but it has to be connected in the same way. */
export function buildBranches(
  network: Network, { from, to }: Supply, transformerModel: TransformerModel, equipment: BranchEquipment = network,
): Branches {
  const { lines, transformers, buses, frequencyHz, baseMva } = network;
  const count = from.length;
  const y = new Float64Array(8 * count);
  const hasSupply = (k: number): boolean => from[k] >= 0 || to[k] >= 0;
  for (const line of equipment.lines) {
    if (!hasSupply(line.id)) continue;
    writeLine(y, 8 * line.id, line, buses.get(line.fromBus).vnKv, buses.get(line.toBus).vnKv, frequencyHz, baseMva);
  }
  for (const transformer of equipment.transformers) {
    const { hvBus, lvBus } = transformer;
    const k = lines.size + transformer.id;
    if (!hasSupply(k)) continue;
    writeTransformer(y, 8 * k, transformer, buses.get(hvBus).vnKv, buses.get(lvBus).vnKv, transformerModel, baseMva);
  }
  for (const transformer of equipment.threeWindingTransformers) {
    const { hvBus, mvBus, lvBus } = transformer;
    const first = firstPairOf(network, transformer);
    const isOpen = [from[first] < 0, to[first] < 0, to[first + 1] < 0];
    if (isOpen.every(Boolean)) continue;
    const busKv = [hvBus, mvBus, lvBus].map((bus) => buses.get(bus).vnKv);
    writeThreeWindings(y, 8 * first, transformer, busKv, isOpen, transformerModel, baseMva);
  }
  for (let k = 0; k < lines.size + transformers.size; k++) {
    if (hasSupply(k) && from[k] < 0) openEnd(y, 8 * k, "from");
    if (hasSupply(k) && to[k] < 0) openEnd(y, 8 * k, "to");
  }
  return { count, ...withoutOpenEnds({ from, to }), y };
}
