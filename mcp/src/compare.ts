import {
  changeGrid, type GridChanges, type GridInput, Network, NetworkError, type PowerFlowOptions, runPowerFlow, summarize,
  summarizeOutages, summarizeVariants, type Variant, worstFirst,
} from "powerlib";
import { ToolError } from "./tool.ts";

const MOST_VARIANTS = 100;
const MOST_OUTAGES_SHOWN = 20;
const LONGEST_MS = 30_000;

export const OUTAGES = ["lines", "transformers", "generators"] as const;

/** Whoever gives reactive limits here wants them to count. */
export const OPTIONS: PowerFlowOptions = { enforceReactiveLimits: true };

interface Option {
  readonly name: string;
  readonly changes: GridChanges;
  /** Says what is different, in place of the notes about the changes. */
  readonly note?: string;
}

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

export function compareOutages({ grid, ...base }: Base, kinds: ReadonlyArray<(typeof OUTAGES)[number]>, show: string[]): string {
  const options = kinds.flatMap((kind) => LISTS[kind].flatMap((list) => outagesOf(grid, list)));
  if (options.length === 0) throw new ToolError(`Nothing to take out: this grid has no ${kinds.join(" or ")} in service.`);
  if (!base.result.converged) {
    return `${summarize(base.network, base.result)}\nNo outages were calculated, because this is the grid without any.`;
  }
  const { calculated } = calculateAll(grid, options);
  const shown = worstFirst(calculated).slice(0, MOST_OUTAGES_SHOWN);
  const withoutOutage = { ...base, name: "0", notes: [] };
  return [
    summarizeOutages(calculated, withoutOutage),
    shown.length < calculated.length ? `These are the ${shown.length} worst, the worst first.` : "The worst comes first.",
    "",
    summarizeVariants([withoutOutage, ...shown], { show }),
  ].join("\n");
}

/** The lists that each kind of outage goes through. */
const LISTS = {
  lines: ["lines"],
  transformers: ["transformers", "threeWindingTransformers"],
  generators: ["generators", "staticGenerators"],
} as const;
const KINDS = {
  lines: "line", transformers: "transformer", threeWindingTransformers: "three-winding transformer",
  generators: "generator", staticGenerators: "static generator",
} as const;

/** One outage for everything in a list that is in service. Of several circuits in parallel, only one fails. */
function outagesOf(grid: GridInput, list: keyof typeof KINDS): Option[] {
  const items = (grid[list] ?? []) as ReadonlyArray<{ name: string; inService?: boolean; parallel?: number }>;
  return items.flatMap(({ name, inService = true, parallel = 1 }) => {
    if (!inService) return [];
    const change = parallel > 1 ? { name, parallel: parallel - 1 } : { name, inService: false };
    const note = parallel > 1 ? `one of ${parallel} parallel ${list} out` : `${KINDS[list]} out`;
    return [{ name, changes: { [list]: [change] }, note }];
  });
}

function calculateAll(grid: GridInput, options: readonly Option[]): { calculated: Variant[]; mistakes: string[] } {
  const start = performance.now();
  const calculated: Variant[] = [];
  const mistakes: string[] = [];
  for (const { name, changes, note } of options) {
    if (performance.now() - start > LONGEST_MS) {
      const done = `${calculated.length} of ${options.length} in ${LONGEST_MS / 1000} seconds`;
      throw new ToolError(`This takes too long, with only ${done}. Send fewer at once, as variants.`);
    }
    try {
      const changed = changeGrid(grid, changes);
      const network = Network.fromJSON(changed.grid);
      const result = runPowerFlow(network, OPTIONS);
      calculated.push({ name, notes: note === undefined ? changed.notes : [note], network, result });
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      mistakes.push(`- ${name}: ${error.message.replaceAll("\n", " ")}`);
    }
  }
  return { calculated, mistakes };
}
