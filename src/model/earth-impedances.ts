import { add, type Complex, inverse, scale, subtract, times } from "../linalg/complex.ts";
import type { BusId, ExternalGrid, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { Winding } from "../network/vector-group.ts";
import { returnImpedance } from "./neutral.ts";
import { type Extreme, isLowVoltage, type ShortCircuitCase, USUAL, voltageFactor } from "./short-circuit-case.ts";
import { transformerCorrection } from "./short-circuit-model.ts";
import { gridImpedance } from "./short-circuit-sources.ts";
import { PAIRS, windingImpedances } from "./three-windings.ts";

/** A cable has far more capacitance than an overhead line. */
export const isCable = ({ cNfPerKm }: Line): boolean => cNfPerKm > 50;

/** The line with its values for currents that return through the earth. Unknown impedances become a multiple of the usual. */
export function lineToEarth(line: Line, multiple: number): Line {
  const { r0OhmPerKm, x0OhmPerKm } = returnImpedance(line, multiple);
  return {
    ...line,
    rOhmPerKm: r0OhmPerKm,
    xOhmPerKm: x0OhmPerKm,
    // Overhead lines also have capacitance between their conductors, which does not count here.
    cNfPerKm: line.c0NfPerKm ?? line.cNfPerKm * (isCable(line) ? 1 : 0.5),
    gUsPerKm: 0,
  };
}

/** A transformer as a current to earth sees it. */
export interface TransformerToEarth {
  /** Its impedance without any correction, in per unit of the rated power and voltage. */
  readonly whole: Complex;
  /** Whether the grid says how large that is. */
  readonly isWholeKnown: boolean;
  readonly windings: readonly WindingToEarth[];
}

/** Which voltage a winding is for. */
export type Side = "high" | "medium" | "low";

export interface WindingToEarth {
  readonly side: Side;
  readonly kind: Winding;
  /** -1 if it is not connected. */
  readonly node: number;
  /** Between its bus and the point where all windings meet, in per unit of the rated power and voltage. */
  readonly z: Complex;
  /** Voltage of the bus divided by the rated voltage. */
  readonly ratio: number;
  /** Whether nothing says what is between its star point and earth. At low voltage, that is usually nothing. */
  readonly isStarPointUnknown: boolean;
}

export function transformerToEarth(
  network: Network, item: Transformer, kinds: readonly Winding[], nodes: readonly number[], correction: number,
): TransformerToEarth {
  const { hvBus, lvBus, snMva, vnHvKv, vnLvKv, vkPercent, vkrPercent, vk0Percent, vkr0Percent } = item;
  const { x0Share, zigzagShare } = USUAL;
  const usualShare: Complex = kinds.includes("zn") ? [zigzagShare, zigzagShare] : [1, x0Share];
  const whole = shortCircuitVoltage(vkPercent, vkrPercent, vk0Percent, vkr0Percent, usualShare);
  // If only one winding lets such a current in, all of the impedance is on its side. A zigzag winding at high voltage does so
  // too, because the other one does not notice its current. pandapower divides the impedance there as well.
  const isDecoupled = kinds[0] === "zn";
  const hvShare = item.si0HvPartial ?? (isDecoupled ? 1 : USUAL.si0HvPartial);
  const isShared = isDecoupled || kinds.every((kind) => kind === "yn" || kind === "d");
  const shares = isShared ? [hvShare, 1 - hvShare] : [1, 1];
  const winding = (i: number, side: Side, bus: BusId, kv: number, rn?: number, xn?: number): WindingToEarth =>
    windingToEarth(network, side, bus, kv, snMva, scale(whole, shares[i] * correction), kinds[i], nodes[i], rn, xn);
  const windings = [
    winding(0, "high", hvBus, vnHvKv, item.rnHvOhm, item.xnHvOhm),
    winding(1, "low", lvBus, vnLvKv, item.rnLvOhm, item.xnLvOhm),
  ];
  return { whole, isWholeKnown: vk0Percent !== undefined, windings };
}

/**
 * Here, the impedance through the windings for high and medium voltage stands for the whole one. Only short circuits have a
 * case, which corrects the impedances.
 */
export function threeWindingsToEarth(
  network: Network, item: ThreeWindingTransformer, kinds: readonly Winding[], nodes: readonly number[], which?: ShortCircuitCase,
): TransformerToEarth {
  const { snHvMva, snMvMva, hvBus, mvBus, lvBus, vnHvKv, vnMvKv, vnLvKv } = item;
  const between = (side: "Hv" | "Mv" | "Lv", lowerBus: BusId): { z: Complex; vk0: number; vkr0: number } => {
    const [vk, vkr] = [item[`vk${side}Percent`], item[`vkr${side}Percent`]];
    const z = shortCircuitVoltage(vk, vkr, item[`vk0${side}Percent`], item[`vkr0${side}Percent`], [1, USUAL.x0Share]);
    const percent = 100 * (which === undefined ? 1 : transformerCorrection(item, vk, vkr, network.buses.get(lowerBus).vnKv, which));
    return { z, vk0: Math.hypot(...z) * percent, vkr0: z[0] * percent };
  };
  const [hvMv, mvLv, hvLv] = [between("Hv", mvBus), between("Mv", lvBus), between("Lv", lvBus)];
  const impedances = windingImpedances({
    ...item,
    vkHvPercent: hvMv.vk0, vkrHvPercent: hvMv.vkr0,
    vkMvPercent: mvLv.vk0, vkrMvPercent: mvLv.vkr0,
    vkLvPercent: hvLv.vk0, vkrLvPercent: hvLv.vkr0,
  });
  const winding = (i: number, side: Side, bus: BusId, kv: number, rn?: number, xn?: number): WindingToEarth =>
    windingToEarth(network, side, bus, kv, snHvMva, impedances[i], kinds[i], nodes[i], rn, xn);
  return {
    whole: scale(hvMv.z, snHvMva / Math.min(snHvMva, snMvMva)),
    isWholeKnown: ![item.vk0HvPercent, item.vk0MvPercent, item.vk0LvPercent].includes(undefined),
    windings: [
      winding(0, "high", hvBus, vnHvKv, item.rnHvOhm, item.xnHvOhm),
      winding(1, "medium", mvBus, vnMvKv, item.rnMvOhm, item.xnMvOhm),
      winding(2, "low", lvBus, vnLvKv, item.rnLvOhm, item.xnLvOhm),
    ],
  };
}

const reactive = (vk: number, vkr: number): number => Math.sqrt(Math.max(0, vk * vk - vkr * vkr));

/**
 * The short-circuit voltage for currents to earth, resistive and reactive. Unknown ones become a share of the usual. Like the
 * usual one, it can be negative, which turns the reactance around.
 */
function shortCircuitVoltage(
  vk: number, vkr: number, vk0: number | undefined, vkr0: number | undefined, [rShare, xShare]: Complex,
): Complex {
  const sign = Math.sign(vk0 ?? vk) / 100;
  if (vk0 === undefined) return [(vkr0 ?? rShare * Math.abs(vkr)) / 100, sign * xShare * reactive(vk, vkr)];
  const r = vkr0 ?? Math.abs((vkr / vk) * vk0);
  return [r / 100, sign * reactive(vk0, r)];
}

function windingToEarth(
  { buses }: Network, side: Side, bus: BusId, kv: number, mva: number, z: Complex, kind: Winding, node: number, rn?: number,
  xn?: number,
): WindingToEarth {
  // What is between star point and earth counts three times, because it carries the currents of all three conductors.
  const whole = add(z, scale([rn ?? 0, xn ?? 0], (3 * mva) / (kv * kv)));
  return {
    side,
    kind,
    node,
    // Impedances can cancel out, or a share of 0 leaves nothing. This is too small to change any result noticeably.
    z: Math.hypot(...whole) < 1e-7 ? [0, 1e-7] : whole,
    ratio: buses.get(bus).vnKv / kv,
    isStarPointUnknown: rn === undefined && xn === undefined && !isLowVoltage(kv),
  };
}

/** What a transformer does with currents to earth, in per unit of the voltages of its buses. */
export interface StarPoints {
  /** For each winding, the admittance that its bus meets there. Undefined if no such current gets in. */
  readonly own: ReadonlyArray<Complex | undefined>;
  /** For each of PAIRS, the admittance between the two buses. Undefined if no such current gets from one to the other. */
  readonly across: ReadonlyArray<Complex | undefined>;
  /** For each winding, whether a current that gets in there can end inside of the transformer. */
  readonly leadsToEarth: readonly boolean[];
}

/**
 * Connects the windings of a transformer, which meet in one point. A current to earth gets there through the star points that
 * are earthed. From there it ends in a delta winding, magnetises the core, or goes on through another star point.
 */
export function connectStarPoints(windings: readonly WindingToEarth[], magnetising: Complex, perUnit: number): StarPoints {
  const passes = ({ kind, node }: WindingToEarth): boolean => kind === "yn" && node >= 0;
  const isZigzag = ({ kind, node }: WindingToEarth): boolean => kind === "zn" && node >= 0;
  const endsInside = magnetising[0] !== 0 || magnetising[1] !== 0 || windings.some(({ kind }) => kind === "d");
  // Without another way out, no current gets in.
  const isDeadEnd = !endsInside && windings.filter(passes).length < 2;
  let sum = magnetising;
  for (const winding of windings) if (passes(winding) || winding.kind === "d") sum = add(sum, inverse(winding.z));
  return {
    own: windings.map((winding) => {
      const { z, ratio } = winding;
      const y = inverse(z);
      // A zigzag winding balances such a current by itself, whatever the others do.
      if (isZigzag(winding)) return scale(y, perUnit * ratio * ratio);
      if (!passes(winding) || isDeadEnd) return undefined;
      return scale(subtract(y, times(times(y, y), inverse(sum))), perUnit * ratio * ratio);
    }),
    across: PAIRS.map(([one, other]) => {
      const [a, c] = [windings[one], windings[other]];
      if (c === undefined || !passes(a) || !passes(c)) return undefined;
      return scale(inverse(times(times(a.z, c.z), sum)), -perUnit * a.ratio * c.ratio);
    }),
    leadsToEarth: windings.map((winding) => isZigzag(winding) || (passes(winding) && endsInside)),
  };
}

/** The admittance of a core, given its magnetising impedance in percent of vk0Percent. */
export function coreToEarth(whole: Complex, percent: number, rx: number): Complex {
  if (percent === Infinity) return [0, 0];
  const x = (Math.hypot(...whole) * percent) / 100 / Math.hypot(1, rx);
  return inverse([x * rx, x]);
}

/** The impedance of the wider grid for currents to earth in ohm. Undefined if it is not known. */
export function gridToEarth(network: Network, grid: ExternalGrid, which: ShortCircuitCase): Complex | "not earthed" | undefined {
  const { x0xMax, x0xMin, r0x0Max = USUAL.r0x0, r0x0Min = r0x0Max, ik1MaxKa, ik1MinKa } = grid;
  if (ik1MaxKa === 0 || ik1MinKa === 0) return "not earthed";
  const ratioFor = (extreme: Extreme): number | undefined => {
    const [ratio, r0x0, ik1Ka] = extreme === "max" ? [x0xMax, r0x0Max, ik1MaxKa] : [x0xMin, r0x0Min, ik1MinKa];
    return ratio ?? reactanceRatio(network, grid, { ...which, extreme }, r0x0, ik1Ka);
  };
  const ratio = ratioFor(which.extreme) ?? ratioFor("max");
  if (ratio === undefined) return undefined;
  const x0 = ratio * gridImpedance(network, grid, which).x;
  return [(which.extreme === "max" ? r0x0Max : r0x0Min) * x0, x0];
}

/**
 * The reactance for currents to earth divided by the usual one, if the current of such a fault is known. It tells how large
 * all impedances on its way are together. Twice the usual one is known, and the rest is the one for the earth.
 */
function reactanceRatio(
  network: Network, grid: ExternalGrid, which: ShortCircuitCase, r0x0: number, ik1Ka: number | undefined,
): number | undefined {
  if (ik1Ka === undefined) return undefined;
  const { r, x } = gridImpedance(network, grid, which);
  const { vnKv } = network.buses.get(grid.bus);
  const total = (Math.sqrt(3) * voltageFactor(vnKv, which) * vnKv) / ik1Ka;
  const [a, half, c] = [1 + r0x0 * r0x0, 2 * (r0x0 * r + x), 4 * (r * r + x * x) - total * total];
  const x0 = (Math.sqrt(Math.max(0, half * half - a * c)) - half) / a;
  // The short-circuit power for this case may be unknown.
  return Number.isNaN(x0) ? undefined : x0 / x;
}
