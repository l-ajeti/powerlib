import type { BusId } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { labelOf } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { type AdmittanceMatrix, type Branches, buildAdmittance } from "./admittance.ts";
import { writeLine } from "./line.ts";
import { ratedVoltages, type TransformerModel, writeTransformer } from "./transformer.ts";

/** Power is fixed, voltage follows. */
export const PQ = 0;
/** A generator holds the voltage. */
export const PV = 1;
/** An external grid holds the voltage and angle. */
export const SLACK = 2;

/** The network reduced to nodes and branches in per unit, ready to solve. */
export interface GridModel {
  readonly baseMva: number;
  readonly nodeCount: number;
  /** Node of each bus, or -1 for a bus without supply. */
  readonly nodeOfBus: Int32Array;
  /** PQ, PV or SLACK for each node. */
  readonly type: Uint8Array;
  /** Voltage to start from. PV and SLACK nodes hold it. */
  readonly vmStart: Float64Array;
  /** Angle to start from in radians. SLACK nodes hold it. */
  readonly vaStart: Float64Array;
  /** Known generation minus load at each node. Shunts are part of the admittance matrix instead. */
  readonly p: Float64Array;
  readonly q: Float64Array;
  /** The lines, then the transformers, each in the order of the network. */
  readonly branches: Branches;
  readonly admittance: AdmittanceMatrix;
}

export function buildGridModel(network: Network, transformerModel: TransformerModel = "t"): GridModel {
  const { baseMva } = network;
  const { nodeOfBus, vaStart } = findSuppliedNodes(network);
  const nodeCount = vaStart.length;
  const nodeOf = (bus: BusId): number => nodeOfBus[bus];
  const busAt = (node: number): string => {
    const { id, name } = network.buses.get(nodeOfBus.indexOf(node) as BusId);
    return labelOf("Bus", id, name);
  };

  const type = new Uint8Array(nodeCount);
  const vmStart = new Float64Array(nodeCount).fill(1);
  const holdVoltage = (node: number, vmPu: number, newType: number): void => {
    if (type[node] !== PQ && vmStart[node] !== vmPu) {
      throw new NetworkError(`${busAt(node)} is held at two different voltages, ${vmStart[node]} and ${vmPu} pu.`);
    }
    vmStart[node] = vmPu;
    type[node] = Math.max(type[node], newType);
  };

  const p = new Float64Array(nodeCount);
  const q = new Float64Array(nodeCount);
  const addPower = (bus: BusId, pMw: number, qMvar: number): void => {
    p[nodeOf(bus)] += pMw / baseMva;
    q[nodeOf(bus)] += qMvar / baseMva;
  };
  const active = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOf(item.bus) >= 0;

  for (const grid of network.externalGrids) {
    if (!active(grid)) continue;
    const node = nodeOf(grid.bus);
    if (vaStart[node] !== radians(grid.vaDegree)) {
      throw new NetworkError(`${busAt(node)} has external grids with different voltage angles.`);
    }
    holdVoltage(node, grid.vmPu, SLACK);
  }
  for (const generator of network.generators) {
    if (!active(generator)) continue;
    holdVoltage(nodeOf(generator.bus), generator.vmPu, PV);
    addPower(generator.bus, generator.pMw * generator.scaling, 0);
  }
  for (const load of network.loads) {
    if (active(load)) addPower(load.bus, -load.pMw * load.scaling, -load.qMvar * load.scaling);
  }
  for (const source of network.staticGenerators) {
    if (active(source)) addPower(source.bus, source.pMw * source.scaling, source.qMvar * source.scaling);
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

  const branches = buildBranches(network, nodeOfBus, transformerModel);
  const admittance = buildAdmittance(nodeCount, branches, shuntG, shuntB);
  return { baseMva, nodeCount, nodeOfBus, type, vmStart, vaStart, p, q, branches, admittance };
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

function buildBranches(network: Network, nodeOfBus: Int32Array, transformerModel: TransformerModel): Branches {
  const { lines, transformers, buses, frequencyHz, baseMva } = network;
  const count = lines.size + transformers.size;
  const from = new Int32Array(count).fill(-1);
  const to = new Int32Array(count).fill(-1);
  const y = new Float64Array(8 * count);
  const connect = (k: number, inService: boolean, fromBus: BusId, toBus: BusId): boolean => {
    if (!inService || nodeOfBus[fromBus] < 0 || nodeOfBus[toBus] < 0) return false;
    from[k] = nodeOfBus[fromBus];
    to[k] = nodeOfBus[toBus];
    return true;
  };
  for (const line of lines) {
    if (!connect(line.id, line.inService, line.fromBus, line.toBus)) continue;
    writeLine(y, 8 * line.id, line, buses.get(line.fromBus).vnKv, buses.get(line.toBus).vnKv, frequencyHz, baseMva);
  }
  for (const transformer of transformers) {
    const { hvBus, lvBus, inService } = transformer;
    const k = lines.size + transformer.id;
    if (!connect(k, inService, hvBus, lvBus)) continue;
    writeTransformer(y, 8 * k, transformer, buses.get(hvBus).vnKv, buses.get(lvBus).vnKv, transformerModel, baseMva);
  }
  return { count, from, to, y };
}

/**
 * Numbers every bus that an external grid can reach. The rest have no supply.
 *
 * It also follows the phase shifts on the way, because the calculation only finds the answer from nearby angles.
 */
export function findSuppliedNodes(network: Network): { nodeOfBus: Int32Array; vaStart: Float64Array } {
  const neighbours: Array<Array<{ bus: BusId; turn: number }>> = Array.from(network.buses, () => []);
  const connect = (a: BusId, b: BusId, lag: number): void => {
    neighbours[a].push({ bus: b, turn: -lag });
    neighbours[b].push({ bus: a, turn: lag });
  };
  for (const line of network.lines) if (line.inService) connect(line.fromBus, line.toBus, 0);
  for (const transformer of network.transformers) {
    if (transformer.inService) connect(transformer.hvBus, transformer.lvBus, ratedVoltages(transformer).lag);
  }

  const nodeOfBus = new Int32Array(network.buses.size).fill(-1);
  const busOfNode: BusId[] = [];
  const angles: number[] = [];
  const reach = (bus: BusId, angle: number): void => {
    if (nodeOfBus[bus] >= 0 || !network.buses.get(bus).inService) return;
    nodeOfBus[bus] = busOfNode.length;
    busOfNode.push(bus);
    angles.push(angle);
  };
  for (const grid of network.externalGrids) if (grid.inService) reach(grid.bus, radians(grid.vaDegree));
  if (busOfNode.length === 0) {
    throw new NetworkError("The network needs at least one external grid in service, on a bus that is in service.");
  }
  for (let i = 0; i < busOfNode.length; i++) {
    for (const { bus, turn } of neighbours[busOfNode[i]]) reach(bus, angles[i] + turn);
  }
  return { nodeOfBus, vaStart: Float64Array.from(angles) };
}
