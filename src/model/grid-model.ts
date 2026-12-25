import type { BusId } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { labelOf } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { type AdmittanceMatrix, type Branches, buildAdmittance } from "./admittance.ts";
import { writeLine } from "./line.ts";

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
  /** Voltage to hold at PV and SLACK nodes, 1 elsewhere. */
  readonly vmSet: Float64Array;
  /** Angle to hold at SLACK nodes in radians, 0 elsewhere. */
  readonly vaSet: Float64Array;
  /** Known generation minus load at each node. Shunts are part of the admittance matrix instead. */
  readonly p: Float64Array;
  readonly q: Float64Array;
  /** One per line, in the order of network.lines. */
  readonly branches: Branches;
  readonly admittance: AdmittanceMatrix;
}

export function buildGridModel(network: Network): GridModel {
  const { baseMva } = network;
  const { nodeOfBus, nodeCount } = findSuppliedNodes(network);
  const nodeOf = (bus: BusId): number => nodeOfBus[bus];
  const busAt = (node: number): string => {
    const { id, name } = network.buses.get(nodeOfBus.indexOf(node) as BusId);
    return labelOf("Bus", id, name);
  };

  const type = new Uint8Array(nodeCount);
  const vmSet = new Float64Array(nodeCount).fill(1);
  const vaSet = new Float64Array(nodeCount);
  const holdVoltage = (node: number, vmPu: number, newType: number): void => {
    if (type[node] !== PQ && vmSet[node] !== vmPu) {
      throw new NetworkError(`${busAt(node)} is held at two different voltages, ${vmSet[node]} and ${vmPu} pu.`);
    }
    vmSet[node] = vmPu;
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
    const angle = (grid.vaDegree * Math.PI) / 180;
    if (type[node] === SLACK && vaSet[node] !== angle) {
      throw new NetworkError(`${busAt(node)} has external grids with different voltage angles.`);
    }
    holdVoltage(node, grid.vmPu, SLACK);
    vaSet[node] = angle;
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

  const branches = buildBranches(network, nodeOfBus);
  const admittance = buildAdmittance(nodeCount, branches, shuntG, shuntB);
  return { baseMva, nodeCount, nodeOfBus, type, vmSet, vaSet, p, q, branches, admittance };
}

function buildBranches(network: Network, nodeOfBus: Int32Array): Branches {
  const count = network.lines.size;
  const from = new Int32Array(count).fill(-1);
  const to = new Int32Array(count).fill(-1);
  const y = new Float64Array(8 * count);
  for (const line of network.lines) {
    if (!line.inService || nodeOfBus[line.fromBus] < 0 || nodeOfBus[line.toBus] < 0) continue;
    from[line.id] = nodeOfBus[line.fromBus];
    to[line.id] = nodeOfBus[line.toBus];
    const fromKv = network.buses.get(line.fromBus).vnKv;
    const toKv = network.buses.get(line.toBus).vnKv;
    writeLine(y, 8 * line.id, line, fromKv, toKv, network.frequencyHz, network.baseMva);
  }
  return { count, from, to, y };
}

/** Numbers every bus that an external grid can reach. The rest have no supply. */
function findSuppliedNodes(network: Network): { nodeOfBus: Int32Array; nodeCount: number } {
  const neighbours: number[][] = Array.from({ length: network.buses.size }, () => []);
  for (const line of network.lines) {
    if (!line.inService) continue;
    neighbours[line.fromBus].push(line.toBus);
    neighbours[line.toBus].push(line.fromBus);
  }

  const nodeOfBus = new Int32Array(network.buses.size).fill(-1);
  const queue: number[] = [];
  const reach = (bus: number): void => {
    if (nodeOfBus[bus] >= 0 || !network.buses.get(bus as BusId).inService) return;
    nodeOfBus[bus] = queue.length;
    queue.push(bus);
  };
  for (const grid of network.externalGrids) if (grid.inService) reach(grid.bus);
  if (queue.length === 0) {
    throw new NetworkError("The network needs at least one external grid in service, on a bus that is in service.");
  }
  for (let i = 0; i < queue.length; i++) neighbours[queue[i]].forEach(reach);
  return { nodeOfBus, nodeCount: queue.length };
}
