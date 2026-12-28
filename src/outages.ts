import { engineWithMemory, type PowerFlowOptions, runPowerFlow } from "./engine.ts";
import { describe } from "./network/describe.ts";
import type { GridInput, LineId, StaticGeneratorId, TransformerId } from "./network/equipment.ts";
import { KIND_OF, tableOf } from "./network/grid-json.ts";
import type { Network } from "./network/network.ts";
import type { ConvergedPowerFlow } from "./results/result-types.ts";
import type { Variant } from "./results/summarize-variants.ts";

/** The lists that each kind of outage goes through. */
const LISTS = {
  lines: ["lines"],
  transformers: ["transformers", "threeWindingTransformers"],
  generators: ["generators", "staticGenerators"],
} as const satisfies Record<string, ReadonlyArray<keyof GridInput>>;

/** What can fail. Transformers include those with three windings, and generators include static generators. */
export type OutageKind = keyof typeof LISTS;

/** The grid without one piece of equipment. */
export interface Outage extends Variant {
  /** Where to find the equipment in the network, such as network.lines.get(id). */
  readonly list: (typeof LISTS)[OutageKind][number];
  readonly id: number;
}

/** Outages that are calculated while you loop over them, so you can stop at any time. */
export interface Outages extends Iterable<Outage> {
  /** How many there are. With longestMs, the loop can end before it has reached all of them. */
  readonly size: number;
}

export interface OutageOptions extends PowerFlowOptions {
  /** Ends the loop after this time. */
  longestMs?: number | undefined;
}

/**
 * Takes everything of these kinds out of service, one at a time, and calculates the grid without it. What carries the
 * most power comes first. Of several circuits in parallel, only one fails.
 *
 * Every outage starts from the voltages of the whole grid. That gives the same results as calculating each one on its
 * own, but is several times faster in large grids. Checks run once, on the whole grid, so outages have no warnings.
 */
export function runOutages(network: Network, kinds: readonly OutageKind[], options: OutageOptions = {}): Outages {
  const { longestMs = Infinity, ...others } = options;
  const whole = network.copy();
  const lists = [...new Set(kinds)].flatMap((kind): ReadonlyArray<Outage["list"]> => LISTS[kind]);
  const all = lists.flatMap((list) => [...whole[list]].filter(({ inService }) => inService).map(({ id }) => ({ list, id })));
  return {
    size: all.length,
    *[Symbol.iterator]() {
      const start = Date.now();
      const engine = others.engine ?? engineWithMemory();
      const result = runPowerFlow(whole, { ...others, engine });
      const power = new Map(all.map((item) => [item, result.converged ? powerThrough(whole, result, item) : 0]));
      for (const { list, id } of [...all].sort((a, b) => power.get(b)! - power.get(a)!)) {
        if (Date.now() - start > longestMs) return;
        const changed = whole.copy();
        const notes = [takeOut(changed, list, id)];
        const item = tableOf(whole, list).get(id);
        const name = item.name ?? describe(whole, KIND_OF[list], item);
        const result = runPowerFlow(changed, { ...others, engine, checks: false });
        yield { name, notes, list, id, network: changed, result };
      }
    },
  };
}

/** Takes one item out of service, or one of its parallel circuits, and says so. */
function takeOut(network: Network, list: Outage["list"], id: number): string {
  const table = tableOf(network, list);
  const { parallel = 1 } = table.get(id) as { parallel?: number };
  const kind = KIND_OF[list].toLowerCase();
  table.update(id, parallel > 1 ? { parallel: parallel - 1 } : { inService: false });
  return parallel > 1 ? `one of ${parallel} parallel ${kind}s out` : `${kind} out`;
}

/** The apparent power in MVA that flows through one item, or through one of its parallel circuits. */
function powerThrough(network: Network, result: ConvergedPowerFlow, { list, id }: Pick<Outage, "list" | "id">): number {
  if (list === "lines") {
    const { pFromMw, qFromMvar, pToMw, qToMvar } = result.lines[id];
    return Math.max(Math.hypot(pFromMw, qFromMvar), Math.hypot(pToMw, qToMvar)) / network.lines.get(id as LineId).parallel;
  }
  if (list === "transformers") {
    const { pHvMw, qHvMvar } = result.transformers[id];
    return Math.hypot(pHvMw, qHvMvar) / network.transformers.get(id as TransformerId).parallel;
  }
  if (list === "threeWindingTransformers") {
    const { pHvMw, qHvMvar, pMvMw, qMvMvar, pLvMw, qLvMvar } = result.threeWindingTransformers[id];
    return Math.max(Math.hypot(pHvMw, qHvMvar), Math.hypot(pMvMw, qMvMvar), Math.hypot(pLvMw, qLvMvar));
  }
  if (list === "generators") return Math.hypot(result.generators[id].pMw, result.generators[id].qMvar);
  const { pMw, qMvar, scaling } = network.staticGenerators.get(id as StaticGeneratorId);
  return Math.hypot(pMw, qMvar) * scaling;
}
