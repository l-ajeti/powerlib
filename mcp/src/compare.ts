import {
  changeGrid, type GridChanges, type GridInput, Network, NetworkError, type OutageKind, type PowerFlowOptions, runOutages,
  runPowerFlow, summarizeOutages, summarizeVariantsOnPhases, type UnknownPhasesOptions, type Variant,
} from "powerlib";
import { detailsOf } from "./grid-details.ts";
import { calculate, type KeptGrid } from "./kept-grid.ts";
import { ToolError } from "./tool.ts";
import { type GridWithPhases, hasPhases, inSameDraw, phaseDrawer } from "./unknown-phases.ts";

const MOST_VARIANTS = 100;
export const LONGEST_MS = 30_000;
/** How much of that is for drawing unknown phases. The rest is for the one draw that gets calculated in full. */
export const MS_FOR_DRAWS = 0.6 * LONGEST_MS;

/** Whoever gives reactive limits here wants them to count. */
export const OPTIONS: PowerFlowOptions = { enforceReactiveLimits: true };

interface Named {
  readonly name: string;
  readonly changes: GridChanges;
}

/** A name for the grid serves as the name of the variant. */
function nameVariants(given: readonly GridChanges[]): Named[] {
  if (given.length > MOST_VARIANTS) throw new ToolError(`Send at most ${MOST_VARIANTS} variants at once.`);
  const names = given.map(({ name }, i) => name ?? String(i + 1));
  return given.map(({ name: _, ...changes }, i) => {
    return { name: names.indexOf(names[i]) === i ? names[i] : `${names[i]} (${i + 1})`, changes };
  });
}

export function compareVariants(kept: KeptGrid, given: readonly GridChanges[], show: string[]): string {
  const run = (network: Network) => runPowerFlow(network, OPTIONS);
  const { calculated, mistakes, unfinished } = calculateVariants(kept.grid, given, OPTIONS, run);
  // Hardly any variant could correct what is wrong in the grid itself.
  const [first] = mistakes;
  if (first?.place === 0) calculate(kept, () => { throw first.error; });
  if (unfinished.length > 0) {
    const done = `${calculated.length - 1} of ${given.length} in ${LONGEST_MS / 1000} seconds`;
    throw new ToolError(`This takes too long, with only ${done}. Send fewer at once.`);
  }
  if (calculated.length === 1) throw new ToolError(["Every variant has a mistake:", ...mistakes.map(inList)].join("\n"));
  const [{ network, drawn }] = calculated;
  const results = calculated.some(({ result }) => result.converged) ? "most" : "none";
  const where = "in the grid that all variants start from";
  const { data, others } = detailsOf(drawn?.network ?? network, show, { results, where, isBrief: true });
  return aroundTable(summarizeVariantsOnPhases(calculated, { show: others }), mistakes, data);
}

/** Says around the comparison of variants what they are, and what else there is. */
export const aroundTable = (table: string, mistakes: readonly Mistake[], others: readonly string[]): string =>
  [
    "Every variant is made to the same grid on its own, so they do not add up. To go on with one, send its changes again.",
    table,
    ...(mistakes.length === 0 ? [] : [["Not calculated, because of mistakes:", ...mistakes.map(inList)].join("\n")]),
    ...others,
  ].join("\n\n");

export function compareOutages(kept: KeptGrid, kinds: readonly OutageKind[], show: string[]): string {
  const { network, result: { outages, result } } = calculate(kept, (grid) => {
    // This comes first, because it also says what outages need if a phase is unknown.
    const outages = runOutages(grid, kinds, { ...OPTIONS, longestMs: LONGEST_MS });
    return { outages, result: runPowerFlow(grid, OPTIONS) };
  });
  if (outages.size === 0) throw new ToolError(`Nothing to take out: this grid has no ${kinds.join(" or ")} in service.`);
  const { data, others } = detailsOf(network, show, { results: result.converged ? "most" : "none", isBrief: true });
  return [summarizeOutages(outages, { network, result }, { show: others }), ...data].join("\n\n");
}

/** A variant that cannot be calculated. The grid without changes has the place 0. */
interface Mistake {
  readonly name: string;
  readonly place: number;
  readonly error: NetworkError;
}
export const inList = ({ name, error }: Mistake): string => `- ${name}: ${error.message.replaceAll("\n", " ")}`;

type Calculated<Result> = Pick<Variant, "name" | "notes"> & GridWithPhases & { readonly result: Result };

/**
 * Calculates the grid without changes, which is called 0, and then all variants of it until the time is up. Where phases are
 * unknown, it draws them, and run gets the grid with the phases of one draw. It also gets how many grids are left, with this one.
 */
export function calculateVariants<Result>(
  grid: GridInput, given: readonly GridChanges[], options: UnknownPhasesOptions, run: (network: Network, left: number) => Result,
): { calculated: Array<Calculated<Result>>; mistakes: Mistake[]; unfinished: string[] } {
  const start = performance.now();
  const all = [{ name: "0", changes: {} }, ...nameVariants(given)].map((variant, place) => ({ ...variant, place }));
  const draw = phaseDrawer(options, MS_FOR_DRAWS, all.length);
  const ready = oneByOne(all, start + MS_FOR_DRAWS, ({ changes }) => {
    const { grid: changed, notes } = changeGrid(grid, changes);
    const network = Network.fromJSON(changed);
    return { notes, network, drawn: draw(network) };
  });
  const grids = inSameDraw(ready.done);
  // Anything on a single phase makes a grid slower. One like that goes first, because it shows how much there is time for.
  const slow = grids.find(({ network }) => hasPhases(network));
  const order = [...grids].sort((a, b) => Number(b === slow) - Number(a === slow));
  const last = oneByOne(order, start + LONGEST_MS, ({ network }, left) => ({ result: run(network, left) }));
  return {
    calculated: last.done.sort(byPlace),
    mistakes: [...ready.mistakes, ...last.mistakes].sort(byPlace),
    unfinished: [...last.unfinished, ...ready.unfinished].map(({ name }) => name),
  };
}
const byPlace = (a: Pick<Mistake, "place">, b: Pick<Mistake, "place">): number => a.place - b.place;

/** Does something with one after the other until the time is up. A mistake only stops the one that has it. */
function oneByOne<Given extends Omit<Mistake, "error">, More>(
  all: readonly Given[], end: number, action: (one: Given, left: number) => More,
): { done: Array<Given & More>; mistakes: Mistake[]; unfinished: readonly Given[] } {
  const done: Array<Given & More> = [];
  const mistakes: Mistake[] = [];
  for (const [i, one] of all.entries()) {
    if (performance.now() > end) return { done, mistakes, unfinished: all.slice(i) };
    try {
      done.push({ ...one, ...action(one, all.length - i) });
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      mistakes.push({ name: one.name, place: one.place, error });
    }
  }
  return { done, mistakes, unfinished: [] };
}
