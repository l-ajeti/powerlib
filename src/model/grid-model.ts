import { eliminationOrder } from "../linalg/elimination-order.ts";
import type { BusId, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { labelOf, listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { type AdmittanceMatrix, type Branches, buildAdmittance, openEnd } from "./admittance.ts";
import { writeLine } from "./line.ts";
import { allLoads, drawnParts } from "./loads.ts";
import { activeMva, fedInAt, type Inverter, mvarAt, pointsOf } from "./q-curve.ts";
import { ratedMvaOf } from "./rated-power.ts";
import { findSupply, type Supply } from "./supply.ts";
import { firstPairOf, writeThreeWindings } from "./three-windings.ts";
import { radians, type TransformerModel, writeTransformer } from "./transformer.ts";

/** Power is fixed, voltage follows. */
export const PQ = 0;
/** A generator holds the voltage. */
export const PV = 1;
/** An external grid or a slack generator holds the voltage and angle. */
export const SLACK = 2;

/** The network reduced to nodes and branches in per unit, ready to solve. */
export interface GridModel {
  readonly baseMva: number;
  readonly nodeCount: number;
  /** Node of each bus, or -1 for a bus without supply. Buses that closed switches join share a node. */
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
  /** The lines, then the transformers, then the pairs of windings of each transformer with three. */
  readonly branches: Branches;
  readonly admittance: AdmittanceMatrix;
  /** All nodes, in the order that makes solving fast. */
  readonly order: Int32Array;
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
  const { nodeOfBus, vaUnloaded } = supply;
  const nodeCount = vaUnloaded.length;
  const nodeOf = (bus: BusId): number => nodeOfBus[bus];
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
  const addPower = (bus: BusId, pMw: number, qMvar: number): void => {
    p[nodeOf(bus)] += pMw / baseMva;
    q[nodeOf(bus)] += qMvar / baseMva;
  };
  const active = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOf(item.bus) >= 0;

  for (const grid of network.externalGrids) {
    if (!active(grid)) continue;
    const node = nodeOf(grid.bus);
    if (vaUnloaded[node] !== radians(grid.vaDegree)) {
      const angles = `${degrees(vaUnloaded[node])} and ${grid.vaDegree} degrees`;
      throw new NetworkError(`Two different voltage angles are held at ${busAt(node)}: ${angles}.`);
    }
    holdVoltage(node, grid.vmPu, SLACK);
  }
  for (const generator of network.generators) {
    if (!active(generator)) continue;
    const node = nodeOf(generator.bus);
    holdVoltage(node, generator.vmPu, generator.slack ? SLACK : PV);
    if (generator.slack) continue;
    addPower(generator.bus, generator.pMw * generator.scaling, 0);
    const { minQMvar = -Infinity, maxQMvar = Infinity } = enforceReactiveLimits ? generator : {};
    qMin[node] += minQMvar / baseMva;
    qMax[node] += maxQMvar / baseMva;
  }
  for (const load of allLoads(network)) {
    if (!active(load)) continue;
    const drawn = drawnParts(load);
    [p, pI, pZ].forEach((sums, i) => (sums[nodeOf(load.bus)] -= drawn.p[i] / baseMva));
    [q, qI, qZ].forEach((sums, i) => (sums[nodeOf(load.bus)] -= drawn.q[i] / baseMva));
  }
  const inverters = Array.from({ length: nodeCount }, (): Inverter[] | undefined => undefined);
  for (const source of network.staticGenerators) {
    if (!active(source)) continue;
    const [pMw, points] = [source.pMw * source.scaling, pointsOf(source)];
    addPower(source.bus, pMw, points ? 0 : mvarAt(source, 1));
    if (points === undefined) continue;
    (inverters[nodeOf(source.bus)] ??= []).push({ id: source.id, points, size: activeMva(ratedMvaOf(source), pMw) / baseMva });
  }

  const shuntG = new Float64Array(nodeCount);
  const shuntB = new Float64Array(nodeCount);
  for (const shunt of network.shunts) {
    if (!active(shunt)) continue;
    const busKv = network.buses.get(shunt.bus).vnKv;
    const factor = (shunt.step * (busKv / (shunt.vnKv ?? busKv)) ** 2) / baseMva;
    shuntG[nodeOf(shunt.bus)] += shunt.pMw * factor;
    shuntB[nodeOf(shunt.bus)] -= shunt.qMvar * factor;
  }

  const branches = buildBranches(network, supply, transformerModel);
  const admittance = buildAdmittance(nodeCount, branches, shuntG, shuntB);
  const order = eliminationOrder(admittance.start, admittance.column);
  const start = { vmStart, vaStart: vaUnloaded, vaUnloaded };
  const known = { p, q, pI, qI, pZ, qZ, inverters };
  return { baseMva, nodeCount, nodeOfBus, type, ...start, ...known, qMin, qMax, branches, admittance, order };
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
  const orOther = (ends: Int32Array, others: Int32Array): Int32Array => ends.map((node, k) => (node < 0 ? others[k] : node));
  return { count, from: orOther(from, to), to: orOther(to, from), y };
}
