import { averageMw } from "../network/average-power.ts";
import type { BusId, StaticGenerator, StaticGeneratorId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { loadsAndBatteries } from "./batteries.ts";
import { ratedMvaOf } from "./rated-power.ts";

/**
 * How much of their power static generators with a limit can feed in, as a share. What counts is what reaches the grid from
 * their bus, so what the loads and batteries there draw comes first.
 */
export function shareLeft(couldMw: number, mostMw: number, drawnMw: number): number {
  const room = Math.max(0, mostMw + drawnMw);
  return couldMw > room ? room / couldMw : 1;
}

/**
 * What the limit of a static generator is a share of. Unlimited if its pMw could not even make its energy all year long, because
 * then it is not its size. Without any pMw, it is just the average of a year.
 */
export const sizeMwOf = ({ pMw, scaling, mwhPerYear = 0 }: StaticGenerator): number =>
  mwhPerYear > 0 && Math.abs(pMw) <= averageMw(mwhPerYear) ? Infinity : Math.abs(pMw) * Math.max(1, scaling);

/** The most that may reach the grid from a static generator with a limit, given its size. */
export const mostMwOf = ({ maxFeedInPercent }: StaticGenerator, sizeMw: number): number =>
  maxFeedInPercent === 0 ? 0 : (maxFeedInPercent! / 100) * sizeMw;

/** How much more each static generator with a limit could feed in, in MW. */
export type HeldBackMw = ReadonlyMap<StaticGeneratorId, number>;

/** The grid at one moment with what its static generators can feed in under their limits. Without any, it is the same one. */
export function atLimits(network: Network): { readonly grid: Network; readonly heldBackMw: HeldBackMw } {
  const limitedAt = new Map<BusId, StaticGenerator[]>();
  const heldBackMw = new Map<StaticGeneratorId, number>();
  for (const item of network.staticGenerators) {
    if (item.maxFeedInPercent === undefined) continue;
    heldBackMw.set(item.id, 0);
    if (item.inService) limitedAt.set(item.bus, [...(limitedAt.get(item.bus) ?? []), item]);
  }
  if (limitedAt.size === 0) return { grid: network, heldBackMw };
  const drawnAt = new Map<BusId, number>();
  for (const { inService, bus, pMw, scaling } of loadsAndBatteries(network)) {
    if (inService) drawnAt.set(bus, (drawnAt.get(bus) ?? 0) + pMw * scaling);
  }
  const grid = network.copy();
  for (const [bus, here] of limitedAt) {
    const sum = (mwOf: (item: StaticGenerator) => number): number => here.reduce((mw, item) => mw + mwOf(item), 0);
    const share = shareLeft(sum(({ pMw, scaling }) => pMw * scaling), sum((item) => mostMwOf(item, sizeMwOf(item))), drawnAt.get(bus) ?? 0);
    for (const item of here) {
      const { id, pMw, qMvar, scaling, qCurve } = item;
      // An inverter that is held back is as large as before.
      const rated = qCurve === undefined ? {} : { snMva: ratedMvaOf(item) || undefined };
      const less = share < 1 ? { pMw: pMw * share, qMvar: qMvar * share } : {};
      grid.staticGenerators.update(id, { maxFeedInPercent: undefined, ...rated, ...less });
      heldBackMw.set(id, pMw * scaling * (1 - share));
    }
  }
  return { grid, heldBackMw };
}
