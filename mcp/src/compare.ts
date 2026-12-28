import {
  changeGrid, type GridChanges, type GridInput, Network, NetworkError, type OutageKind, type PowerFlowOptions, runOutages,
  runPowerFlow, summarizeOutages, summarizeVariants, type Variant,
} from "powerlib";
import { ToolError } from "./tool.ts";

const MOST_VARIANTS = 100;
const LONGEST_MS = 30_000;

/** Whoever gives reactive limits here wants them to count. */
export const OPTIONS: PowerFlowOptions = { enforceReactiveLimits: true };

/** The grid that all variants start from, already calculated. */
export type Base = Pick<Variant, "network" | "result"> & { readonly grid: GridInput };

export function compareVariants({ grid, ...base }: Base, variants: readonly GridChanges[], show: string[]): string {
  if (variants.length > MOST_VARIANTS) throw new ToolError(`Send at most ${MOST_VARIANTS} variants at once.`);
  // A name for the grid serves as the name of the variant.
  const names = variants.map(({ name }, i) => name ?? String(i + 1));
  const options = variants.map(({ name: _, ...changes }, i) => {
    return { name: names.indexOf(names[i]) === i ? names[i] : `${names[i]} (${i + 1})`, changes };
  });
  const { calculated, mistakes } = calculateAll(grid, options);
  if (calculated.length === 0) throw new ToolError(["Every variant has a mistake:", ...mistakes].join("\n"));
  return [
    "Every variant is made to the same grid on its own, so they do not add up. To go on with one, send its changes again.",
    "",
    summarizeVariants([{ ...base, name: "0", notes: [] }, ...calculated], { show }),
    ...(mistakes.length === 0 ? [] : ["", "Not calculated, because of mistakes:", ...mistakes]),
  ].join("\n");
}

export function compareOutages({ network, result }: Base, kinds: readonly OutageKind[], show: string[]): string {
  const outages = runOutages(network, kinds, { ...OPTIONS, longestMs: LONGEST_MS });
  if (outages.size === 0) throw new ToolError(`Nothing to take out: this grid has no ${kinds.join(" or ")} in service.`);
  return summarizeOutages(outages, { network, result }, { show });
}

function calculateAll(
  grid: GridInput, options: ReadonlyArray<{ name: string; changes: GridChanges }>,
): { calculated: Variant[]; mistakes: string[] } {
  const start = performance.now();
  const calculated: Variant[] = [];
  const mistakes: string[] = [];
  for (const { name, changes } of options) {
    if (performance.now() - start > LONGEST_MS) {
      const done = `${calculated.length} of ${options.length} in ${LONGEST_MS / 1000} seconds`;
      throw new ToolError(`This takes too long, with only ${done}. Send fewer at once.`);
    }
    try {
      const { grid: changed, notes } = changeGrid(grid, changes);
      const network = Network.fromJSON(changed);
      calculated.push({ name, notes, network, result: runPowerFlow(network, OPTIONS) });
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      mistakes.push(`- ${name}: ${error.message.replaceAll("\n", " ")}`);
    }
  }
  return { calculated, mistakes };
}
