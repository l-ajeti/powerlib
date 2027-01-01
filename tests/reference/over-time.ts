import type { ConvergedPowerFlow, Network, PowerFlowResult, TimeSeriesResult } from "../../src/index.ts";

export const BRANCHES = ["lines", "transformers", "threeWindingTransformers"] as const;

/** Loads follow the first five of seven columns, and generators the other two. */
export function follow(network: Network): void {
  for (const { id } of network.loads) network.loads.update(id, { profile: `${id % 5}` });
  for (const { id } of network.staticGenerators) network.staticGenerators.update(id, { profile: `${5 + (id % 2)}` });
  for (const { id } of network.generators) network.generators.update(id, { profile: `${5 + (id % 2)}` });
}
export const columns = (steps: number, valueAt: (step: number, column: number) => number): Record<string, number[]> =>
  Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`${i}`, Array.from({ length: steps }, (_, step) => valueAt(step, i))]));

/** What sums up results over time, as numbers in a fixed order. */
export type Summary = Partial<Record<
  | "lowestVmPu" | "highestVmPu" | "meanVmPu" | "hoursBelow" | "hoursAbove" | "unbalancePercent" | "hoursUnbalanced"
  | "loadingPercent" | "hoursOverloaded" | "lossesMwh" | "hours" | "energyMwh" | "highestMw", readonly number[]
>>;

export function summaryOf(result: TimeSeriesResult, lists: ReadonlyArray<(typeof BRANCHES)[number]> = BRANCHES): Summary {
  const branches = lists.flatMap((list) =>
    result[list].map(({ highest, hoursOverloaded, lossesMwh }) => ({ highest, hoursOverloaded, lossesMwh })));
  return {
    lowestVmPu: result.buses.map(({ lowest }) => lowest?.value ?? NaN),
    highestVmPu: result.buses.map(({ highest }) => highest?.value ?? NaN),
    hoursBelow: result.buses.map((bus) => bus.hoursBelow),
    hoursAbove: result.buses.map((bus) => bus.hoursAbove),
    unbalancePercent: result.buses.map(({ highestUnbalance }) => highestUnbalance?.value ?? NaN),
    hoursUnbalanced: result.buses.map((bus) => bus.hoursUnbalanced),
    loadingPercent: branches.map(({ highest }) => highest?.value ?? NaN),
    hoursOverloaded: branches.map((branch) => branch.hoursOverloaded),
    lossesMwh: branches.map((branch) => branch.lossesMwh),
    hours: [result.hoursOverloaded, result.hoursBelow, result.hoursAbove, result.hoursUnbalanced],
    energyMwh: Object.values(result.energy),
    highestMw: Object.values(result.highestPower).map((peak) => peak?.value ?? 0),
  };
}

/** Finds the kinds of numbers that differ by more than 0.0000001, or by that share of a large number. */
export function differences(actual: Summary, expected: Summary): string[] {
  return (Object.keys(expected) as Array<keyof Summary>).flatMap((kind) => {
    const [found, wanted] = [actual[kind], expected[kind]!];
    if (found?.length !== wanted.length) return [`${kind}: ${found?.length} values in place of ${wanted.length}`];
    const off = wanted.map((value, i) => (Object.is(value, found[i]) ? 0 : Math.abs(value - found[i]) / Math.max(1, Math.abs(value))));
    const worst = off.findIndex((value) => !(value < 1e-7));
    return worst < 0 ? [] : [`${kind}: ${found[worst]} in place of ${wanted[worst]} at ${worst}`];
  });
}

export function converged(result: PowerFlowResult): ConvergedPowerFlow {
  if (!result.converged) throw new Error(result.reason);
  return result;
}

/** Voltages in per unit. NaN without supply. */
export const voltagesIn = ({ buses }: ConvergedPowerFlow): number[] => buses.map((bus) => (bus.energised ? bus.vmPu : NaN));

/** The lowest or highest voltage among the phases of each bus, for Math.min or Math.max. */
export const onPhasesOf = ({ buses }: ConvergedPowerFlow, pick: (...values: number[]) => number): number[] =>
  buses.map(({ energised, vmPu, phases }) => {
    const each = phases === undefined ? [vmPu] : [phases.L1.vmPu, phases.L2.vmPu, phases.L3.vmPu];
    return energised ? pick(...each) : NaN;
  });
