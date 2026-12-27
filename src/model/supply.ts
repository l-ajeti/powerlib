import { describe } from "../network/describe.ts";
import type { BusId } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import type { Network } from "../network/network.ts";
import { placeOf, type SwitchPlace, switchProblem } from "../network/switch-place.ts";
import { ratedVoltages } from "./transformer.ts";

/** Which parts of the grid an external grid can reach, and how they are connected. */
export interface Supply {
  /** Node of each bus, or -1 for a bus without supply. Buses that closed switches join share a node. */
  readonly nodeOfBus: Int32Array;
  /** Angle of each node as long as no power flows, in radians. Transformers on the way from the external grid shift it. */
  readonly vaUnloaded: Float64Array;
  /** The nodes at both ends of each line, then of each transformer. -1 where an end is open or without supply. */
  readonly from: Int32Array;
  readonly to: Int32Array;
}

/** Whether a line or transformer connects two nodes, so that power can flow through it. */
export const isConnected = ({ from, to }: Supply, branch: number): boolean => from[branch] >= 0 && to[branch] >= 0;

export function findSupply(network: Network): Supply {
  const { buses, lines, transformers, externalGrids, switches } = network;
  for (const item of switches) {
    const problem = switchProblem(network, item);
    if (problem !== undefined) throw new NetworkError(`${describe(network, "Switch", item)}: ${problem}`);
  }
  const { from, to, lag } = findEnds(network);
  const joined = findJoinedBuses(network);
  const neighbours: Array<Array<{ bus: BusId; turn: number }>> = Array.from(buses, () => []);
  for (let k = 0; k < lines.size + transformers.size; k++) {
    if (from[k] < 0 || to[k] < 0) continue;
    neighbours[from[k]].push({ bus: to[k] as BusId, turn: -lag[k] });
    neighbours[to[k]].push({ bus: from[k] as BusId, turn: lag[k] });
  }

  const nodeOfBus = new Int32Array(buses.size).fill(-1);
  const busesOfNode: BusId[][] = [];
  const angles: number[] = [];
  const reach = (bus: BusId, angle: number): void => {
    if (nodeOfBus[bus] >= 0 || !buses.get(bus).inService) return;
    const group: BusId[] = [];
    const join = (member: BusId): void => {
      if (nodeOfBus[member] >= 0) return;
      nodeOfBus[member] = busesOfNode.length;
      group.push(member);
    };
    join(bus);
    // The group grows while this goes through it.
    for (const member of group) joined[member].forEach(join);
    busesOfNode.push(group);
    angles.push(angle);
  };
  for (const grid of externalGrids) if (grid.inService) reach(grid.bus, (grid.vaDegree * Math.PI) / 180);
  if (busesOfNode.length === 0) {
    throw new NetworkError("The network needs at least one external grid in service, on a bus that is in service.");
  }
  for (let i = 0; i < busesOfNode.length; i++) {
    for (const member of busesOfNode[i]) for (const { bus, turn } of neighbours[member]) reach(bus, angles[i] + turn);
  }
  const nodesAt = (ends: Int32Array): Int32Array => ends.map((bus) => (bus < 0 ? -1 : nodeOfBus[bus]));
  return { nodeOfBus, vaUnloaded: Float64Array.from(angles), from: nodesAt(from), to: nodesAt(to) };
}

/** The buses at both ends of each line and transformer, or -1 where it is not connected, and its phase shift. */
function findEnds(network: Network): { from: Int32Array; to: Int32Array; lag: Float64Array } {
  const { buses, lines, transformers, switches } = network;
  const count = lines.size + transformers.size;
  const from = new Int32Array(count).fill(-1);
  const to = new Int32Array(count).fill(-1);
  const lag = new Float64Array(count);
  const openAt = { from: new Set<number>(), to: new Set<number>() };
  for (const item of switches) {
    if (item.closed || item.toBus !== undefined) continue;
    const { branch, end } = placeOf(network, item) as SwitchPlace;
    openAt[end].add(branch);
  }
  // A line to a bus that is out of service is open there, and still has voltage from its other end. A transformer goes
  // out of service with its bus, unless an open switch separates them. Both are as in pandapower.
  for (const { id, inService, fromBus, toBus } of lines) {
    if (!inService) continue;
    if (buses.get(fromBus).inService && !openAt.from.has(id)) from[id] = fromBus;
    if (buses.get(toBus).inService && !openAt.to.has(id)) to[id] = toBus;
  }
  for (const transformer of transformers) {
    const { id, inService, hvBus, lvBus } = transformer;
    const k = lines.size + id;
    const [hvIsOpen, lvIsOpen] = [openAt.from.has(k), openAt.to.has(k)];
    if (!inService || !(hvIsOpen || buses.get(hvBus).inService) || !(lvIsOpen || buses.get(lvBus).inService)) continue;
    if (!hvIsOpen) from[k] = hvBus;
    if (!lvIsOpen) to[k] = lvBus;
    lag[k] = ratedVoltages(transformer).lag;
  }
  return { from, to, lag };
}

/** For each bus, the buses that a closed switch connects it to directly. */
function findJoinedBuses(network: Network): BusId[][] {
  const { buses, switches } = network;
  const joined: BusId[][] = Array.from(buses, () => []);
  for (const { bus, toBus, closed } of switches) {
    if (!closed || toBus === undefined || !buses.get(bus).inService || !buses.get(toBus).inService) continue;
    joined[bus].push(toBus);
    joined[toBus].push(bus);
  }
  return joined;
}
