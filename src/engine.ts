import { biggestStep } from "./checks/biggest-step.ts";
import { checkGrid } from "./checks/check-grid.ts";
import { checkResult } from "./checks/check-result.ts";
import { checkTapChangers } from "./checks/check-tap-changers.ts";
import { short, shortList } from "./checks/findings.ts";
import { buildGridModel, type GridModel, PV } from "./model/grid-model.ts";
import { allLoads } from "./model/loads.ts";
import { findSupply } from "./model/supply.ts";
import type { TransformerModel } from "./model/transformer.ts";
import { describe } from "./network/describe.ts";
import type { BusId } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import { buildResult } from "./results/build-result.ts";
import type { EngineResult, PowerFlowResult } from "./results/result-types.ts";
import { isDoubtful, isNoWorse } from "./solver/is-doubtful.ts";
import { type Solution, solveNewtonRaphson } from "./solver/newton-raphson.ts";
import { type OperatingPoint, raiseLoad, weakestNode } from "./solver/raise-load.ts";
import {
  applyLimits, hasLimits, highestWithLimits, type LimitedSolution, settle, withoutLimited,
} from "./solver/reactive-limits.ts";
import { solveCarefully } from "./solver/solve-carefully.ts";
import { automaticTaps, movedTaps, settleTaps } from "./tap-changers.ts";

export interface PowerFlowOptions {
  /** Largest power error accepted at any bus. Default 1e-8. */
  toleranceMva?: number | undefined;
  /** Default 30. */
  maxIterations?: number | undefined;
  /** Circuit used for transformers. Default "t", unless the network has its own choice. */
  transformerModel?: TransformerModel | undefined;
  /**
   * Stop generators at minQMvar and maxQMvar. They cannot hold their voltage then. Default false, which only warns about
   * generators beyond their limits.
   */
  enforceReactiveLimits?: boolean | undefined;
  /**
   * Let the taps of transformers with a controlSide move until the voltage there is in its band. The results say where
   * they end, and the network keeps its positions. Default true.
   */
  moveTaps?: boolean | undefined;
  /** Refuse impossible values such as a line from 20 kV to 0.4 kV, and warn about unlikely ones. Default true. */
  checks?: boolean | undefined;
  /** What does the calculation. Default: powerlib's own engine. */
  engine?: PowerFlowEngine | undefined;
}

/** Anything that can solve a whole network. Implement this to plug in another solver. */
export interface PowerFlowEngine {
  solve(network: Network, options: PowerFlowOptions): EngineResult;
}

/** A grid with its voltages, in per unit. */
interface SolvedGrid {
  readonly model: GridModel;
  readonly solution: LimitedSolution;
}

type FailedGrid = Extract<EngineResult, { converged: false }>;

export const builtInEngine: PowerFlowEngine = {
  solve(network, options) {
    const found = solveGrid(network, options);
    return "converged" in found ? found : buildResult(network, found.model, found.solution);
  },
};

const settingsFor = ({ baseMva }: Network, { toleranceMva = 1e-8, maxIterations = 30 }: PowerFlowOptions) =>
  ({ tolerance: toleranceMva / baseMva, maxIterations });

const modelOf = (network: Network, { transformerModel, enforceReactiveLimits }: PowerFlowOptions): GridModel =>
  buildGridModel(network, transformerModel ?? network.transformerModel, enforceReactiveLimits);

function solveGrid(network: Network, options: PowerFlowOptions): SolvedGrid | FailedGrid {
  const model = modelOf(network, options);
  const { tolerance, maxIterations } = settingsFor(network, options);
  const limited = (free: Solution): LimitedSolution => applyLimits(model, free, tolerance, maxIterations);
  /** Whether a real grid could run like that. */
  const isUsable = (solution: LimitedSolution): boolean => solution.status === "converged" && !isDoubtful(model, solution);
  const free = solveNewtonRaphson(model, tolerance, maxIterations);
  const direct = limited(free);
  if (isUsable(direct)) return { model, solution: direct };
  if (hasLimits(model)) {
    // Generators that stop at their limits from the first step on can lead to a solution that is hard to reach otherwise.
    const { vmStart: vm, vaStart: va, nodeCount } = model;
    const solution = settle(model, { vm, va, limit: new Int8Array(nodeCount), iterations: 0 }, tolerance, maxIterations, 20);
    if (isUsable(solution) && highest(solution) < HIGH_PU) return { model, solution };
  }

  const mostIterations = Math.min(maxIterations, 10);
  const path = raiseLoad(model, tolerance, mostIterations);
  if (path.at(-1)!.share < 1) {
    const careful = limited(solveCarefully(model, tolerance, maxIterations));
    if (isUsable(careful)) return { model, solution: careful };
  }
  const { share, solution } = path.at(-1)!;
  const isSame = share === 1 && free.status === "converged" && isClose(free.vm, solution.vm) && isClose(free.va, solution.va);
  const top = highestWithLimits(model, path, tolerance, mostIterations, isSame ? direct : undefined);
  if (top.share === 1 && top.solution.status === "converged") return { model, solution: top.solution };
  return explainFailure(network, model, top, share);
}

const isClose = (a: Float64Array, b: Float64Array): boolean => a.every((value, i) => Math.abs(value - b[i]) < 1e-6);

/**
 * No real grid runs above this voltage, in per unit. With all generators at their lower limits, the equations can still
 * have a solution up there, next to a normal one.
 */
const HIGH_PU = 1.2;
const highest = ({ vm }: Solution): number => vm.reduce((most, value) => Math.max(most, value), 0);

/** An engine for many grids that differ only a little, such as by a line that fails or by one tap. */
export interface EngineWithMemory extends PowerFlowEngine {
  /** Starts from the last grid that solve has solved. Undefined if that leads nowhere, or if there is none yet. */
  solveQuickly(network: Network, options: PowerFlowOptions): EngineResult | undefined;
}

/** Tries the quick way first, which is several times faster, and then searches like the built-in engine. */
export function engineWithMemory(): EngineWithMemory {
  let last: SolvedGrid | undefined;
  return {
    solveQuickly(network, options) {
      const near = last && solveNear(last, network, options);
      return near && buildResult(network, near.model, near.solution);
    },
    solve(network, options) {
      const found = (last && solveNear(last, network, options)) ?? solveGrid(network, options);
      if ("converged" in found) return found;
      last = found;
      return buildResult(network, found.model, found.solution);
    },
  };
}

function solveNear(known: SolvedGrid, network: Network, options: PowerFlowOptions): SolvedGrid | undefined {
  const model = modelOf(network, options);
  const [vm, va] = [model.vmStart.slice(), model.vaStart.slice()];
  const limit = new Int8Array(model.nodeCount);
  // The nodes can have other numbers here, because a part of the grid may be cut off.
  model.nodeOfBus.forEach((node, bus) => {
    const before = known.model.nodeOfBus[bus];
    if (node < 0 || before < 0) return;
    [vm[node], va[node]] = [known.solution.vm[before], known.solution.va[before]];
    if (model.type[node] === PV) limit[node] = known.solution.limit[before];
  });
  const { tolerance } = settingsFor(network, options);
  const solution = settle(model, { vm, va, limit, iterations: 0 }, tolerance, 10, 6);
  if (solution.status !== "converged") return undefined;
  if (isDoubtful(model, solution) && !isNoWorse(model, solution, { vm, va })) return undefined;
  const soars = highest(solution) > Math.max(HIGH_PU, highest(known.solution) + 0.05);
  return soars ? undefined : { model, solution };
}

/**
 * Calculates the voltages and power flows of a balanced three-phase network.
 *
 * Throws a NetworkError if the network cannot be right. Look at the warnings before trusting the numbers.
 */
export function runPowerFlow(network: Network, options: PowerFlowOptions = {}): PowerFlowResult {
  const { checks = true, moveTaps = true } = options;
  const { causes, others, isConverted } = checks ? checkGrid(network) : { causes: [], others: [], isConverted: false };
  const canMove = moveTaps && automaticTaps(network).length > 0;
  const engine = options.engine ?? (canMove ? engineWithMemory() : builtInEngine);
  const solve = (grid: Network): EngineResult => engine.solve(grid, options);
  const { network: settled, result } = canMove ? settleTaps(network, solve) : { network, result: solve(network) };
  if (result.converged) {
    const unlikely = isConverted ? [] : causes;
    const outcome = checks ? [...checkResult(settled, result), ...(canMove ? checkTapChangers(settled, result) : [])] : [];
    return { ...result, warnings: [...unlikely, ...others, ...outcome] };
  }
  const isTiny = result.carriesPercent > 0 && result.carriesPercent < 2;
  const cause = causes[0] ?? (isTiny ? "pMw and qMvar are in kW and kvar instead of MW and Mvar." : undefined);
  const moved = movedTaps(network, settled);
  const reason = [
    result.reason,
    ...(moved.length === 0 ? [] : [`Before that, taps had moved: ${shortList(moved)}.`]),
    ...(cause === undefined ? [] : [`Probable cause: ${cause}`]),
  ].join(" ");
  return { ...result, reason, warnings: [...causes, ...others] };
}

/** Says how much of the load the grid can carry and where it gives out. */
function explainFailure(
  network: Network, model: GridModel, { share, solution }: OperatingPoint<LimitedSolution>, shareWithoutLimits: number,
): FailedGrid {
  const busAt = (node: number): string =>
    describe(network, "bus", network.buses.get(model.nodeOfBus.indexOf(node) as BusId));
  // The search stops within 1 percent of the limit, so more digits would mean nothing.
  const percent = (part: number): number => Number((part * 100).toPrecision(2));
  const carriesPercent = percent(share);
  const failure = {
    converged: false,
    carriesPercent,
    iterations: solution.iterations,
    maxMismatchMva: solution.mismatch * network.baseMva,
  } as const;
  const generatorsAtLimit = [...network.generators]
    .filter(({ inService, bus }) => inService && solution.limit[model.nodeOfBus[bus]])
    .map((generator) => describe(network, "Generator", generator));
  if (solution.status !== "converged") {
    // Only generators can make an unloaded grid impossible. The rest is linear and always has a solution.
    let cause = model.type.includes(PV) ? "Check vmPu, the voltage that each generator holds" : "Check the equipment";
    if (generatorsAtLimit.length > 0) cause = `Check minQMvar and maxQMvar of ${shortList(generatorsAtLimit)}`;
    const where = busAt(solution.worstNode);
    return { ...failure, reason: `There is no solution even without load. ${cause}, first at ${where}.` };
  }

  const weakest = weakestNode(withoutLimited(model, solution.limit), { share, solution });
  const step = biggestStep(network, findSupply(network), (bus) => solution.vm[model.nodeOfBus[bus]]);
  const across = step ? ` The largest voltage difference is across ${step.label}.` : "";
  const voltage = short(solution.vm[weakest]);
  let limits = "";
  if (share < 1 && (shareWithoutLimits === 1 || shareWithoutLimits > 1.5 * share)) {
    const names = shortList(generatorsAtLimit);
    const reached = names && ` ${names} ${generatorsAtLimit.length === 1 ? "is" : "are"} at a reactive limit by then.`;
    const more = shareWithoutLimits === 1 ? "all of it" : `about ${percent(shareWithoutLimits)}%`;
    limits = `${reached} Without minQMvar and maxQMvar it could carry ${more}.`;
  }
  const reason =
    `The grid can carry only about ${carriesPercent}% of ${loadInWords(network)}. ` +
    `Above that the voltage collapses, first at ${busAt(weakest)}, where it is ${voltage} pu by then.${across}${limits}`;
  return { ...failure, reason };
}

/** 'this load (12 MW, 9 MW of it from external grids)', or the generation if that is larger. */
function loadInWords(network: Network): string {
  const generators = [...network.generators].filter(({ slack }) => !slack);
  type Power = { inService: boolean; pMw: number; scaling: number };
  const sum = (items: Iterable<Power>): number =>
    [...items].reduce((total, { inService, pMw, scaling }) => total + (inService ? pMw * scaling : 0), 0);
  const [load, generation] = [sum(allLoads(network)), sum(network.staticGenerators) + sum(generators)];
  const [name, larger, smaller, direction] =
    load >= generation ? ["load", load, generation, "from"] as const : ["generation", generation, load, "to"] as const;
  if (larger <= 0) return "this load";
  const rest = larger - smaller;
  const others = generators.length < network.generators.size ? "external grids and slack generators" : "external grids";
  const exchange = smaller > 0 && rest > 0 ? `, ${short(rest)} MW of it ${direction} ${others}` : "";
  return `this ${name} (${short(larger)} MW${exchange})`;
}
