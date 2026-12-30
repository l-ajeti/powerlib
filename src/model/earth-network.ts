import { add, type Complex, inverse, scale, subtract, times } from "../linalg/complex.ts";
import { eliminationOrder } from "../linalg/elimination-order.ts";
import { type ComplexList, factoriseSymmetric, inverseDiagonal } from "../linalg/factorise-symmetric.ts";
import type { BusId, ExternalGrid, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { isEarthed, readVectorGroup, type VectorGroup } from "../network/vector-group.ts";
import { type AdmittanceMatrix, type Branches, buildAdmittance } from "./admittance.ts";
import {
  gridToEarth, lineToEarth, type Side, threeWindingsToEarth, transformerToEarth, type TransformerToEarth, type WindingToEarth,
} from "./earth-impedances.ts";
import { writeLine } from "./line.ts";
import { isLowVoltage, type ShortCircuitCase, USUAL } from "./short-circuit-case.ts";
import { heatFactor, type ShortCircuitModel, transformerCorrection } from "./short-circuit-model.ts";
import { firstPairOf, PAIRS } from "./three-windings.ts";

/**
 * The grid as a current sees it that flows in all three conductors at once and returns through the earth. The standard
 * calls this the zero-sequence network.
 *
 * Such a current only gets into a transformer through a star point that is earthed. A delta winding ends its way, and so
 * does a star point that is not earthed. So the grid falls into parts that do not know of each other.
 */
export interface EarthNetwork {
  /**
   * What a fault at each node meets on the way through the earth, in per unit of the voltage of the node. Infinite where
   * nothing leads there, and NaN where data is missing.
   */
  readonly impedance: ComplexList;
  /** 1 at the nodes where only the capacitance of lines leads to earth, or also a coil that makes up for it. */
  readonly isUnearthed: Uint8Array;
  /** Values that have to be known. The nodes that depend on them have no impedance without them. */
  readonly gaps: readonly Unknown[];
  /** Values that usual ones stand in for. */
  readonly assumed: readonly Unknown[];
}

/** A value that the grid does not give, and the nodes around it. */
export type Unknown = { readonly nodes: readonly number[] } & (
  | { readonly field: "r0OhmPerKm" | "c0NfPerKm"; readonly item: Line }
  | { readonly field: "vectorGroup" | "vk0Percent" | "mag0Percent"; readonly item: Transformer | ThreeWindingTransformer }
  | { readonly field: "starPoint"; readonly item: Transformer | ThreeWindingTransformer; readonly sides: readonly Side[] }
  | { readonly field: "x0x" | "r0x0"; readonly item: ExternalGrid }
);

/**
 * Some values are often unknown, and often do not matter. So they first get a usual value, and then the other extreme of
 * what is normal. Where that changes the current by more than this share, the value has to be known.
 */
export const MATTERS = 0.05;
const DOUBTFUL = ["r0OhmPerKm", "mag0Percent"] as const;
/** A core with three limbs can have so little, in percent of vk0Percent. Without a value, no current flows through it. */
const LOWEST_MAG0 = 300;

/** What is different from the usual calculation. */
type Variant = (typeof DOUBTFUL)[number] | "no capacitance" | undefined;

export function buildEarthNetwork(network: Network, which: ShortCircuitCase, model: ShortCircuitModel): EarthNetwork {
  const usual = findWays(network, which, model, undefined);
  const { partOf, gaps, assumed } = usual;
  const order = eliminationOrder(usual.admittance.start, usual.admittance.column);
  const solve = ({ admittance, hasWay }: Ways): ComplexList => {
    const { re, im } = inverseDiagonal(factoriseSymmetric(admittance, order));
    partOf.forEach((part, i) => {
      if (hasWay[part] === 0) re[i] = im[i] = Infinity;
    });
    return { re, im };
  };
  const impedance = solve(usual);
  const { re: r1, im: x1 } = model.impedance;
  /** All that a fault from one line to earth meets. */
  const total = ({ re, im }: ComplexList, i: number): number => Math.hypot(2 * r1[i] + re[i], 2 * x1[i] + im[i]);

  const isUnearthed = new Uint8Array(partOf.length);
  const isLarge = (i: number): boolean =>
    Number.isFinite(impedance.re[i]) && total(impedance, i) > 10 * Math.hypot(r1[i], x1[i]);
  if (partOf.some((_, i) => isLarge(i))) {
    const other = solve(findWays(network, which, model, "no capacitance"));
    partOf.forEach((_, i) => {
      if (isLarge(i) && isMostlyCapacitive(at(impedance, i), at(other, i))) isUnearthed[i] = 1;
    });
  }

  const partsWithGaps = new Set(gaps.flatMap(({ nodes }) => nodes.map((node) => partOf[node])));
  const isUnknown = Uint8Array.from(partOf, (part) => (partsWithGaps.has(part) ? 1 : 0));
  for (const field of DOUBTFUL) {
    const doubtful = assumed.filter((value) => value.field === field && isDoubtful(network, value));
    if (doubtful.every(({ nodes }) => nodes.every((node) => isUnknown[node] === 1))) continue;
    const other = solve(findWays(network, which, model, field));
    const changed = new Set<number>();
    partOf.forEach((part, i) => {
      const [before, after] = [total(impedance, i), total(other, i)];
      if (isUnknown[i] === 1 || before === after || Math.abs(before / after - 1) <= MATTERS) return;
      // What is left next to a coil can depend on the lines. But it stays small, and is no short circuit.
      if (field === "r0OhmPerKm" && isUnearthed[i] === 1) return;
      isUnknown[i] = 1;
      changed.add(part);
    });
    gaps.push(...doubtful.filter(({ nodes }) => nodes.some((node) => changed.has(partOf[node]))));
  }

  const knownParts = new Set<number>();
  partOf.forEach((part, i) => {
    if (isUnknown[i] === 0 && usual.hasWay[part] === 1) knownParts.add(part);
    if (isUnknown[i] === 1) impedance.re[i] = impedance.im[i] = NaN;
    if (isUnknown[i] === 1) isUnearthed[i] = 0;
  });
  const matters = (node: number): boolean => knownParts.has(partOf[node]);
  return { impedance, isUnearthed, gaps, assumed: assumed.filter(({ nodes }) => nodes.some(matters)) };
}

const at = ({ re, im }: ComplexList, i: number): Complex => [re[i], im[i]];

/** At low voltage, the usual value of lines is a good one. */
const isDoubtful = (network: Network, { field, item }: Unknown): boolean =>
  field !== "r0OhmPerKm" || !isLowVoltage(network.buses.get(item.fromBus).vnKv);

/**
 * Whether the capacitance of the lines carries much of the current to earth, given the impedance with and without it. A
 * coil at a star point can take up to three times as much. Anything stronger is there to let a short-circuit current flow,
 * and so is a resistor.
 */
function isMostlyCapacitive(impedance: Complex, withoutCapacitance: Complex): boolean {
  if (!Number.isFinite(withoutCapacitance[0])) return true;
  const other = inverse(withoutCapacitance);
  const capacitive = subtract(inverse(impedance), other);
  return Math.abs(other[0]) < Math.abs(other[1]) / 3 && Math.hypot(...other) <= 3 * Math.hypot(...capacitive);
}

/** Everything that lets a current to earth through. */
interface Ways {
  readonly admittance: AdmittanceMatrix;
  /** Nodes with the same number belong to the same part. */
  readonly partOf: Int32Array;
  /** By the number of a part, whether anything leads to earth there. */
  readonly hasWay: Uint8Array;
  /** Values without which nothing can be said about a part. */
  readonly gaps: Unknown[];
  readonly assumed: Unknown[];
}

function findWays(
  network: Network, which: ShortCircuitCase, { supply, units, impedance }: ShortCircuitModel, variant: Variant,
): Ways {
  const { buses, lines, transformers, threeWindingTransformers, externalGrids, earthingTransformers, frequencyHz, baseMva } = network;
  const { nodeOfBus, from, to } = supply;
  const size = impedance.re.length;
  const branches: Branches = {
    count: from.length,
    from: new Int32Array(from.length).fill(-1),
    to: new Int32Array(from.length).fill(-1),
    y: new Float64Array(8 * from.length),
  };
  const [g, b] = [new Float64Array(size), new Float64Array(size)];
  const leadsToEarth = new Uint8Array(size);
  const [gaps, assumed]: [Unknown[], Unknown[]] = [[], []];
  const kvOf = (bus: BusId): number => buses.get(bus).vnKv;
  const addToEarth = (node: number, y: Complex): void => {
    g[node] += y[0];
    b[node] += y[1];
    leadsToEarth[node] = 1;
  };

  for (const line of lines) {
    const { id, fromBus, toBus, r0OhmPerKm, x0OhmPerKm, c0NfPerKm } = line;
    const nodes = [from[id], to[id]];
    if (nodes[0] < 0) continue;
    if (r0OhmPerKm === undefined || x0OhmPerKm === undefined) assumed.push({ field: "r0OhmPerKm", item: line, nodes });
    if (c0NfPerKm === undefined && line.cNfPerKm !== 0) assumed.push({ field: "c0NfPerKm", item: line, nodes });
    const isOtherExtreme = variant === "r0OhmPerKm" && !isLowVoltage(kvOf(fromBus));
    const values = lineToEarth(line, isOtherExtreme ? 1 : USUAL.earthReturn);
    const cNfPerKm = variant === "no capacitance" ? 0 : values.cNfPerKm;
    const warmer = { ...values, cNfPerKm, rOhmPerKm: values.rOhmPerKm * heatFactor(line, which) };
    writeLine(branches.y, 8 * id, warmer, kvOf(fromBus), kvOf(toBus), frequencyHz, baseMva);
    [branches.from[id], branches.to[id]] = nodes;
    if (cNfPerKm !== 0) leadsToEarth[nodes[0]] = 1;
  }

  /**
   * Adds a transformer whose windings meet in one point. A current to earth gets there through the star points that are
   * earthed. From there it ends in a delta winding, magnetises the core, or goes on through another star point.
   */
  const addWindings = (firstBranch: number, mva: number, windings: readonly WindingToEarth[], magnetising: Complex): void => {
    const perUnit = mva / baseMva;
    const passes = ({ kind, node }: WindingToEarth): boolean => kind === "yn" && node >= 0;
    const endsInside = magnetising[0] !== 0 || magnetising[1] !== 0 || windings.some(({ kind }) => kind === "d");
    // Without another way out, no current gets in.
    const isDeadEnd = !endsInside && windings.filter(passes).length < 2;
    let sum = magnetising;
    for (const winding of windings) if (passes(winding) || winding.kind === "d") sum = add(sum, inverse(winding.z));
    for (const winding of windings) {
      const { kind, node, z, ratio } = winding;
      const y = inverse(z);
      // A zigzag winding balances such a current by itself, whatever the others do.
      if (kind === "zn" && node >= 0) addToEarth(node, scale(y, perUnit * ratio * ratio));
      if (!passes(winding) || isDeadEnd) continue;
      const own = scale(subtract(y, times(times(y, y), inverse(sum))), perUnit * ratio * ratio);
      g[node] += own[0];
      b[node] += own[1];
      if (endsInside) leadsToEarth[node] = 1;
    }
    PAIRS.forEach(([one, other], i) => {
      const [a, c] = [windings[one], windings[other]];
      if (c === undefined || !passes(a) || !passes(c)) return;
      const across = scale(inverse(times(times(a.z, c.z), sum)), -perUnit * a.ratio * c.ratio);
      branches.y.set([...across, ...across], 8 * (firstBranch + i) + 2);
      [branches.from[firstBranch + i], branches.to[firstBranch + i]] = [a.node, c.node];
    });
  };

  /** Notes what is unknown about a transformer, and returns the admittance of its core. */
  const examine = (
    item: Transformer | ThreeWindingTransformer, { hasInnerDelta }: VectorGroup, { whole, isWholeKnown, windings }: TransformerToEarth,
  ): Complex => {
    const { mag0Percent, mag0Rx = 0 } = item;
    const nodesOf = (some: readonly WindingToEarth[]): number[] => some.map(({ node }) => node);
    const earthed = windings.filter(({ kind, node }) => isEarthed(kind) && node >= 0);
    const unknown = earthed.filter(({ isStarPointUnknown }) => isStarPointUnknown);
    if (!isWholeKnown) assumed.push({ field: "vk0Percent", item, nodes: nodesOf(earthed) });
    if (unknown.length > 0) assumed.push({ field: "starPoint", item, sides: unknown.map(({ side }) => side), nodes: nodesOf(unknown) });

    // Next to a delta winding, the short-circuit voltage already covers the core. A zigzag winding does without it.
    const nodes = nodesOf(earthed.filter(({ kind }) => kind === "yn"));
    if (nodes.length === 0 || windings.some(({ kind }) => kind === "d")) return [0, 0];
    if (mag0Percent === undefined) (hasInnerDelta ? gaps : assumed).push({ field: "mag0Percent", item, nodes });
    const percent = mag0Percent ?? (variant === "mag0Percent" ? LOWEST_MAG0 : Infinity);
    if (percent === Infinity) return [0, 0];
    const x = (Math.hypot(...whole) * percent) / 100 / Math.hypot(1, mag0Rx);
    return inverse([x * mag0Rx, x]);
  };
  /** How the windings of a transformer are connected, if it has voltage and if that is known. */
  const connectionOf = (item: Transformer | ThreeWindingTransformer, nodes: readonly number[]): VectorGroup | undefined => {
    const connected = nodes.filter((node) => node >= 0);
    if (connected.length === 0) return undefined;
    const group = item.vectorGroup === undefined ? undefined : readVectorGroup(item.vectorGroup, nodes.length as 2 | 3);
    const { vectorGroup: given } = ("mvBus" in item ? threeWindingTransformers : transformers).inputs[item.id];
    if (group === undefined) gaps.push({ field: "vectorGroup", item, nodes: connected });
    else if (given === undefined) assumed.push({ field: "vectorGroup", item, nodes: connected });
    return group;
  };
  const correctionOf = new Map(units.map(({ transformer, correction }) => [transformer.id, correction]));
  for (const item of transformers) {
    const { id, vkPercent, vkrPercent, lvBus, snMva, parallel } = item;
    const branch = lines.size + id;
    const nodes = [from[branch], to[branch]];
    const group = connectionOf(item, nodes);
    if (group === undefined) continue;
    const correction = correctionOf.get(id) ?? transformerCorrection(item, vkPercent, vkrPercent, kvOf(lvBus), which);
    const toEarth = transformerToEarth(network, item, group.windings, nodes, correction);
    addWindings(branch, snMva * parallel, toEarth.windings, examine(item, group, toEarth));
  }
  for (const item of threeWindingTransformers) {
    const first = firstPairOf(network, item);
    const nodes = [from[first], to[first], to[first + 1]];
    const group = connectionOf(item, nodes);
    if (group === undefined) continue;
    const toEarth = threeWindingsToEarth(network, item, group.windings, nodes, which);
    addWindings(first, item.snHvMva, toEarth.windings, examine(item, group, toEarth));
  }

  const addOhm = (bus: BusId, z: Complex): void => addToEarth(nodeOfBus[bus], scale(inverse(z), kvOf(bus) ** 2 / baseMva));
  for (const grid of externalGrids) {
    const nodes = [nodeOfBus[grid.bus]];
    if (!grid.inService || nodes[0] < 0) continue;
    const z = gridToEarth(network, grid, which);
    if (z === undefined) gaps.push({ field: "x0x", item: grid, nodes });
    if (z === undefined || z === "not earthed") continue;
    const isRatioKnown = grid.r0x0Max !== undefined || (which.extreme === "min" && grid.r0x0Min !== undefined);
    if (!isRatioKnown) assumed.push({ field: "r0x0", item: grid, nodes });
    addOhm(grid.bus, z);
  }
  for (const { inService, bus, x0Ohm, r0Ohm, rnOhm, xnOhm } of earthingTransformers) {
    if (inService && nodeOfBus[bus] >= 0) addOhm(bus, [r0Ohm + 3 * rnOhm, x0Ohm + 3 * xnOhm]);
  }

  const partOf = findParts(size, branches);
  const hasWay = new Uint8Array(size);
  leadsToEarth.forEach((leads, node) => {
    if (leads === 1) hasWay[partOf[node]] = 1;
  });
  // Without any way to earth, the voltage of a part could be anything. This number only keeps the matrix solvable.
  for (let i = 0; i < size; i++) if (hasWay[partOf[i]] === 0) g[i] += 1;
  return { admittance: buildAdmittance(size, branches, g, b), partOf, hasWay, gaps, assumed };
}

/** The same number for all nodes that branches join. */
function findParts(size: number, { count, from, to }: Branches): Int32Array {
  const first = Int32Array.from({ length: size }, (_, i) => i);
  const find = (node: number): number => {
    let i = node;
    while (first[i] !== i) i = first[i] = first[first[i]];
    return i;
  };
  for (let k = 0; k < count; k++) if (from[k] >= 0) first[find(from[k])] = find(to[k]);
  return first.map((_, i) => find(i));
}
