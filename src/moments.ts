import {
  explainFailure, type FailedGrid, modelOf, type PowerFlowEngine, type PowerFlowOptions, settingsFor,
} from "./engine.ts";
import { type AdmittanceMatrix, type Branches, changeBranch } from "./model/admittance.ts";
import { buildBranches, type GridModel, nodesOf } from "./model/grid-model.ts";
import { ALWAYS_THE_SAME, drawnParts } from "./model/loads.ts";
import { PHASES, usualPart, writePhases } from "./model/phases.ts";
import { activeMva, type Inverter, mvarByPower } from "./model/q-curve.ts";
import { ratedMvaOf } from "./model/rated-power.ts";
import { findSupply } from "./model/supply.ts";
import { firstPairOf, PAIRS } from "./model/three-windings.ts";
import { buildZeroSequence } from "./model/zero-sequence.ts";
import type { BusId, Load, StaticGenerator, ThreeWindingTransformer } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import { type Follower, isDrawn } from "./profiles/followers.ts";
import type { Timetable } from "./profiles/timetable.ts";
import { buildResult } from "./results/build-result.ts";
import type { MomentValues } from "./results/collect-over-time.ts";
import { readMoment, watchSolver } from "./results/measure-moment.ts";
import type { EngineResult } from "./results/result-types.ts";
import { findSolution, type NoSolution } from "./solver/find-solution.ts";
import type { LimitedSolution } from "./solver/reactive-limits.ts";
import { RepeatedSolver } from "./solver/repeated-solver.ts";
import { type AutomaticTaps, movableTaps, moveTaps, voltagesIn, withPositions } from "./tap-changers.ts";

/** Calculates one moment after the other. Taps start where the moment before has left them. */
export interface MomentCalculator {
  /** Returns false if there is no solution. */
  solve(step: number): boolean;
  /** Writes down what the collector needs from the last solution. */
  measure(into: MomentValues): void;
  /** Everything about the last moment, even if it has no solution. */
  result(): EngineResult;
  readonly tapChangers: readonly AutomaticTaps[];
  /** Where their taps are now. */
  readonly positions: readonly number[];
}

/** Calls an engine for every moment. */
export function withEngine(engine: PowerFlowEngine, timetable: Timetable, options: PowerFlowOptions): MomentCalculator {
  const tapChangers = options.moveTaps === false ? [] : movableTaps(timetable.rest);
  let positions: readonly number[] = tapChangers.map(({ item }) => item.tapPos);
  let result: EngineResult;
  return {
    tapChangers,
    get positions() {
      return positions;
    },
    solve(step) {
      const network = timetable.networkAt(step);
      const settled = moveTaps(tapChangers, positions, (next) => {
        result = engine.solve(withPositions(network, tapChangers, next), options);
        return result.converged ? voltagesIn(result) : undefined;
      });
      if (result.converged) positions = settled;
      return result.converged;
    },
    measure(into) {
      if (result.converged) readMoment(result, into);
    },
    result: () => result,
  };
}

/** Goes through all moments with powerlib's own solver. That is many times faster than calling an engine for each. */
export function quickly(timetable: Timetable, options: PowerFlowOptions): MomentCalculator {
  const { rest, followers } = timetable;
  const grid = repeatedGrid(rest, options);
  const { model, solver, tapChangers } = grid;
  grid.follow(followers);
  const measure = watchSolver(model, solver, rest, followers);
  let positions: readonly number[] = tapChangers.map(({ item }) => item.tapPos);
  let step = NaN;
  let failure: NoSolution | undefined;
  return {
    tapChangers,
    get positions() {
      return positions;
    },
    solve(next) {
      step = next;
      const found = grid.solve(timetable.valuesAt(step), positions);
      failure = "positions" in found ? undefined : found;
      if ("positions" in found) positions = found.positions;
      return failure === undefined;
    },
    measure: (into) => measure(timetable.valuesAt(step), into),
    result(): FailedGrid | EngineResult {
      const network = withPositions(timetable.networkAt(step), tapChangers, positions);
      return failure ? explainFailure(network, model, failure) : buildResult(network, model, solver.solution);
    },
  };
}

/** One grid that gets solved again and again with other powers. */
export interface RepeatedGrid {
  readonly model: GridModel;
  /** Has the last solution. */
  readonly solver: RepeatedSolver;
  readonly tapChangers: readonly AutomaticTaps[];
  /** Says where the powers of the followers go. They have to be the same ones each time, but can be on other phases. */
  follow(followers: readonly Follower[]): void;
  /**
   * Solves it with these values in the columns of the followers. Taps start at these positions, and it returns where they end. It
   * begins with the last solution. If that leads nowhere, it tries these others, and only then the careful way, which is slow.
   */
  solve(
    values: ArrayLike<number>, positions: readonly number[], others?: readonly LimitedSolution[],
  ): { readonly positions: readonly number[] } | NoSolution;
  /** The same with taps that stay where they are. Returns undefined if it has a solution. */
  solveAt(values: ArrayLike<number>, positions: readonly number[], others?: readonly LimitedSolution[]): NoSolution | undefined;
}

/** The network has everything except for the powers of the followers. */
export function repeatedGrid(network: Network, options: PowerFlowOptions): RepeatedGrid {
  const model = modelOf(network, options);
  const { tolerance, maxIterations } = settingsFor(network, options);
  const solver = new RepeatedSolver(model, tolerance);
  const tapChangers = options.moveTaps === false ? [] : movableTaps(network);
  const powersOf = powersIn(model, network);
  const setTaps = tapsIn(model, network, tapChangers, options);
  const voltageAt = (bus: BusId): number => {
    const node = model.nodeOfBus[bus];
    return model.sequences === undefined ? solver.vm[node] : usualPart(solver.re, solver.im, node);
  };
  let setPowers = powersOf([]);
  const solveAt: RepeatedGrid["solveAt"] = (values, positions, others = []) => {
    setPowers(values);
    setTaps(positions);
    // The first time, there is no solution to start from.
    if (solver.hasSolution && solver.solve()) return undefined;
    for (const other of others) {
      if (solver.isLow) break;
      solver.startFrom(other);
      if (solver.solve()) return undefined;
    }
    const found = findSolution(model, tolerance, maxIterations);
    if (!("solution" in found)) return found;
    solver.startFrom(found.solution);
    return undefined;
  };
  return {
    model, solver, tapChangers, solveAt,
    follow: (followers) => void (setPowers = powersOf(followers)),
    solve(values, start, others) {
      let failure: NoSolution | undefined;
      const positions = moveTaps(tapChangers, start, (tried) => {
        failure = solveAt(values, tried, others);
        return failure === undefined ? voltageAt : undefined;
      });
      if (failure === undefined) return { positions };
      setTaps(start);
      return failure;
    },
  };
}

/** Takes the followers, and returns a function that sets the powers in a model to those of one moment, in place. */
type PowersOf = (followers: readonly Follower[]) => (values: ArrayLike<number>) => void;

function powersIn(model: GridModel, network: Network): PowersOf {
  const { p, pI, pZ, q, qI, qZ } = model;
  const always = [p, pI, pZ, q, qI, qZ].map((sum) => ({ sum, always: sum.slice() }));
  return (followers) => {
    // Nothing may stay where a follower was before.
    for (const { sum, always: values } of always) sum.set(values);
    return powersFor(model, network, followers, always);
  };
}

function powersFor(
  model: GridModel, network: Network, followers: readonly Follower[],
  sums: ReadonlyArray<{ readonly sum: Float64Array; readonly always: Float64Array }>,
): (values: ArrayLike<number>) => void {
  const { q, inverters, baseMva, sequences, nodeOfBus } = model;
  const perPlace = sequences === undefined ? 1 : PHASES.length;
  const all = sums.map((each) => ({ ...each, nodes: [] as number[], columns: [] as number[], factors: [] as number[] }));
  const [active, reactive] = [all.slice(0, 3), all.slice(3)];
  /** Static generators that set their reactive power by themselves. It only follows the voltage at those with an inverter here. */
  const curves: Array<{
    node: number; column: number; mwPerValue: number; ratedMva: number; baseMva: number; inverter: Inverter | undefined;
  }> = [];
  for (const { list, item, column, mwPerValue, reactiveColumn, mvarPerValue } of followers) {
    if (nodeOfBus[item.bus] < 0) continue;
    const nodesOfItem = nodesOf(model, item);
    /** What 1 pu at one of its nodes stands for, as in buildGridModel. */
    const mvaPerPu = (baseMva * nodesOfItem.length) / perPlace;
    const hasCurve = list === "staticGenerators" && (item as StaticGenerator).qCurve !== undefined;
    if (hasCurve) {
      const ratedMva = ratedMvaOf(network.staticGenerators.get(item.id as StaticGenerator["id"]));
      for (const node of nodesOf(model, { bus: item.bus })) {
        const inverter = inverters[node]?.find(({ id }) => id === item.id);
        if (nodesOfItem.includes(node)) curves.push({ node, column, mwPerValue: mwPerValue * item.scaling, ratedMva, baseMva: mvaPerPu, inverter });
        // If its phase was unknown, it has an inverter on each of them.
        else if (inverter) inverter.size = 0;
      }
    }
    // What feeds in is a load below 0 that does not depend on the voltage.
    const direction = isDrawn(list) ? -1 : 1;
    const shares = list === "loads" ? (item as Load) : { ...ALWAYS_THE_SAME, scaling: item.scaling };
    const parts = drawnParts({ ...shares, pMw: mwPerValue, qMvar: hasCurve ? 0 : mvarPerValue });
    for (const [sums, amounts, from] of [[active, parts.p, column], [reactive, parts.q, reactiveColumn]] as const) {
      sums.forEach(({ nodes, columns, factors }, i) => {
        if (amounts[i] === 0) return;
        for (const node of nodesOfItem) {
          nodes.push(node);
          columns.push(from);
          factors.push((direction * amounts[i]) / mvaPerPu);
        }
      });
    }
  }
  const moving = all.filter(({ sum, nodes }) => nodes.length > 0 || (sum === q && curves.length > 0));
  return (values) => {
    for (const { sum, always, nodes, columns, factors } of moving) {
      sum.set(always);
      for (let i = 0; i < nodes.length; i++) sum[nodes[i]] += values[columns[i]] * factors[i];
    }
    for (const { node, column, mwPerValue, ratedMva, baseMva: mvaPerPu, inverter } of curves) {
      const pMw = values[column] * mwPerValue;
      if (inverter) inverter.size = activeMva(ratedMva, pMw) / mvaPerPu;
      else q[node] += mvarByPower(ratedMva, pMw) / mvaPerPu;
    }
  };
}

/** Returns a function that moves the taps in a model, in place. */
function tapsIn(
  { admittance, branches, sequences }: GridModel, network: Network, tapChangers: readonly AutomaticTaps[], options: PowerFlowOptions,
): (positions: readonly number[]) => void {
  const supply = findSupply(network);
  /** All matrices that depend on the taps, with the branches that they are made of. */
  const parts: ReadonlyArray<readonly [AdmittanceMatrix, Branches]> = sequences === undefined
    ? [[admittance, branches]]
    : [[sequences.usual, branches], [sequences.zero.admittance, sequences.zero.branches]];
  const places = tapChangers.map(({ list, item }) => {
    return list === "transformers"
      ? { first: network.lines.size + item.id, count: 1 }
      : { first: firstPairOf(network, item as ThreeWindingTransformer), count: PAIRS.length };
  });
  /** The branches of a transformer at one of its tap positions, for each of these matrices. */
  const branchesAt = (i: number, tapPos: number): Float64Array[] => {
    const { list, item } = tapChangers[i];
    const only = { lines: [], transformers: [], threeWindingTransformers: [], [list]: [{ ...item, tapPos }] };
    const all = [buildBranches(network, supply, options.transformerModel ?? network.transformerModel, only)];
    if (sequences !== undefined) {
      const positions = tapChangers.map((other, k) => (k === i ? tapPos : other.item.tapPos));
      all.push(buildZeroSequence(withPositions(network, tapChangers, positions), supply).branches);
    }
    return all.map(({ y }) => y.slice(8 * places[i].first, 8 * (places[i].first + places[i].count)));
  };
  const known = tapChangers.map(() => new Map<number, Float64Array[]>());
  const current = tapChangers.map(({ item }) => item.tapPos);
  return (positions) => {
    let hasMoved = false;
    positions.forEach((tapPos, i) => {
      if (tapPos === current[i]) return;
      if (!known[i].has(tapPos)) known[i].set(tapPos, branchesAt(i, tapPos));
      known[i].get(tapPos)!.forEach((values, part) => {
        for (let k = 0; k < places[i].count; k++) {
          changeBranch(...parts[part], places[i].first + k, values.subarray(8 * k, 8 * k + 8));
        }
      });
      current[i] = tapPos;
      hasMoved = true;
    });
    if (hasMoved && sequences !== undefined) writePhases(admittance, sequences);
  };
}
