import { buildGridModel } from "./model/grid-model.ts";
import type { TransformerModel } from "./model/transformer.ts";
import type { BusId } from "./network/equipment.ts";
import type { Network } from "./network/network.ts";
import { labelOf } from "./network/names.ts";
import { buildResult } from "./results/build-result.ts";
import type { FailedPowerFlow, PowerFlowResult } from "./results/result-types.ts";
import { type Solution, solveNewtonRaphson } from "./solver/newton-raphson.ts";

export interface PowerFlowOptions {
  /** Largest power error accepted at any bus. Default 1e-8. */
  toleranceMva?: number | undefined;
  /** Default 30. */
  maxIterations?: number | undefined;
  /** Circuit used for transformers. Default "t". */
  transformerModel?: TransformerModel | undefined;
  /** What does the calculation. Default: powerlib's own engine. */
  engine?: PowerFlowEngine | undefined;
}

/** Anything that can solve a whole network. Implement this to plug in another solver. */
export interface PowerFlowEngine {
  solve(network: Network, options: PowerFlowOptions): PowerFlowResult;
}

export const builtInEngine: PowerFlowEngine = {
  solve(network, options) {
    const model = buildGridModel(network, options.transformerModel);
    const tolerance = (options.toleranceMva ?? 1e-8) / network.baseMva;
    const solution = solveNewtonRaphson(model, tolerance, options.maxIterations ?? 30);
    if (solution.status === "converged") return buildResult(network, model, solution);
    return explainFailure(network, model.nodeOfBus, solution, solution.status);
  },
};

/** Calculates the voltages and power flows of a balanced three-phase network. */
export function runPowerFlow(network: Network, options: PowerFlowOptions = {}): PowerFlowResult {
  return (options.engine ?? builtInEngine).solve(network, options);
}

function explainFailure(
  network: Network,
  nodeOfBus: Int32Array,
  { iterations, mismatch, worstNode }: Solution,
  code: FailedPowerFlow["code"],
): FailedPowerFlow {
  const maxMismatchMva = mismatch * network.baseMva;
  const bus = network.buses.get(nodeOfBus.indexOf(worstNode) as BusId);
  const where = labelOf("bus", bus.id, bus.name);
  const error = Number(maxMismatchMva.toPrecision(3));
  const reason = {
    "max-iterations": `No solution after ${iterations} iterations. The power at ${where} is still off by ${error} MVA. The grid may not be able to carry this load.`,
    diverged: `The calculation broke down after ${iterations} iterations, first at ${where}. The grid may not be able to carry this load.`,
    singular: `The equations have no unique solution after ${iterations} iterations. Check the equipment around ${where}.`,
  }[code];
  return { converged: false, code, reason, iterations, maxMismatchMva };
}
