import { describe } from "../network/describe.ts";
import type { BusId, Generator } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import type { Network } from "../network/network.ts";
import { switchProblem } from "../network/switch-place.ts";
import { firstPairOf, PAIRS, windingLags } from "./three-windings.ts";
import { radians, ratedVoltages } from "./transformer.ts";

/** Which parts of the grid have a supply, and how they are connected. */
export interface Supply {
  /** Node of each bus, or -1 for a bus without supply. Buses that closed switches join share a node. */
  readonly nodeOfBus: Int32Array;
  /** Angle of each node as long as no power flows, in radians. Transformers on the way from the external grid shift it. */
  readonly vaUnloaded: Float64Array;
  /**
   * The nodes at both ends of each branch. -1 where an end is open or without supply. The branches are all lines, then
   * all transformers, then the pairs of windings of each transformer with three.
   */
  readonly from: Int32Array;
  readonly to: Int32Array;
}

/** Whether a branch connects two nodes, so that power can flow through it. */
export const isConnected = ({ from, to }: Supply, branch: number): boolean => from[branch] >= 0 && to[branch] >= 0;

/** Whether a generator can keep a part of the grid running that is cut off from every external grid. */
type IsSupply = (generator: Generator) => boolean;
const coversPower: IsSupply = ({ slack }) => slack;
/** In a short circuit, every machine feeds the grid around it. The currents of inverters need one to add to. */
export const isMachine: IsSupply = ({ k }) => k === undefined;

/** External grids supply everything that they can reach, and so do some generators. */
export function findSupply(network: Network, isSupply = coversPower): Supply {
  const { buses, externalGrids, generators, switches } = network;
  for (const item of switches) {
    const problem = switchProblem(network, item);
    if (problem !== undefined) throw new NetworkError(`${describe(network, "Switch", item)}: ${problem}`);
  }
  const { from, to, lag } = findEnds(network);
  const joined = findJoinedBuses(network);
  const neighbours: Array<Array<{ bus: BusId; turn: number }>> = Array.from(buses, () => []);
  for (let k = 0; k < from.length; k++) {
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
  for (const grid of externalGrids) if (grid.inService) reach(grid.bus, radians(grid.vaDegree));
  for (const generator of generators) if (generator.inService && isSupply(generator)) reach(generator.bus, 0);
  if (busesOfNode.length === 0) {
    const sources = isSupply === isMachine ? "external grid or synchronous generator" : "external grid";
    throw new NetworkError(`The network needs at least one ${sources} in service, on a bus that is in service.`);
  }
  for (let explored = 0; explored < busesOfNode.length; explored++) {
    const angle = angles[explored];
    for (const member of busesOfNode[explored]) for (const { bus, turn } of neighbours[member]) reach(bus, angle + turn);
  }
  const nodesAt = (ends: Int32Array): Int32Array => ends.map((bus) => (bus < 0 ? -1 : nodeOfBus[bus]));
  return { nodeOfBus, vaUnloaded: Float64Array.from(angles), from: nodesAt(from), to: nodesAt(to) };
}

/** The buses at both ends of each branch, or -1 where it is not connected, and its phase shift. */
function findEnds(network: Network): { from: Int32Array; to: Int32Array; lag: Float64Array } {
  const { buses, lines, transformers, threeWindingTransformers, switches } = network;
  const count = lines.size + transformers.size + PAIRS.length * threeWindingTransformers.size;
  const from = new Int32Array(count).fill(-1);
  const to = new Int32Array(count).fill(-1);
  const lag = new Float64Array(count);

  /** Where open switches are: at one of its buses, for the first branch of a line or transformer. */
  const open = new Set<number>();
  const place = (branch: number, bus: BusId): number => branch * buses.size + bus;
  for (const { closed, bus, line, transformer, threeWindingTransformer } of switches) {
    if (closed) continue;
    if (line !== undefined) open.add(place(line, bus));
    if (transformer !== undefined) open.add(place(lines.size + transformer, bus));
    if (threeWindingTransformer === undefined) continue;
    open.add(place(firstPairOf(network, threeWindingTransformers.get(threeWindingTransformer)), bus));
  }
  const isOut = (bus: BusId): boolean => !buses.get(bus).inService;

  // A line to a bus that is out of service is open there, and still has voltage from its other end. A transformer goes
  // out of service with its bus, unless an open switch separates them. Both are as in pandapower.
  for (const { id, inService, fromBus, toBus } of lines) {
    if (!inService) continue;
    if (!isOut(fromBus) && !open.has(place(id, fromBus))) from[id] = fromBus;
    if (!isOut(toBus) && !open.has(place(id, toBus))) to[id] = toBus;
  }
  for (const transformer of transformers) {
    const { id, inService, hvBus, lvBus } = transformer;
    const k = lines.size + id;
    const [hvIsOpen, lvIsOpen] = [open.has(place(k, hvBus)), open.has(place(k, lvBus))];
    if (!inService || (!hvIsOpen && isOut(hvBus)) || (!lvIsOpen && isOut(lvBus))) continue;
    if (!hvIsOpen) from[k] = hvBus;
    if (!lvIsOpen) to[k] = lvBus;
    lag[k] = ratedVoltages(transformer).lag;
  }
  // With three windings, only the one at that bus is open, and the other two stay connected.
  for (const transformer of threeWindingTransformers) {
    if (!transformer.inService) continue;
    const first = firstPairOf(network, transformer);
    const ends = [transformer.hvBus, transformer.mvBus, transformer.lvBus].map((bus) => {
      return isOut(bus) || open.has(place(first, bus)) ? -1 : bus;
    });
    const lags = windingLags(transformer);
    PAIRS.forEach(([a, b], k) => {
      from[first + k] = ends[a];
      to[first + k] = ends[b];
      lag[first + k] = lags[b] - lags[a];
    });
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
