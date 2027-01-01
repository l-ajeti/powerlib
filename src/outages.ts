import { refuseUnknownPhases } from "./checks/check-phases.ts";
import { engineWithMemory, type PowerFlowOptions, runPowerFlow } from "./engine.ts";
import { atLimits } from "./model/feed-in-limits.ts";
import { describe } from "./network/describe.ts";
import type { GridInput, LineId, TransformerId } from "./network/equipment.ts";
import { KIND_OF, tableOf } from "./network/grid-json.ts";
import type { Network } from "./network/network.ts";
import type { ConvergedPowerFlow, PowerFlowResult } from "./results/result-types.ts";
import type { Variant } from "./results/summarize-variants.ts";
import { withTapsOf } from "./tap-changers.ts";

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
  /** After the loop: those that need a longer search, but there was no time left for it. They may have no solution. */
  readonly unfinished: ReadonlyArray<Pick<Outage, "name" | "list" | "id">>;
}

export interface OutageOptions extends PowerFlowOptions {
  /** Ends the loop after this time. */
  longestMs?: number | undefined;
}

/**
 * Takes everything of these kinds out of service, one at a time, and calculates the grid without it. Of several circuits
 * in parallel, only one fails. Checks run once, on the whole grid, so outages have no warnings. Taps that move by
 * themselves stay where they were before the outage, because real ones take a while to react.
 *
 * Every outage starts from the voltages of the whole grid. That gives the same results as calculating each one on its
 * own, but is several times faster in large grids. What carries the most power comes first. Where the quick way leads
 * nowhere, often because there is no solution, a longer search follows at the end.
 */
export function runOutages(network: Network, kinds: readonly OutageKind[], options: OutageOptions = {}): Outages {
  const { longestMs = Infinity, ...others } = options;
  refuseUnknownPhases(network, 'Outages need known ones, such as "L1".');
  const whole = atLimits(network).grid.copy();
  const lists = [...new Set(kinds)].flatMap((kind): ReadonlyArray<Outage["list"]> => LISTS[kind]);
  // Without a slack generator nothing would cover the missing power, so it cannot fail, just like an external grid.
  const canFail = ({ inService, slack }: { inService: boolean; slack?: boolean }): boolean => inService && slack !== true;
  const all = lists.flatMap((list) => {
    return [...whole[list]].filter(canFail).map((item) => {
      return { name: item.name ?? describe(whole, KIND_OF[list], item), list, id: item.id };
    });
  });
  let unfinished: typeof all = [];
  return {
    size: all.length,
    get unfinished() {
      return unfinished;
    },
    *[Symbol.iterator]() {
      const start = Date.now();
      const isOver = (): boolean => Date.now() - start > longestMs;
      const memory = engineWithMemory();
      const result = runPowerFlow(whole, { ...others, engine: others.engine ?? memory });
      const settled = withTapsOf(whole, result);
      const power = new Map(all.map((item) => [item, result.converged ? powerThrough(whole, result, item) : 0]));
      const solve = (network: Network): PowerFlowResult => runPowerFlow(network, { ...others, moveTaps: false, checks: false });

      const hard = (unfinished = []) as typeof all;
      for (const item of [...all].sort((a, b) => power.get(b)! - power.get(a)!)) {
        if (isOver()) return;
        const outage = takeOut(settled, item);
        const quick = others.engine ? solve(outage.network) : memory.solveQuickly(outage.network, others);
        if (quick) yield { ...outage, result: { warnings: [], ...quick } };
        else hard.push(item);
      }
      while (hard.length > 0 && !isOver()) {
        const outage = takeOut(settled, hard.shift()!);
        yield { ...outage, result: solve(outage.network) };
      }
    },
  };
}

/** The network without one item, or without one of its parallel circuits. */
function takeOut(whole: Network, item: Pick<Outage, "name" | "list" | "id">): Omit<Outage, "result"> {
  const { list, id } = item;
  const network = whole.copy();
  const table = tableOf(network, list);
  const { parallel = 1 } = table.get(id) as { parallel?: number };
  const kind = KIND_OF[list].toLowerCase();
  table.update(id, parallel > 1 ? { parallel: parallel - 1 } : { inService: false });
  return { ...item, notes: [parallel > 1 ? `one of ${parallel} parallel ${kind}s out` : `${kind} out`], network };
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
  const { pMw, qMvar } = result[list][id];
  return Math.hypot(pMw, qMvar);
}
