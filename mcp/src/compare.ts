import {
  changeGrid, type GridChanges, type GridInput, Network, NetworkError, type OutageKind, type PowerFlowOptions, runOutages,
  runPowerFlow, summarizeOutages, summarizeVariants, type Variant,
} from "powerlib";
import { detailsOf } from "./grid-details.ts";
import { ToolError } from "./tool.ts";

const MOST_VARIANTS = 100;
export const LONGEST_MS = 30_000;

/** Whoever gives reactive limits here wants them to count. */
export const OPTIONS: PowerFlowOptions = { enforceReactiveLimits: true };

/** The grid that all variants start from, already calculated. */
export type Base = Pick<Variant, "network" | "result"> & { readonly grid: GridInput };

interface Named {
  readonly name: string;
  readonly changes: GridChanges;
}

/** A name for the grid serves as the name of the variant. */
export function nameVariants(given: readonly GridChanges[]): Named[] {
  if (given.length > MOST_VARIANTS) throw new ToolError(`Send at most ${MOST_VARIANTS} variants at once.`);
  const names = given.map(({ name }, i) => name ?? String(i + 1));
  return given.map(({ name: _, ...changes }, i) => {
    return { name: names.indexOf(names[i]) === i ? names[i] : `${names[i]} (${i + 1})`, changes };
  });
}

export function compareVariants({ grid, ...base }: Base, given: readonly GridChanges[], show: string[]): string {
  const options = nameVariants(given);
  const { calculated, mistakes, unfinished } = calculateAll(grid, options, (network) => runPowerFlow(network, OPTIONS));
  if (unfinished.length > 0) {
    const done = `${calculated.length} of ${options.length} in ${LONGEST_MS / 1000} seconds`;
    throw new ToolError(`This takes too long, with only ${done}. Send fewer at once.`);
  }
  if (calculated.length === 0) throw new ToolError(["Every variant has a mistake:", ...mistakes].join("\n"));
  const variants = [{ ...base, name: "0", notes: [] }, ...calculated];
  const results = variants.some(({ result }) => result.converged) ? "most" : "none";
  const where = "in the grid that all variants start from";
  const { data, others } = detailsOf(base.network, show, { results, where, isBrief: true });
  return aroundTable(summarizeVariants(variants, { show: others }), mistakes, data);
}

/** Says around the comparison of variants what they are, and what else there is. */
export const aroundTable = (table: string, mistakes: readonly string[], others: readonly string[]): string =>
  [
    "Every variant is made to the same grid on its own, so they do not add up. To go on with one, send its changes again.",
    table,
    ...(mistakes.length === 0 ? [] : [["Not calculated, because of mistakes:", ...mistakes].join("\n")]),
    ...others,
  ].join("\n\n");

export function compareOutages({ network, result }: Base, kinds: readonly OutageKind[], show: string[]): string {
  const outages = runOutages(network, kinds, { ...OPTIONS, longestMs: LONGEST_MS });
  if (outages.size === 0) throw new ToolError(`Nothing to take out: this grid has no ${kinds.join(" or ")} in service.`);
  const { data, others } = detailsOf(network, show, { results: result.converged ? "most" : "none", isBrief: true });
  return [summarizeOutages(outages, { network, result }, { show: others }), ...data].join("\n\n");
}

type Calculated<Result> = Pick<Variant, "name" | "notes" | "network"> & { readonly result: Result };

/** Makes the changes of every variant to the same grid, and calculates it until the time is up. */
export function calculateAll<Result>(
  grid: GridInput, options: readonly Named[], run: (network: Network, place: number) => Result,
): { calculated: Array<Calculated<Result>>; mistakes: string[]; unfinished: string[] } {
  const start = performance.now();
  const calculated: Array<Calculated<Result>> = [];
  const mistakes: string[] = [];
  for (const [i, { name, changes }] of options.entries()) {
    if (performance.now() - start > LONGEST_MS) return { calculated, mistakes, unfinished: options.slice(i).map((item) => item.name) };
    try {
      const { grid: changed, notes } = changeGrid(grid, changes);
      const network = Network.fromJSON(changed);
      calculated.push({ name, notes, network, result: run(network, i) });
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      mistakes.push(`- ${name}: ${error.message.replaceAll("\n", " ")}`);
    }
  }
  return { calculated, mistakes, unfinished: [] };
}
