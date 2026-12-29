import { findSupply } from "./model/supply.ts";
import { firstPairOf } from "./model/three-windings.ts";
import { describe } from "./network/describe.ts";
import type { BusId, Generator, ThreeWindingTransformer, Transformer } from "./network/equipment.ts";
import { KIND_OF, tableOf } from "./network/grid-json.ts";
import type { Network } from "./network/network.ts";
import type { EngineResult } from "./results/result-types.ts";

/** A transformer in service whose taps move by themselves, because it has a controlSide. */
export interface AutomaticTaps {
  readonly list: "transformers" | "threeWindingTransformers";
  readonly item: Transformer | ThreeWindingTransformer;
  /** The bus whose voltage the taps keep in a band. */
  readonly bus: BusId;
}

export function automaticTaps(network: Network): AutomaticTaps[] {
  const found: AutomaticTaps[] = [];
  for (const item of network.transformers) {
    if (!item.inService || item.controlSide === undefined) continue;
    found.push({ list: "transformers", item, bus: item[`${item.controlSide}Bus`] });
  }
  for (const item of network.threeWindingTransformers) {
    if (!item.inService || item.controlSide === undefined) continue;
    found.push({ list: "threeWindingTransformers", item, bus: item[`${item.controlSide}Bus`] });
  }
  return found;
}

/** An automatic tap changer, and whether it can change anything where it is. */
export interface TapChanger extends AutomaticTaps {
  /** False if an open switch keeps power from getting through, or if there is no supply. */
  readonly isConnected: boolean;
  /** The external grid or slack generator at the bus, if there is one. It fixes the voltage, whatever the taps do. */
  readonly fixedBy: string | undefined;
  /** Other generators at the bus, which hold their own voltage there as long as they can. */
  readonly generators: readonly Generator[];
}

export function findTapChangers(network: Network): TapChanger[] {
  const automatic = automaticTaps(network);
  if (automatic.length === 0) return [];
  const { from, to, nodeOfBus } = findSupply(network);
  const externalGrids = [...network.externalGrids].filter(({ inService }) => inService);
  const generators = [...network.generators].filter(({ inService }) => inService);
  return automatic.map(({ list, item, bus }) => {
    const first = "mvBus" in item ? firstPairOf(network, item) : network.lines.size + item.id;
    const nodes: Record<string, number> =
      "mvBus" in item ? { hv: from[first], mv: to[first], lv: to[first + 1] } : { hv: from[first], lv: to[first] };
    const isOpen = (side: string): boolean => nodes[side] < 0;
    const isConnected =
      !isOpen(item.tapSide!) && !isOpen(item.controlSide!) && Object.keys(nodes).filter((side) => !isOpen(side)).length > 1;
    const isHere = (source: { readonly bus: BusId }): boolean => nodeOfBus[source.bus] === nodeOfBus[bus];
    const externalGrid = externalGrids.find(isHere);
    const here = generators.filter(isHere);
    const slack = here.find((generator) => generator.slack);
    const fixedBy = externalGrid ? describe(network, "External grid", externalGrid) : slack && describe(network, "Generator", slack);
    return { list, item, bus, isConnected, fixedBy, generators: here };
  });
}

/** What rounding and the last iteration can change in a voltage, in per unit. */
const MARGIN = 1e-6;

/** How far a voltage is above the band that the taps should keep it in, or below as a negative number. 0 inside of it. */
export function outsideBand({ vmLowerPu, vmUpperPu }: AutomaticTaps["item"], vmPu: number): number {
  if (vmPu < vmLowerPu! - MARGIN) return vmPu - vmLowerPu!;
  return vmPu > vmUpperPu! + MARGIN ? vmPu - vmUpperPu! : 0;
}

/** 1 if a higher tap position raises the voltage on the side that the taps control, otherwise -1. */
export function directionOf({ tapSide, controlSide, tapStepPercent, tapStepDegree }: AutomaticTaps["item"]): number {
  const isRaised = tapSide === controlSide;
  return (isRaised ? 1 : -1) * Math.sign(tapStepPercent * Math.cos((tapStepDegree * Math.PI) / 180));
}

/** Far more than any real grid needs. */
const MOST_ROUNDS = 300;

/** What each tap changer saw in one round: its position, and how far its voltage was outside of the band. */
interface Round {
  readonly positions: readonly number[];
  readonly outside: readonly number[];
}

/**
 * Calculates a grid whose taps move by themselves. All of them move one step at a time, as in pandapower, until each
 * voltage is in its band or the tap changer is at its end. Returns the grid with the new positions too.
 *
 * With a band that is narrower than one step, the taps could go back and forth forever. They stop at the best position.
 */
export function settleTaps(
  network: Network, solve: (network: Network) => EngineResult,
): { network: Network; result: EngineResult } {
  const tapChangers = findTapChangers(network).filter(({ isConnected, fixedBy }) => isConnected && fixedBy === undefined);
  const stopped = new Set<number>();
  let positions = tapChangers.map(({ item }) => item.tapPos);
  let rounds: Round[] = [];
  let settled = network;
  let result = solve(network);
  for (let count = 1; tapChangers.length > 0 && result.converged && count < MOST_ROUNDS; count++) {
    const { buses } = result;
    const outside = tapChangers.map(({ item, bus }) => outsideBand(item, buses[bus].vmPu));
    let next = positions.map((position, i) => {
      if (stopped.has(i)) return position;
      const { item } = tapChangers[i];
      const moved = position - Math.sign(outside[i]) * directionOf(item);
      return Math.min(item.tapMax!, Math.max(item.tapMin!, moved));
    });
    if (isSame(next, positions)) break;
    const start = rounds.findIndex((round) => isSame(round.positions, positions));
    if (start < 0) rounds.push({ positions, outside });
    else {
      const circle = rounds.slice(start);
      next = positions.map((position, i) => {
        if (circle.every((round) => round.positions[i] === position)) return position;
        stopped.add(i);
        return circle.reduce((a, b) => (Math.abs(b.outside[i]) < Math.abs(a.outside[i]) ? b : a)).positions[i];
      });
      rounds = [];
    }
    positions = next;
    settled = withPositions(settled, tapChangers.map(({ list, item }, i) => ({ list, id: item.id, tapPos: positions[i] })));
    result = solve(settled);
  }
  return { network: settled, result };
}

const isSame = (a: readonly number[], b: readonly number[]): boolean => a.every((value, i) => value === b[i]);

/** A copy of the network with other tap positions, or the network itself if they are all the same. */
function withPositions(
  network: Network, positions: ReadonlyArray<Pick<AutomaticTaps, "list"> & { id: number; tapPos: number }>,
): Network {
  const moved = positions.filter(({ list, id, tapPos }) => network[list].get(id as never).tapPos !== tapPos);
  if (moved.length === 0) return network;
  const copy = network.copy();
  for (const { list, id, tapPos } of moved) tableOf(copy, list).update(id, { tapPos });
  return copy;
}

/** The network with its automatic tap changers where they are in a result. */
export function withTapsOf(network: Network, result: EngineResult): Network {
  if (!result.converged) return network;
  const positions = automaticTaps(network).map(({ list, item: { id, tapPos } }) => {
    // Engines from before powerlib 0.4 return no positions.
    const ended = result[list][id].tapPos as number | undefined;
    return { list, id, tapPos: ended ?? tapPos };
  });
  return withPositions(network, positions);
}

/** Says which taps have moved, such as 'Transformer "T1" from 0 to -3'. */
export const movedTaps = (before: Network, after: Network): string[] =>
  automaticTaps(before).flatMap(({ list, item }) => {
    const { tapPos } = after[list].get(item.id as never);
    return tapPos === item.tapPos ? [] : [`${describe(before, KIND_OF[list], item)} from ${item.tapPos} to ${tapPos}`];
  });
