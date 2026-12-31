import {
  explainFailure, type FailedGrid, modelOf, type PowerFlowEngine, type PowerFlowOptions, settingsFor,
} from "./engine.ts";
import { changeBranch } from "./model/admittance.ts";
import { buildBranches, type GridModel } from "./model/grid-model.ts";
import { drawnParts } from "./model/loads.ts";
import { activeMva, type Inverter, mvarByPower } from "./model/q-curve.ts";
import { ratedMvaOf } from "./model/rated-power.ts";
import { findSupply } from "./model/supply.ts";
import { firstPairOf, PAIRS } from "./model/three-windings.ts";
import type { Load, StaticGenerator, ThreeWindingTransformer } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import type { Follower } from "./profiles/followers.ts";
import type { Timetable } from "./profiles/timetable.ts";
import { buildResult } from "./results/build-result.ts";
import type { MomentValues } from "./results/collect-over-time.ts";
import { readMoment, watchSolver } from "./results/measure-moment.ts";
import type { EngineResult } from "./results/result-types.ts";
import { findSolution, type NoSolution } from "./solver/find-solution.ts";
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
  const model = modelOf(rest, options);
  const { tolerance, maxIterations } = settingsFor(rest, options);
  const solver = new RepeatedSolver(model, tolerance);
  const tapChangers = options.moveTaps === false ? [] : movableTaps(rest);
  const setPowers = powersIn(model, rest, followers);
  const setTaps = tapsIn(model, rest, tapChangers, options);
  const measure = watchSolver(model, solver, rest, followers);

  let positions: readonly number[] = tapChangers.map(({ item }) => item.tapPos);
  let step = NaN;
  let failure: NoSolution | undefined;
  const solve = (): boolean => {
    // The first moment has none before it to start from.
    if (solver.hasSolution && solver.solve()) return true;
    const found = findSolution(model, tolerance, maxIterations);
    if ("solution" in found) solver.startFrom(found.solution);
    else failure = found;
    return failure === undefined;
  };
  return {
    tapChangers,
    get positions() {
      return positions;
    },
    solve(next) {
      step = next;
      failure = undefined;
      setPowers(timetable.valuesAt(step));
      const settled = moveTaps(tapChangers, positions, (tried) => {
        setTaps(tried);
        return solve() ? (bus) => solver.vm[model.nodeOfBus[bus]] : undefined;
      });
      if (failure === undefined) positions = settled;
      else setTaps(positions);
      return failure === undefined;
    },
    measure: (into) => measure(timetable.valuesAt(step), into),
    result(): FailedGrid | EngineResult {
      const network = withPositions(timetable.networkAt(step), tapChangers, positions);
      return failure ? explainFailure(network, model, failure) : buildResult(network, model, solver.solution);
    },
  };
}

/** Returns a function that sets the powers in a model to those of one moment, in place. */
function powersIn(model: GridModel, network: Network, followers: readonly Follower[]): (values: Float64Array) => void {
  const { p, pI, pZ, q, qI, qZ, inverters, nodeOfBus, baseMva } = model;
  const [active, reactive] = [[p, pI, pZ], [q, qI, qZ]].map((sums) => {
    return sums.map((sum) => ({ sum, always: sum.slice(), nodes: [] as number[], columns: [] as number[], factors: [] as number[] }));
  });
  /** Static generators that set their reactive power by themselves. It only follows the voltage at those with an inverter here. */
  const curves: Array<{ node: number; column: number; mwPerValue: number; ratedMva: number; inverter: Inverter | undefined }> = [];
  for (const { list, item, column, mwPerValue, reactiveColumn, mvarPerValue } of followers) {
    const node = nodeOfBus[item.bus];
    if (node < 0) continue;
    const hasCurve = list === "staticGenerators" && (item as StaticGenerator).qCurve !== undefined;
    if (hasCurve) {
      const ratedMva = ratedMvaOf(network.staticGenerators.get(item.id as StaticGenerator["id"]));
      const inverter = inverters[node]?.find(({ id }) => id === item.id);
      curves.push({ node, column, mwPerValue: mwPerValue * item.scaling, ratedMva, inverter });
    }
    // What feeds in is a load below 0 that does not depend on the voltage.
    const direction = list === "loads" ? -1 : 1;
    const shares = list === "loads" ? (item as Load) : { ...NO_SHARES, scaling: item.scaling };
    const parts = drawnParts({ ...shares, pMw: mwPerValue, qMvar: hasCurve ? 0 : mvarPerValue });
    for (const [sums, amounts, from] of [[active, parts.p, column], [reactive, parts.q, reactiveColumn]] as const) {
      sums.forEach(({ nodes, columns, factors }, i) => {
        if (amounts[i] === 0) return;
        nodes.push(node);
        columns.push(from);
        factors.push((direction * amounts[i]) / baseMva);
      });
    }
  }
  const moving = [...active, ...reactive].filter(({ sum, nodes }) => nodes.length > 0 || (sum === q && curves.length > 0));
  return (values) => {
    for (const { sum, always, nodes, columns, factors } of moving) {
      sum.set(always);
      for (let i = 0; i < nodes.length; i++) sum[nodes[i]] += values[columns[i]] * factors[i];
    }
    for (const { node, column, mwPerValue, ratedMva, inverter } of curves) {
      const pMw = values[column] * mwPerValue;
      if (inverter) inverter.size = activeMva(ratedMva, pMw) / baseMva;
      else q[node] += mvarByPower(ratedMva, pMw) / baseMva;
    }
  };
}

const NO_SHARES = { constZPPercent: 0, constIPPercent: 0, constZQPercent: 0, constIQPercent: 0 };

/** Returns a function that moves the taps in a model, in place. */
function tapsIn(
  { admittance, branches }: GridModel, network: Network, tapChangers: readonly AutomaticTaps[], options: PowerFlowOptions,
): (positions: readonly number[]) => void {
  const supply = findSupply(network);
  const places = tapChangers.map(({ list, item }) => {
    return list === "transformers"
      ? { first: network.lines.size + item.id, count: 1 }
      : { first: firstPairOf(network, item as ThreeWindingTransformer), count: PAIRS.length };
  });
  /** The branches of a transformer at one of its tap positions. */
  const branchesAt = (i: number, tapPos: number): Float64Array => {
    const { list, item } = tapChangers[i];
    const only = { lines: [], transformers: [], threeWindingTransformers: [], [list]: [{ ...item, tapPos }] };
    const { y } = buildBranches(network, supply, options.transformerModel ?? network.transformerModel, only);
    return y.slice(8 * places[i].first, 8 * (places[i].first + places[i].count));
  };
  const known = tapChangers.map(() => new Map<number, Float64Array>());
  const current = tapChangers.map(({ item }) => item.tapPos);
  return (positions) => {
    positions.forEach((tapPos, i) => {
      if (tapPos === current[i]) return;
      if (!known[i].has(tapPos)) known[i].set(tapPos, branchesAt(i, tapPos));
      const values = known[i].get(tapPos)!;
      for (let k = 0; k < places[i].count; k++) {
        changeBranch(admittance, branches, places[i].first + k, values.subarray(8 * k, 8 * k + 8));
      }
      current[i] = tapPos;
    });
  };
}
