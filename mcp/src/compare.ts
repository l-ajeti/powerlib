import {
  changeGrid, type GridChanges, type GridInput, isSameGrid, Network, NetworkError, type OutageKind, type PowerFlowOptions,
  realChanges, runOutages, runPowerFlow, summarizeOutages, type SummaryOptions, summarizeVariantsOnPhases,
  type UnknownPhasesOptions, type Variant, type VariantOnPhases,
} from "powerlib";
import { detailsOf } from "./grid-details.ts";
import { calculate, type KeptGrid } from "./kept-grid.ts";
import { ToolError } from "./tool.ts";
import { aboutOneMoment, type GridWithPhases, hasPhases, inSameDraw, phaseDrawer } from "./unknown-phases.ts";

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

/** What the grid without changes is called, unless one of the variants is just that. */
export const START = "0";
const isWithoutChanges = ({ changes }: Named): boolean =>
  Object.values(changes).every((value) => value === undefined || value === null || (Array.isArray(value) && value.length === 0));

/** Puts the grid without changes first, and only has it once. */
function withStart(variants: readonly Named[]): Named[] {
  const start = variants.find(isWithoutChanges) ?? { name: START, changes: {} };
  return [start, ...variants.filter((variant) => variant !== start)];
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
    const left = unfinished.filter((name) => name !== START).length;
    const done = `${given.length - left} of ${given.length} in ${LONGEST_MS / 1000} seconds`;
    throw new ToolError(`This takes too long, with only ${done}. Send fewer at once.`);
  }
  if (mistakes.length === given.length) throw new ToolError(["Every variant has a mistake:", ...mistakes.map(inList)].join("\n"));
  const [{ network, drawn }] = calculated;
  const results = calculated.some(({ result }) => result.converged) ? "most" : "none";
  const where = "in the grid that all variants start from";
  const { data, others } = detailsOf(drawn?.network ?? network, show, { results, where, isBrief: true });
  const text = aroundTable(calculated, { show: others }, mistakes, data);
  const isDrawn = calculated.some((variant) => variant.drawn !== undefined);
  return isDrawn ? aboutOneMoment(text, calculated.map((variant) => variant.network)) : text;
}

/** Compares variants, and says around that what they are and what else there is. */
export const aroundTable = (
  calculated: ReadonlyArray<VariantOnPhases & GridWithPhases>, options: SummaryOptions, mistakes: readonly Mistake[],
  others: readonly string[],
): string =>
  [
    "Every variant is made to the same grid on its own, so they do not add up. To go on with one, send its changes again.",
    ...twinsIn(calculated),
    summarizeVariantsOnPhases(calculated, options),
    ...(mistakes.length === 0 ? [] : [["Not calculated, because of mistakes:", ...mistakes.map(inList)].join("\n")]),
    ...others,
  ].join("\n\n");

/** Variants that came out the same as one before, although whoever sent them wanted something else. */
function twinsIn(variants: ReadonlyArray<VariantOnPhases & GridWithPhases>): string[] {
  return variants.flatMap(({ name, notes, network }, place) => {
    const changes = realChanges(notes);
    // A value that is the same as now can be meant like that, and the table says "nothing" about it.
    if (changes.length === 0) return [];
    // The notes do not say at which buses something was added, so they are not enough.
    const twin = variants.slice(0, place).find((other) =>
      realChanges(other.notes).join() === changes.join() && isSameGrid(other.network.toJSON(), network.toJSON()));
    if (twin === undefined) return [];
    const without = notes.filter((note) => !changes.includes(note)).map((note) => ` ${note}`).join("");
    return [`Check the changes of "${name}", because it is the same grid as "${twin.name}".${without}`];
  });
}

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
 * Calculates the grid without changes, and then all variants of it until the time is up. Where phases are unknown, it draws
 * them, and run gets the grid with the phases of one draw. It also gets how many grids are left, with this one.
 */
export function calculateVariants<Result>(
  grid: GridInput, given: readonly GridChanges[], options: UnknownPhasesOptions, run: (network: Network, left: number) => Result,
): { calculated: Array<Calculated<Result>>; mistakes: Mistake[]; unfinished: string[] } {
  const start = performance.now();
  const all = withStart(nameVariants(given)).map((variant, place) => ({ ...variant, place }));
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
