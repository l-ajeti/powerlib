import type { QCurvePoint, StaticGenerator, StaticGeneratorId } from "../network/equipment.ts";
import { ratedMvaOf } from "./rated-power.ts";

/** An inverter whose reactive power goes by the voltage at its node. */
export interface Inverter {
  readonly id: StaticGeneratorId;
  readonly points: readonly QCurvePoint[];
  /** Its rated power in per unit, or 0 while it is off. This can change from one moment to the next. */
  size: number;
}

/** The German rule for low voltage, VDE-AR-N 4105, asks for a power factor down to 0.9, and up to this rating for 0.95. */
const SMALL_MVA = 0.0046;
const lowestCosPhi = (ratedMva: number): number => (ratedMva < SMALL_MVA + 1e-9 ? 0.95 : 0.9);

/** The curve of that rule. An inverter leaves the voltage alone near 1 pu, and does all it can from 7% away on. */
const usualPoints = (cosPhi: number): readonly QCurvePoint[] => {
  const most = Math.sqrt(1 - cosPhi ** 2);
  return [[0.93, most], [0.97, 0], [1.03, 0], [1.07, -most]];
};
const USUAL_POINTS = new Map([0.95, 0.9].map((cosPhi) => [cosPhi, usualPoints(cosPhi)]));

/** The curve of a static generator whose reactive power goes by the voltage. */
export function pointsOf(generator: StaticGenerator): readonly QCurvePoint[] | undefined {
  const { qCurve } = generator;
  if (qCurve === undefined || qCurve === "cosPhi(P)") return undefined;
  return qCurve === "Q(V)" ? USUAL_POINTS.get(lowestCosPhi(ratedMvaOf(generator)))! : qCurve;
}

/** What counts of the rated power. An inverter that feeds in nothing is off, as solar plants are at night. */
export const activeMva = (ratedMva: number, pMw: number): number => (pMw === 0 ? 0 : ratedMva);

/**
 * What "cosPhi(P)" feeds in at this power, in Mvar: nothing up to half of the rated power. From there on, the power factor
 * falls evenly, and the inverter draws reactive power.
 */
export function mvarByPower(ratedMva: number, pMw: number): number {
  if (!(pMw > ratedMva / 2)) return 0;
  const cosPhi = 1 - (1 - lowestCosPhi(ratedMva)) * Math.min(1, (2 * pMw) / ratedMva - 1);
  return -pMw * Math.sqrt(1 / cosPhi ** 2 - 1);
}

/** The reactive power that a static generator feeds in at this voltage, in Mvar. */
export function mvarAt(generator: StaticGenerator, vmPu: number): number {
  const { qCurve, qMvar, scaling } = generator;
  if (qCurve === undefined) return qMvar * scaling;
  const [ratedMva, pMw] = [ratedMvaOf(generator), generator.pMw * scaling];
  const points = pointsOf(generator);
  if (points === undefined) return mvarByPower(ratedMva, pMw);
  const size = activeMva(ratedMva, pMw);
  return size === 0 ? 0 : size * shareAt(points, vmPu);
}

/** What all of these inverters feed in together at this voltage. */
export function fedInAt(inverters: readonly Inverter[] | undefined, vm: number): number {
  let sum = 0;
  if (inverters !== undefined) for (const { points, size } of inverters) sum += size * shareAt(points, vm);
  return sum;
}

/** How fast that changes with the voltage. */
export function slopeAt(inverters: readonly Inverter[] | undefined, vm: number): number {
  let sum = 0;
  if (inverters !== undefined) for (const { points, size } of inverters) sum += size * slopeOf(points, placeOf(points, vm));
  return sum;
}

/** How many points of the curve are at this voltage or below. */
function placeOf(points: readonly QCurvePoint[], vm: number): number {
  let place = 0;
  while (place < points.length && points[place][0] <= vm) place++;
  return place;
}

/** How steep the curve is before this point. It is flat at both ends. */
function slopeOf(points: readonly QCurvePoint[], place: number): number {
  if (place === 0 || place === points.length) return 0;
  const [before, after] = [points[place - 1], points[place]];
  return (after[1] - before[1]) / (after[0] - before[0]);
}

function shareAt(points: readonly QCurvePoint[], vm: number): number {
  const place = placeOf(points, vm);
  if (place === 0) return points[0][1];
  const [from, share] = points[place - 1];
  return share + slopeOf(points, place) * (vm - from);
}

/**
 * Where to go on from one voltage, if the next step leads to another one. It stops in the middle of the first steep part
 * that it would pass completely. Otherwise, a solver can jump back and forth between the flat parts next to it forever.
 */
export function withoutLeap(inverters: readonly Inverter[] | undefined, from: number, to: number): number {
  let stop = to;
  if (inverters === undefined) return stop;
  const [low, high] = [Math.min(from, to), Math.max(from, to)];
  for (const { points, size } of inverters) {
    if (size === 0) continue;
    for (let i = 1; i < points.length; i++) {
      const [before, after] = [points[i - 1], points[i]];
      if (before[1] === after[1] || before[0] < low || after[0] > high) continue;
      const middle = (before[0] + after[0]) / 2;
      if (Math.abs(middle - from) < Math.abs(stop - from)) stop = middle;
    }
  }
  return stop;
}
