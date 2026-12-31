import { type GridModel, knownP } from "../model/grid-model.ts";
import { allLoads, drawnParts } from "../model/loads.ts";
import { PAIRS } from "../model/three-windings.ts";
import type { BusId, Load } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { Follower } from "../profiles/followers.ts";
import type { RepeatedSolver } from "../solver/repeated-solver.ts";
import { ENERGIES, type MomentValues } from "./collect-over-time.ts";
import type { EngineResult } from "./result-types.ts";

const [LOADS, UNSUPPLIED, STATIC_GENERATORS, GENERATORS, FROM_GRID, TO_GRID, SHUNTS, LOSSES] = ENERGIES.keys();

/** Takes what the collector needs from the result of an engine. */
export function readMoment(result: Extract<EngineResult, { converged: true }>, into: MomentValues): void {
  const { buses, lines, transformers, threeWindingTransformers, externalGrids, generators, totals } = result;
  buses.forEach((bus, i) => (into.vmPu[i] = bus.energised ? bus.vmPu : NaN));
  [...lines, ...transformers, ...threeWindingTransformers].forEach((item, i) => {
    into.loadingPercent[i] = item.loadingPercent ?? NaN;
    into.lossesMw[i] = item.plMw;
  });
  const powerMw = into.powerMw.fill(0);
  for (const { pMw } of generators) powerMw[GENERATORS] += pMw;
  for (const { pMw } of externalGrids) powerMw[pMw > 0 ? FROM_GRID : TO_GRID] += Math.abs(pMw);
  powerMw[LOADS] = totals.loadMw;
  powerMw[UNSUPPLIED] = totals.unsuppliedLoadMw;
  powerMw[SHUNTS] = totals.shuntMw;
  powerMw[LOSSES] = totals.lossesMw;
  powerMw[STATIC_GENERATORS] = totals.generationMw - powerMw[GENERATORS] - powerMw[FROM_GRID] + powerMw[TO_GRID];
}

/**
 * Returns a function that works out the same directly from the present solution of a solver, without building a whole
 * result. It gets the values that the followers have at that moment.
 */
export function watchSolver(
  model: GridModel, solver: RepeatedSolver, network: Network, followers: readonly Follower[],
): (values: Float64Array, into: MomentValues) => void {
  const measureBranches = watchBranches(model, solver, network);
  const measurePowers = watchPowers(model, solver, network, followers);
  return (values, into) => {
    const { vmPu, lossesMw, powerMw } = into;
    for (let bus = 0; bus < vmPu.length; bus++) {
      const node = model.nodeOfBus[bus];
      vmPu[bus] = node < 0 ? NaN : solver.vm[node];
    }
    measureBranches(into);
    measurePowers(values, powerMw);
    for (let i = 0; i < lossesMw.length; i++) powerMw[LOSSES] += lossesMw[i];
  };
}

/** The loading and the losses of lines and transformers. */
function watchBranches({ baseMva, branches }: GridModel, { re, im }: RepeatedSolver, network: Network): (into: MomentValues) => void {
  const { count, from, to, y } = branches;
  const { buses, lines, transformers, threeWindingTransformers } = network;
  /** The square of the loading in percent, for a current of 1 pu at a bus. */
  const perPu = (bus: BusId, vnKv: number, snMva: number): number =>
    ((100 * baseMva * vnKv) / (buses.get(bus).vnKv * snMva)) ** 2;
  const ends = [
    ...Array.from(lines, ({ fromBus, toBus, maxIKa = NaN, df, parallel }) => {
      // The voltage has no effect here, because the limit is a current.
      return [fromBus, toBus].map((bus) => perPu(bus, 1, Math.sqrt(3) * maxIKa * df * parallel));
    }),
    ...Array.from(transformers, ({ hvBus, lvBus, vnHvKv, vnLvKv, snMva, df, parallel }) => {
      return [perPu(hvBus, vnHvKv, snMva * df * parallel), perPu(lvBus, vnLvKv, snMva * df * parallel)];
    }),
  ];
  const [perFrom, perTo] = [0, 1].map((end) => Float64Array.from(ends, (each) => each[end]));
  const windings = Array.from(threeWindingTransformers, (item) => [
    perPu(item.hvBus, item.vnHvKv, item.snHvMva), perPu(item.mvBus, item.vnMvKv, item.snMvMva),
    perPu(item.lvBus, item.vnLvKv, item.snLvMva),
  ]);

  // The current that flows into a branch at each end, in per unit.
  const current = new Float64Array(4);
  /** Returns what the branch loses. */
  const measure = (k: number): number => {
    const [f, t, o] = [from[k], to[k], 8 * k];
    if (f < 0) {
      current.fill(0);
      return 0;
    }
    current[0] = y[o] * re[f] - y[o + 1] * im[f] + y[o + 2] * re[t] - y[o + 3] * im[t];
    current[1] = y[o] * im[f] + y[o + 1] * re[f] + y[o + 2] * im[t] + y[o + 3] * re[t];
    current[2] = y[o + 4] * re[f] - y[o + 5] * im[f] + y[o + 6] * re[t] - y[o + 7] * im[t];
    current[3] = y[o + 4] * im[f] + y[o + 5] * re[f] + y[o + 6] * im[t] + y[o + 7] * re[t];
    return baseMva * (re[f] * current[0] + im[f] * current[1] + re[t] * current[2] + im[t] * current[3]);
  };
  const pairs = ends.length;
  const sides = new Float64Array(6);
  return ({ loadingPercent, lossesMw }) => {
    for (let k = 0; k < pairs; k++) {
      lossesMw[k] = measure(k);
      const [atFrom, atTo] = [current[0] ** 2 + current[1] ** 2, current[2] ** 2 + current[3] ** 2];
      loadingPercent[k] = Math.sqrt(Math.max(atFrom * perFrom[k], atTo * perTo[k]));
    }
    for (let first = pairs; first < count; first += PAIRS.length) {
      const item = pairs + (first - pairs) / PAIRS.length;
      sides.fill(0);
      lossesMw[item] = 0;
      PAIRS.forEach(([a, b], k) => {
        lossesMw[item] += measure(first + k);
        for (const [side, end] of [[a, 0], [b, 2]]) {
          sides[2 * side] += current[end];
          sides[2 * side + 1] += current[end + 1];
        }
      });
      const squares = windings[item - pairs].map((perSide, side) => perSide * (sides[2 * side] ** 2 + sides[2 * side + 1] ** 2));
      loadingPercent[item] = Math.sqrt(Math.max(...squares));
    }
  };
}

/** The power of everything that has its own place in the energies, except for losses. */
function watchPowers(
  model: GridModel, { vm, p }: RepeatedSolver, network: Network, followers: readonly Follower[],
): (values: Float64Array, powerMw: Float64Array) => void {
  const { baseMva, nodeOfBus, pI, pZ } = model;
  const { staticGenerators, generators, shunts, externalGrids, buses } = network;
  const nodeOf = ({ bus }: { bus: BusId }): number => nodeOfBus[bus];
  const isActive = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOf(item) >= 0;

  // What there is always, and what each value adds. The part of a load that depends on the voltage comes later.
  const always = new Float64Array(ENERGIES.length);
  const shares: Array<{ energy: number; column: number; mw: number }> = [];
  const loads = allLoads(network);
  for (const load of loads.filter(({ inService }) => inService)) {
    if (isActive(load)) always[LOADS] += drawnParts(load).p[0];
    else always[UNSUPPLIED] += load.pMw * load.scaling;
  }
  for (const item of [...staticGenerators].filter(isActive)) always[STATIC_GENERATORS] += item.pMw * item.scaling;
  for (const item of [...generators].filter(isActive)) if (!item.slack) always[GENERATORS] += item.pMw * item.scaling;
  for (const { list, item, column, mwPerValue } of followers) {
    const mw = mwPerValue * item.scaling;
    if (!isActive(item)) {
      if (list === "loads") shares.push({ energy: UNSUPPLIED, column, mw });
    } else if (list === "loads") {
      shares.push({ energy: LOADS, column, mw: drawnParts({ ...(item as Load), pMw: mwPerValue }).p[0] });
    } else shares.push({ energy: list === "generators" ? GENERATORS : STATIC_GENERATORS, column, mw });
  }
  const dependsOnVoltage = loads.some(({ constZPPercent, constIPPercent }) => constZPPercent !== 0 || constIPPercent !== 0);

  const shuntsAt = [...shunts].filter((shunt) => isActive(shunt) && shunt.pMw !== 0).map((shunt) => {
    const { bus, pMw, step, vnKv = buses.get(bus).vnKv } = shunt;
    return { node: nodeOf(shunt), mw: pMw * step * (buses.get(bus).vnKv / vnKv) ** 2 };
  });
  // External grids and slack generators at one node cover equal shares of what is missing there.
  const covering = new Map<number, { grids: number; all: number }>();
  for (const item of [...externalGrids, ...[...generators].filter(({ slack }) => slack)].filter(isActive)) {
    const { grids, all } = covering.get(nodeOf(item)) ?? { grids: 0, all: 0 };
    covering.set(nodeOf(item), { grids: grids + ("slack" in item ? 0 : 1), all: all + 1 });
  }

  return (values, powerMw) => {
    powerMw.set(always);
    for (const { energy, column, mw } of shares) powerMw[energy] += values[column] * mw;
    // The model counts loads as negative.
    if (dependsOnVoltage) for (let i = 0; i < vm.length; i++) powerMw[LOADS] -= vm[i] * (pI[i] + vm[i] * pZ[i]) * baseMva;
    for (const { node, mw } of shuntsAt) powerMw[SHUNTS] += mw * vm[node] ** 2;
    for (const [node, { grids, all }] of covering) {
      const missing = (p[node] - knownP(model, node, vm[node])) * baseMva;
      powerMw[missing > 0 ? FROM_GRID : TO_GRID] += Math.abs(missing) * (grids / all);
      powerMw[GENERATORS] += missing * (1 - grids / all);
    }
  };
}
