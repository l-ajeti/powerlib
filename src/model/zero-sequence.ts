import { type Complex, inverse, scale } from "../linalg/complex.ts";
import type { BusId, ExternalGrid, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { readVectorGroup, type VectorGroup } from "../network/vector-group.ts";
import { type AdmittanceMatrix, type Branches, buildAdmittance, openEnd, withoutOpenEnds } from "./admittance.ts";
import {
  connectStarPoints, coreToEarth, lineToEarth, threeWindingsToEarth, transformerToEarth, type TransformerToEarth,
} from "./earth-impedances.ts";
import { findParts, type Unknown } from "./earth-network.ts";
import { writeLine } from "./line.ts";
import { isLowVoltage, USUAL } from "./short-circuit-case.ts";
import type { Supply } from "./supply.ts";
import { firstPairOf, PAIRS, SIDES } from "./three-windings.ts";
import { ratedVoltages, tapEffect } from "./transformer.ts";

/**
 * What the grid does with the part of the currents that is the same in all three phases. It comes back through the neutral,
 * so it only exists where there is one. Equipment that is spread evenly causes none.
 */
export interface ZeroSequence {
  /**
   * They join the same nodes as the usual branches. What flows through the star point of a transformer belongs to the winding
   * that has it.
   */
  readonly branches: Branches;
  /** Has the same entries as the usual matrix, some of them 0. */
  readonly admittance: AdmittanceMatrix;
  /** Nodes with the same number belong to the same part, in which all of them have a neutral, or none. */
  readonly partOf: Int32Array;
  /** 1 at the nodes with a neutral, which starts at an earthed star point. */
  readonly hasNeutral: Uint8Array;
  /** Values without which a neutral may be there or not, and the nodes that it would be for. */
  readonly gaps: readonly Unknown[];
  /** Values that usual ones stand in for. */
  readonly assumed: readonly Unknown[];
}

/** How a transformer to low voltage is usually connected, as in the villages of Europe. */
export const USUAL_GROUP = "Dyn";
/** What a delta winding inside of a transformer leaves of the magnetising impedance, in percent of vk0Percent. */
const INNER_DELTA_PERCENT = 100;

/**
 * Where there is no neutral, nothing holds the voltage that all phases have in common, and loads draw no such current. A way to
 * earth this strong, in per unit, holds it at next to nothing there.
 */
const HELD = 1e4;

export function buildZeroSequence(network: Network, supply: Supply): ZeroSequence {
  const { buses, lines, transformers, threeWindingTransformers, externalGrids, frequencyHz, baseMva } = network;
  const { nodeOfBus } = supply;
  const size = supply.vaUnloaded.length;
  const { from, to } = withoutOpenEnds(supply);
  const branches: Branches = { count: from.length, from, to, y: new Float64Array(8 * from.length) };
  const [g, b] = [new Float64Array(size), new Float64Array(size)];
  const leadsToEarth = new Uint8Array(size);
  const isJoined = new Uint8Array(from.length);
  const [gaps, assumed]: [Unknown[], Unknown[]] = [[], []];
  const kvOf = (bus: BusId): number => buses.get(bus).vnKv;

  for (const line of lines) {
    const { id, fromBus, toBus, r0OhmPerKm, x0OhmPerKm } = line;
    if (from[id] < 0) continue;
    if (r0OhmPerKm === undefined || x0OhmPerKm === undefined) assumed.push({ field: "r0OhmPerKm", item: line, nodes: [from[id], to[id]] });
    writeLine(branches.y, 8 * id, lineToEarth(line, USUAL.earthReturn), kvOf(fromBus), kvOf(toBus), frequencyHz, baseMva);
    if (supply.from[id] < 0) openEnd(branches.y, 8 * id, "from");
    if (supply.to[id] < 0) openEnd(branches.y, 8 * id, "to");
    isJoined[id] = 1;
  }

  /** Connects a transformer, given the turn of each winding against the first one in degrees. */
  const connect = (
    item: Transformer | ThreeWindingTransformer, group: VectorGroup, first: number, mva: number, { whole, windings }: TransformerToEarth,
    lags: readonly number[],
  ): void => {
    const core = coreOf(item, group, windings.map(({ node }) => node));
    const { own, across, leadsToEarth: isWay } = connectStarPoints(windings, coreToEarth(whole, core, item.mag0Rx ?? 0), mva / baseMva);
    const pairs = windings.length === 2 ? PAIRS.slice(0, 1) : PAIRS;
    pairs.forEach(([one, other], i) => {
      // With three windings, each of them belongs to two pairs, and each pair gets half of what its bus alone drives.
      const share = 1 / (windings.length - 1);
      branches.y.set(scale(own[one] ?? [0, 0], share), 8 * (first + i));
      branches.y.set(scale(own[other] ?? [0, 0], share), 8 * (first + i) + 6);
      const y = across[i];
      if (y === undefined) return;
      const turned = scale(y, isReversed(lags[other] - lags[one]) ? -1 : 1);
      branches.y.set([...turned, ...turned], 8 * (first + i) + 2);
      isJoined[first + i] = 1;
    });
    windings.forEach(({ node }, i) => {
      if (isWay[i]) leadsToEarth[node] = 1;
    });
  };
  /** Its magnetising impedance in percent. Next to a delta winding with a bus, the short-circuit voltage covers the core. */
  const coreOf = (item: Transformer | ThreeWindingTransformer, { windings, hasInnerDelta }: VectorGroup, ends: readonly number[]): number => {
    const nodes = ends.filter((node, i) => node >= 0 && windings[i] === "yn");
    if (nodes.length === 0 || windings.includes("d")) return Infinity;
    if (item.mag0Percent !== undefined) return item.mag0Percent;
    (hasInnerDelta ? assumed : gaps).push({ field: "mag0Percent", item, nodes });
    return hasInnerDelta ? INNER_DELTA_PERCENT : Infinity;
  };
  /** How the windings are connected. Undefined if the transformer has no voltage, or if that is unknown. */
  const groupOf = (item: Transformer | ThreeWindingTransformer, ends: readonly number[]): VectorGroup | undefined => {
    const nodes = ends.filter((node) => node >= 0);
    if (nodes.length === 0) return undefined;
    const isUsual = "vkPercent" in item && isLowVoltage(kvOf(item.lvBus));
    const name = item.vectorGroup ?? (isUsual ? USUAL_GROUP : undefined);
    const { vectorGroup: given } = ("mvBus" in item ? threeWindingTransformers : transformers).inputs[item.id];
    if (given === undefined) (name === undefined ? gaps : assumed).push({ field: "vectorGroup", item, nodes });
    return name === undefined ? undefined : readVectorGroup(name, ends.length as 2 | 3);
  };
  for (const item of transformers) {
    const branch = lines.size + item.id;
    const nodes = [supply.from[branch], supply.to[branch]];
    const group = groupOf(item, nodes);
    if (group === undefined) continue;
    const { hvKv, lvKv } = ratedVoltages(item);
    const toEarth = transformerToEarth(network, { ...item, vnHvKv: hvKv, vnLvKv: lvKv }, group.windings, nodes, 1);
    connect(item, group, branch, item.snMva * item.parallel, toEarth, [0, item.shiftDegree]);
  }
  for (const item of threeWindingTransformers) {
    const first = firstPairOf(network, item);
    const nodes = [supply.from[first], supply.to[first], supply.to[first + 1]];
    const group = groupOf(item, nodes);
    if (group === undefined) continue;
    const toEarth = withTaps(item, threeWindingsToEarth(network, item, group.windings, nodes));
    connect(item, group, first, item.snHvMva, toEarth, [0, item.shiftMvDegree, item.shiftLvDegree]);
  }

  for (const { inService, bus, x0Ohm, r0Ohm, rnOhm, xnOhm } of network.earthingTransformers) {
    const node = nodeOfBus[bus];
    if (!inService || node < 0) continue;
    const y = scale(inverse([r0Ohm + 3 * rnOhm, x0Ohm + 3 * xnOhm]), kvOf(bus) ** 2 / baseMva);
    g[node] += y[0];
    b[node] += y[1];
    leadsToEarth[node] = 1;
  }
  // External grids and slack generators hold the voltage of every phase. Whether there is a neutral is another question.
  for (const grid of externalGrids) {
    const node = nodeOfBus[grid.bus];
    if (!grid.inService || node < 0) continue;
    if (isEarthed(grid, kvOf(grid.bus))) leadsToEarth[node] = 1;
    else gaps.push({ field: "x0x", item: grid, nodes: [node] });
  }
  for (const { inService, slack, bus } of network.generators) {
    if (inService && slack && nodeOfBus[bus] >= 0 && isLowVoltage(kvOf(bus))) leadsToEarth[nodeOfBus[bus]] = 1;
  }

  const ends = (nodes: Int32Array): Int32Array => nodes.map((node, k) => (isJoined[k] === 1 ? node : -1));
  const partOf = findParts(size, { ...branches, from: ends(from), to: ends(to) });
  const hasWay = new Uint8Array(size);
  leadsToEarth.forEach((leads, node) => {
    if (leads === 1) hasWay[partOf[node]] = 1;
  });
  const hasNeutral = Uint8Array.from(partOf, (part) => hasWay[part]);
  hasNeutral.forEach((has, node) => {
    if (has === 0) g[node] += HELD;
  });
  return { branches, admittance: buildAdmittance(size, branches, g, b), partOf, hasNeutral, gaps, assumed };
}

/** Whether the grid says that the wider one is earthed. At low voltage, it always is. */
const isEarthed = ({ x0xMax, x0xMin, ik1MaxKa = 0, ik1MinKa = 0 }: ExternalGrid, vnKv: number): boolean =>
  isLowVoltage(vnKv) || x0xMax !== undefined || x0xMin !== undefined || ik1MaxKa > 0 || ik1MinKa > 0;

/**
 * Whether windings that lag this many degrees turn around what all phases have in common. Steps of 120 degrees only swap the
 * phases. Any others between two star windings also swap the ends of each winding, such as 180.
 */
const isReversed = (lagDegree: number): boolean => Math.round(lagDegree / 60) % 2 !== 0;

/** Three windings at the present tap position. */
function withTaps(item: ThreeWindingTransformer, { windings, ...others }: TransformerToEarth): TransformerToEarth {
  const { size } = tapEffect(item);
  return {
    ...others,
    windings: windings.map((winding, i) => {
      if (item.tapSide !== SIDES[i]) return winding;
      const { z, ratio } = winding;
      // The impedance applies to the voltage at the bus. Behind it, taps at the star point change the voltage.
      const ownZ: Complex = item.tapAtStarPoint ? scale(z, 1 / (size * size)) : z;
      return { ...winding, z: ownZ, ratio: ratio / size };
    }),
  };
}
