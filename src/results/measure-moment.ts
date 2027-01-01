import { type GridModel, knownP } from "../model/grid-model.ts";
import { allLoads, drawnParts } from "../model/loads.ts";
import { neutralShare } from "../model/neutral.ts";
import { PHASES } from "../model/phases.ts";
import { PAIRS } from "../model/three-windings.ts";
import type { BusId, Load } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { Follower } from "../profiles/followers.ts";
import type { RepeatedSolver } from "../solver/repeated-solver.ts";
import { busiestOf, SAME_PERCENT, SAME_PU, SAME_SHARE } from "./busiest-phase.ts";
import { ALL_ALIKE, CONDUCTORS, ENERGIES, FIRST_PHASE, type MomentValues } from "./collect-over-time.ts";
import { type End, isPhaseModel, PhaseFlows, type PhaseModel } from "./phase-flows.ts";
import { PARTS_OF_SIDES } from "./read-solution.ts";
import type { EngineResult } from "./result-types.ts";

const [
  LOADS, UNSUPPLIED, STATIC_GENERATORS, GENERATORS, FROM_GRID, TO_GRID, SHUNTS, LOSSES, TO_BATTERIES, FROM_BATTERIES,
] = ENERGIES.keys();

/** Takes what the collector needs from the result of an engine. */
export function readMoment(result: Extract<EngineResult, { converged: true }>, into: MomentValues): void {
  const { buses, lines, transformers, threeWindingTransformers, externalGrids, generators, batteries = [], totals } = result;
  buses.forEach(({ energised, vmPu, phases, unbalancePercent = 0 }, i) => {
    const [one, two, three] = PHASES.map((phase) => (energised ? phases?.[phase].vmPu ?? vmPu : NaN));
    noteVoltages(into, i, one, two, three);
    if (i < into.unbalancePercent.length) into.unbalancePercent[i] = energised ? unbalancePercent : NaN;
  });
  [...lines, ...transformers, ...threeWindingTransformers].forEach((item, i) => {
    into.loadingPercent[i] = item.loadingPercent ?? NaN;
    into.busiestOn[i] = CONDUCTORS.indexOf(busiestOf(item));
    into.lossesMw[i] = item.plMw;
  });
  const powerMw = into.powerMw.fill(0);
  for (const { pMw } of generators) powerMw[GENERATORS] += pMw;
  for (const { pMw } of externalGrids) powerMw[pMw > 0 ? FROM_GRID : TO_GRID] += Math.abs(pMw);
  for (const { pMw } of batteries) powerMw[pMw > 0 ? TO_BATTERIES : FROM_BATTERIES] += Math.abs(pMw);
  powerMw[LOADS] = totals.loadMw;
  powerMw[UNSUPPLIED] = totals.unsuppliedLoadMw;
  powerMw[SHUNTS] = totals.shuntMw;
  powerMw[LOSSES] = totals.lossesMw;
  powerMw[STATIC_GENERATORS] = totals.generationMw - powerMw[GENERATORS] - powerMw[FROM_GRID] + powerMw[TO_GRID];
}

/** Notes the lowest and highest voltage of a bus, given those on L1, L2 and L3. */
function noteVoltages(
  { lowestPu, highestPu, lowestOn, highestOn }: MomentValues, bus: number, one: number, two: number, three: number,
): void {
  const [low, high] = [Math.min(one, two, three), Math.max(one, two, three)];
  const numberOf = (vmPu: number): number => FIRST_PHASE + (one === vmPu ? 0 : two === vmPu ? 1 : 2);
  const differ = high - low > SAME_PU;
  lowestPu[bus] = low;
  highestPu[bus] = high;
  lowestOn[bus] = differ ? numberOf(low) : ALL_ALIKE;
  highestOn[bus] = differ ? numberOf(high) : ALL_ALIKE;
}

/**
 * Returns a function that works out the same directly from the present solution of a solver, without building a whole
 * result. It gets the values that the followers have at that moment.
 */
export function watchSolver(
  model: GridModel, solver: RepeatedSolver, network: Network, followers: readonly Follower[],
): (values: Float64Array, into: MomentValues) => void {
  const measureGrid = isPhaseModel(model) ? watchPhases(model, solver, network) : watchBalanced(model, solver, network);
  const measurePowers = watchPowers(model, solver, network, followers);
  return (values, into) => {
    const { lossesMw, powerMw } = into;
    measureGrid(into);
    measurePowers(values, powerMw);
    for (let i = 0; i < lossesMw.length; i++) powerMw[LOSSES] += lossesMw[i];
  };
}

/** A line or transformer whose current gets measured on each phase. */
export interface LoadedItem {
  readonly sides: ReadonlyArray<{
    /** The ends of branches that the current on this side comes from. */
    readonly parts: ReadonlyArray<readonly [branch: number, end: End]>;
    /** The square of the loading in percent with a current of 1 pu. NaN if the limit is unknown. */
    readonly perPu: number;
  }>;
  /**
   * For each conductor, the square of its loading compared to a phase with the same current. The fourth is the neutral. The
   * rating of a transformer is for its windings, so its neutral does not count.
   */
  readonly conductors: readonly number[];
}

/** In the order of the lists: lines, transformers, and transformers with three windings. */
export function loadedItems(network: Network): LoadedItem[] {
  const pairs = network.lines.size + network.transformers.size;
  const phases = PHASES.map(() => 1);
  const ofLines = Array.from(network.lines, (line) => [...phases, neutralShare(line) ** -2]);
  return squaresPerPu(network).map((perPu, i) => {
    const first = i < pairs ? i : pairs + PAIRS.length * (i - pairs);
    const sides = PARTS_OF_SIDES[perPu.length as 2 | 3].map((parts, side) => {
      return { parts: parts.map(([branch, end]) => [first + branch, end] as const), perPu: perPu[side] };
    });
    return { sides, conductors: ofLines[i] ?? phases };
  });
}

/** For each side of each line and transformer, the square of its loading in percent with a current of 1 pu. */
function squaresPerPu({ baseMva, buses, lines, transformers, threeWindingTransformers }: Network): number[][] {
  const perPu = (bus: BusId, vnKv: number, snMva: number): number =>
    ((100 * baseMva * vnKv) / (buses.get(bus).vnKv * snMva)) ** 2;
  return [
    ...Array.from(lines, ({ fromBus, toBus, maxIKa = NaN, df, parallel }) => {
      // The voltage has no effect here, because the limit is a current.
      return [fromBus, toBus].map((bus) => perPu(bus, 1, Math.sqrt(3) * maxIKa * df * parallel));
    }),
    ...Array.from(transformers, ({ hvBus, lvBus, vnHvKv, vnLvKv, snMva, df, parallel }) => {
      return [perPu(hvBus, vnHvKv, snMva * df * parallel), perPu(lvBus, vnLvKv, snMva * df * parallel)];
    }),
    ...Array.from(threeWindingTransformers, ({ hvBus, mvBus, lvBus, vnHvKv, vnMvKv, vnLvKv, snHvMva, snMvMva, snLvMva }) => {
      return [perPu(hvBus, vnHvKv, snHvMva), perPu(mvBus, vnMvKv, snMvMva), perPu(lvBus, vnLvKv, snLvMva)];
    }),
  ];
}

/** The voltage of each bus, and the loading and the losses of lines and transformers. */
function watchBalanced({ baseMva, nodeOfBus, branches }: GridModel, { vm, re, im }: RepeatedSolver, network: Network): (into: MomentValues) => void {
  const { count, from, to, y } = branches;
  const pairs = network.lines.size + network.transformers.size;
  const perPu = squaresPerPu(network);
  const [perFrom, perTo] = [0, 1].map((end) => Float64Array.from(perPu.slice(0, pairs), (each) => each[end]));
  const windings = perPu.slice(pairs);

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
  const sides = new Float64Array(6);
  return ({ lowestPu: vmPu, loadingPercent, lossesMw }) => {
    for (let bus = 0; bus < vmPu.length; bus++) vmPu[bus] = nodeOfBus[bus] < 0 ? NaN : vm[nodeOfBus[bus]];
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

/** The same if each phase has voltages of its own, and how uneven they are. */
export function watchPhases(model: PhaseModel, { vm, re, im }: RepeatedSolver, network: Network): (into: MomentValues) => void {
  const { baseMva, nodeOfBus } = model;
  const flows = new PhaseFlows(model);
  const { voltages, currents } = flows;
  const items = loadedItems(network);
  /** The square of the loading of L1, L2, L3 and the neutral, at the side where it is higher. */
  const squares = new Float64Array(PHASES.length + 1);
  return (into) => {
    const { lowestPu, unbalancePercent, loadingPercent, busiestOn, lossesMw } = into;
    flows.setVoltages(re, im);
    for (let bus = 0; bus < lowestPu.length; bus++) {
      const node = nodeOfBus[bus];
      if (node < 0) {
        noteVoltages(into, bus, NaN, NaN, NaN);
        unbalancePercent[bus] = NaN;
        continue;
      }
      noteVoltages(into, bus, vm[node], vm[node + 1], vm[node + 2]);
      const at = 2 * node;
      const usual = voltages[at + 2] ** 2 + voltages[at + 3] ** 2;
      unbalancePercent[bus] = 100 * Math.sqrt((voltages[at + 4] ** 2 + voltages[at + 5] ** 2) / usual);
    }
    for (let i = 0; i < items.length; i++) {
      const { sides, conductors } = items[i];
      squares.fill(0);
      let losses = 0;
      for (const { parts, perPu } of sides) {
        flows.clear();
        for (const [branch, end] of parts) losses += flows.add(branch, end);
        flows.toPhases();
        for (let k = 0; k < conductors.length; k++) {
          squares[k] = Math.max(squares[k], conductors[k] * perPu * (currents[2 * k] ** 2 + currents[2 * k + 1] ** 2));
        }
      }
      let busiest = 0;
      let most = squares[0];
      for (let k = 1; k < conductors.length; k++) {
        if (squares[k] > squares[busiest] * (1 + SAME_SHARE)) busiest = k;
        if (squares[k] > most) most = squares[k];
      }
      lossesMw[i] = baseMva * losses;
      loadingPercent[i] = Math.sqrt(most);
      const isSame = busiest < PHASES.length
        && loadingPercent[i] - Math.sqrt(Math.min(squares[0], squares[1], squares[2])) < SAME_PERCENT;
      busiestOn[i] = isSame ? ALL_ALIKE : FIRST_PHASE + busiest;
    }
  };
}

/** The power of everything that has its own place in the energies, except for losses. */
function watchPowers(
  model: GridModel, { vm, re, im, p }: RepeatedSolver, network: Network, followers: readonly Follower[],
): (values: Float64Array, powerMw: Float64Array) => void {
  const { baseMva, nodeOfBus, pI, pZ } = model;
  const { staticGenerators, generators, shunts, externalGrids, buses } = network;
  const nodeOf = ({ bus }: { bus: BusId }): number => nodeOfBus[bus];
  const isActive = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOf(item) >= 0;
  const perPlace = isPhaseModel(model) ? PHASES.length : 1;
  const mwPerPu = baseMva / perPlace;

  // What there is always, and what each value adds. The part of a load that depends on the voltage comes later.
  const always = new Float64Array(ENERGIES.length);
  const shares: Array<{ energy: number; column: number; mw: number }> = [];
  const batteries: Array<{ column: number; mw: number }> = [];
  const loads = allLoads(network);
  for (const load of loads.filter(({ inService }) => inService)) {
    if (isActive(load)) always[LOADS] += drawnParts(load).p[0];
    else always[UNSUPPLIED] += load.pMw * load.scaling;
  }
  for (const item of [...staticGenerators].filter(isActive)) always[STATIC_GENERATORS] += item.pMw * item.scaling;
  for (const item of [...generators].filter(isActive)) if (!item.slack) always[GENERATORS] += item.pMw * item.scaling;
  for (const { list, item, column, mwPerValue } of followers) {
    const mw = mwPerValue * item.scaling;
    if (list === "batteries") {
      if (isActive(item)) batteries.push({ column, mw });
    } else if (!isActive(item)) {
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
  /** The square of the voltage that shunts get. They have no neutral, so what all three phases have in common does not count. */
  const squareAt = (node: number): number => {
    if (perPlace === 1) return vm[node] ** 2;
    const common = (re[node] + re[node + 1] + re[node + 2]) ** 2 + (im[node] + im[node + 1] + im[node + 2]) ** 2;
    return (vm[node] ** 2 + vm[node + 1] ** 2 + vm[node + 2] ** 2) / 3 - common / 9;
  };
  // External grids and slack generators at one node cover equal shares of what is missing there.
  const covering = new Map<number, { grids: number; all: number }>();
  for (const item of [...externalGrids, ...[...generators].filter(({ slack }) => slack)].filter(isActive)) {
    const { grids, all } = covering.get(nodeOf(item)) ?? { grids: 0, all: 0 };
    covering.set(nodeOf(item), { grids: grids + ("slack" in item ? 0 : 1), all: all + 1 });
  }

  return (values, powerMw) => {
    powerMw.set(always);
    for (const { energy, column, mw } of shares) powerMw[energy] += values[column] * mw;
    for (const { column, mw } of batteries) {
      const drawn = values[column] * mw;
      powerMw[drawn > 0 ? TO_BATTERIES : FROM_BATTERIES] += Math.abs(drawn);
    }
    // The model counts loads as negative.
    if (dependsOnVoltage) for (let i = 0; i < vm.length; i++) powerMw[LOADS] -= vm[i] * (pI[i] + vm[i] * pZ[i]) * mwPerPu;
    for (const { node, mw } of shuntsAt) powerMw[SHUNTS] += mw * squareAt(node);
    for (const [first, { grids, all }] of covering) {
      let missing = 0;
      for (let node = first; node < first + perPlace; node++) missing += (p[node] - knownP(model, node, vm[node])) * mwPerPu;
      powerMw[missing > 0 ? FROM_GRID : TO_GRID] += Math.abs(missing) * (grids / all);
      powerMw[GENERATORS] += missing * (1 - grids / all);
    }
  };
}
