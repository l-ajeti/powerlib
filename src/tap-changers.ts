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

/** Those that can bring the voltage into its band by moving. */
export const movableTaps = (network: Network): TapChanger[] =>
  findTapChangers(network).filter(({ isConnected, fixedBy }) => isConnected && fixedBy === undefined);

/**
 * Moves taps one step at a time, all of them at once as in pandapower, until each voltage is in its band or the tap changer
 * is at its end. Returns the last positions that solve got.
 *
 * With a band that is narrower than one step, the taps could go back and forth forever. They stop at the best position.
 */
export function moveTaps(
  tapChangers: readonly AutomaticTaps[], start: readonly number[],
  /** Calculates the grid with these positions. Returns the voltage of each bus, or undefined if there is no solution. */
  solve: (positions: readonly number[]) => ((bus: BusId) => number) | undefined,
): readonly number[] {
  const stopped = new Set<number>();
  let positions = start;
  let rounds: Round[] = [];
  let voltageAt = solve(positions);
  for (let count = 1; tapChangers.length > 0 && voltageAt !== undefined && count < MOST_ROUNDS; count++) {
    const outside = tapChangers.map(({ item, bus }) => outsideBand(item, voltageAt!(bus)));
    let next = positions.map((position, i) => {
      if (stopped.has(i)) return position;
      const { item } = tapChangers[i];
      const moved = position - Math.sign(outside[i]) * directionOf(item);
      return Math.min(item.tapMax!, Math.max(item.tapMin!, moved));
    });
    if (isSame(next, positions)) break;
    const first = rounds.findIndex((round) => isSame(round.positions, positions));
    if (first < 0) rounds.push({ positions, outside });
    else {
      const circle = rounds.slice(first);
      next = positions.map((position, i) => {
        if (circle.every((round) => round.positions[i] === position)) return position;
        stopped.add(i);
        return circle.reduce((a, b) => (Math.abs(b.outside[i]) < Math.abs(a.outside[i]) ? b : a)).positions[i];
      });
      rounds = [];
    }
    positions = next;
    voltageAt = solve(positions);
  }
  return positions;
}

/** Calculates a grid whose taps move by themselves. Returns the grid with the new positions too. */
export function settleTaps(
  network: Network, solve: (network: Network) => EngineResult,
): { network: Network; result: EngineResult } {
  const tapChangers = movableTaps(network);
  let settled = network;
  let result!: EngineResult;
  moveTaps(tapChangers, tapChangers.map(({ item }) => item.tapPos), (positions) => {
    settled = withPositions(settled, tapChangers, positions);
    result = solve(settled);
    return result.converged ? voltagesIn(result) : undefined;
  });
  return { network: settled, result };
}

/** The voltage of each bus in a result, in per unit. */
export const voltagesIn = ({ buses }: Extract<EngineResult, { converged: true }>) => (bus: BusId): number => buses[bus].vmPu;

const isSame = (a: readonly number[], b: readonly number[]): boolean => a.every((value, i) => value === b[i]);

/** A copy of the network with other tap positions, or the network itself if they are all the same. */
export function withPositions(
  network: Network, tapChangers: readonly AutomaticTaps[], positions: readonly number[],
): Network {
  const moved = tapChangers.flatMap(({ list, item: { id } }, i) => {
    return network[list].get(id as never).tapPos === positions[i] ? [] : [{ list, id, tapPos: positions[i] }];
  });
  if (moved.length === 0) return network;
  const copy = network.copy();
  for (const { list, id, tapPos } of moved) tableOf(copy, list).update(id, { tapPos });
  return copy;
}

/** The network with its automatic tap changers where they are in a result. */
export function withTapsOf(network: Network, result: EngineResult): Network {
  if (!result.converged) return network;
  const tapChangers = automaticTaps(network);
  // Engines from before powerlib 0.4 return no positions.
  const ended = ({ list, item }: AutomaticTaps): number => (result[list][item.id].tapPos as number | undefined) ?? item.tapPos;
  return withPositions(network, tapChangers, tapChangers.map(ended));
}

/** Says which taps have moved, such as 'Transformer "T1" from 0 to -3'. */
export const movedTaps = (before: Network, after: Network): string[] =>
  automaticTaps(before).flatMap(({ list, item }) => {
    const { tapPos } = after[list].get(item.id as never);
    return tapPos === item.tapPos ? [] : [`${describe(before, KIND_OF[list], item)} from ${item.tapPos} to ${tapPos}`];
  });
