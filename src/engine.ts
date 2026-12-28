import { biggestStep } from "./checks/biggest-step.ts";
import { checkGrid } from "./checks/check-grid.ts";
import { checkResult } from "./checks/check-result.ts";
import { short, shortList } from "./checks/findings.ts";
import { buildGridModel, type GridModel, PV } from "./model/grid-model.ts";
import { findSupply } from "./model/supply.ts";
import type { TransformerModel } from "./model/transformer.ts";
import { describe } from "./network/describe.ts";
import type { BusId } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import { buildResult } from "./results/build-result.ts";
import type { EngineResult, PowerFlowResult } from "./results/result-types.ts";
import { isDoubtful } from "./solver/is-doubtful.ts";
import { type Solution, solveNewtonRaphson } from "./solver/newton-raphson.ts";
import { type OperatingPoint, raiseLoad, weakestNode } from "./solver/raise-load.ts";
import { applyLimits, highestWithLimits, type LimitedSolution, withoutLimited } from "./solver/reactive-limits.ts";
import { solveCarefully } from "./solver/solve-carefully.ts";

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
  /** Refuse impossible values such as a line from 20 kV to 0.4 kV, and warn about unlikely ones. Default true. */
  checks?: boolean | undefined;
  /** What does the calculation. Default: powerlib's own engine. */
  engine?: PowerFlowEngine | undefined;
}

/** Anything that can solve a whole network. Implement this to plug in another solver. */
export interface PowerFlowEngine {
  solve(network: Network, options: PowerFlowOptions): EngineResult;
}

export const builtInEngine: PowerFlowEngine = {
  solve(network, options) {
    const model = buildGridModel(network, options.transformerModel ?? network.transformerModel, options.enforceReactiveLimits);
    const tolerance = (options.toleranceMva ?? 1e-8) / network.baseMva;
    const maxIterations = options.maxIterations ?? 30;
    /** The solution with limits that follows from this one, if a real grid could run like that. */
    const usable = (free: Solution): LimitedSolution | undefined => {
      const solution = applyLimits(model, free, tolerance, maxIterations);
      return solution.status === "converged" && !isDoubtful(model, solution) ? solution : undefined;
    };
    const direct = usable(solveNewtonRaphson(model, tolerance, maxIterations));
    if (direct) return buildResult(network, model, direct);

    const mostIterations = Math.min(maxIterations, 10);
    const path = raiseLoad(model, tolerance, mostIterations);
    const careful = path.at(-1)!.share < 1 ? usable(solveCarefully(model, tolerance, maxIterations)) : undefined;
    if (careful) return buildResult(network, model, careful);
    const highest = highestWithLimits(model, path, tolerance, mostIterations);
    if (highest.share === 1 && highest.solution.status === "converged") return buildResult(network, model, highest.solution);
    return explainFailure(network, model, highest, path.at(-1)!.share);
  },
};

/**
 * Calculates the voltages and power flows of a balanced three-phase network.
 *
 * Throws a NetworkError if the network cannot be right. Look at the warnings before trusting the numbers.
 */
export function runPowerFlow(network: Network, options: PowerFlowOptions = {}): PowerFlowResult {
  const { engine = builtInEngine, checks = true } = options;
  const { causes, others, isConverted } = checks ? checkGrid(network) : { causes: [], others: [], isConverted: false };
  const result = engine.solve(network, options);
  if (result.converged) {
    const unlikely = isConverted ? [] : causes;
    return { ...result, warnings: [...unlikely, ...others, ...(checks ? checkResult(network, result) : [])] };
  }
  const isTiny = result.carriesPercent > 0 && result.carriesPercent < 2;
  const cause = causes[0] ?? (isTiny ? "pMw and qMvar are in kW and kvar instead of MW and Mvar." : undefined);
  const reason = cause === undefined ? result.reason : `${result.reason} Probable cause: ${cause}`;
  return { ...result, reason, warnings: [...causes, ...others] };
}

/** Says how much of the load the grid can carry and where it gives out. */
function explainFailure(
  network: Network, model: GridModel, { share, solution }: OperatingPoint<LimitedSolution>, shareWithoutLimits: number,
): EngineResult {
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

  const weakest = weakestNode(withoutLimited(model, solution.limit), solution);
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
function loadInWords({ loads, staticGenerators, generators }: Network): string {
  type Power = { inService: boolean; pMw: number; scaling: number };
  const sum = (items: Iterable<Power>): number =>
    [...items].reduce((total, { inService, pMw, scaling }) => total + (inService ? pMw * scaling : 0), 0);
  const [load, generation] = [sum(loads), sum(staticGenerators) + sum(generators)];
  const [name, larger, smaller, direction] =
    load >= generation ? ["load", load, generation, "from"] as const : ["generation", generation, load, "to"] as const;
  if (larger <= 0) return "this load";
  const rest = larger - smaller;
  const exchange = smaller > 0 && rest > 0 ? `, ${short(rest)} MW of it ${direction} external grids` : "";
  return `this ${name} (${short(larger)} MW${exchange})`;
}
