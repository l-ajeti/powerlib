import { countOf, ON_PHASES, onUnknownPhases } from "../checks/check-phases.ts";
import { busName } from "../network/describe.ts";
import type { BusId } from "../network/equipment.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { onPhase, SAME_PU } from "./busiest-phase.ts";
import type { PowerFlowResult } from "./result-types.ts";
import {
  allAssumed, ASSUMED, inCapitals, inVolts, loadedName, sayAssumed, sayWarnings, showResults, summarize, type SummaryOptions, unevenness,
  whatStandsOut,
} from "./summarize.ts";
import {
  compareOverTime, problemsIn, showResultsOverTime, summarizeTimeSeries, type VariantOverTime, whatIsAssumed, whatStandsOutOverTime,
} from "./summarize-time-series.ts";
import { compareVariants, inOneText, sayWho, type Variant } from "./summarize-variants.ts";
import { inBrackets, on } from "./time-in-words.ts";
import type { TimeSeriesResult } from "./time-series-types.ts";
import type { UnknownPhasesResult, WorstValue, WorstValues } from "./unknown-phases-types.ts";
import { worstNow, worstOverTime } from "./worst-values.ts";

export interface UnknownPhasesSummaryOptions extends SummaryOptions {
  /**
   * The typical draw in full, which adds the hours above limits, the losses and the tables: runPowerFlow or runTimeSeries
   * for typical.network. If not even an even spread has a solution, it is the one for evenly.network, which says why.
   */
  inFull?: PowerFlowResult | TimeSeriesResult | undefined;
}

/** A grid as one of several variants. In some of them, all phases can be known. */
export type VariantOnPhases = (Variant | VariantOverTime) & {
  /**
   * What unknown phases can lead to. The usual result is that of one draw then, with the same number in every variant, such as
   * draws[3].network. Undefined if all phases are known.
   */
  readonly drawn?: UnknownPhasesResult | undefined;
};

/** What matters most comes first. That is not the worst draw, because it gets worse the more often the phases are drawn. */
const ROWS = {
  in95Of100: "95 of 100 draws are no worse than this",
  typical: "a typical draw",
  worst: "the worst draw",
  inTurn: "phases in turn along each street",
  allOnOne: "all on the same phase",
  evenly: "spread evenly over all three phases",
} as const;
type Row = keyof typeof ROWS;
const ALL_ROWS = Object.keys(ROWS) as Row[];
/** What is on an unknown phase in any of these. */
const listsIn = (results: readonly UnknownPhasesResult[]): ReadonlySet<string> =>
  new Set(results.flatMap(({ network }) => onUnknownPhases(network).map(({ list }) => list)));
function textOf(row: Row, lists: ReadonlySet<string>): string {
  if (row !== "allOnOne") return ROWS[row];
  if (!lists.has("loads") || lists.size === 1) return "all on the same phase";
  const others = lists.has("staticGenerators") ? ["generation"] : [];
  return `all loads on one phase, and all ${[...others, ...(lists.has("batteries") ? ["batteries"] : [])].join(" and ")} on one`;
}

const COLUMNS = ["lowest voltage pu", "highest voltage pu", "busiest line %", "busiest transformer %", "most uneven bus %"];
/** All tables of a comparison together have up to about this many rows. */
const MOST_ROWS = 40;

const isOverTime = (result: PowerFlowResult | TimeSeriesResult): result is TimeSeriesResult => "steps" in result;
const hasTimes = ({ evenly }: UnknownPhasesResult): boolean => evenly.lowestVoltage?.step !== undefined;
const anywhere = (result: UnknownPhasesResult): string => `anywhere in the grid${hasTimes(result) ? " at any time" : ""}`;

/** Sums up what unknown phases can lead to, for an AI model or a log. */
export function summarizeUnknownPhases(result: UnknownPhasesResult, { show = [], inFull }: UnknownPhasesSummaryOptions = {}): string {
  const { network, draws, evenly, typical, warnings, assumptions } = result;
  if (!evenly.converged) {
    if (inFull === undefined) return howOften(result);
    const usual = isOverTime(inFull) ? summarizeTimeSeries(inFull, { show }) : summarize(evenly.network, inFull, { show });
    return `${howOften(result)} This is the even spread:\n${usual}`;
  }
  const [counts, lists] = [countsIn(result), listsIn([result])];
  return [
    ...sayWarnings([...failuresIn(result), ...warnings]),
    "",
    `${howOften(result)} These are the worst values ${anywhere(result)}:`,
    ["phases", ...COLUMNS].join(" | "),
    ...ALL_ROWS.map((row) => [textOf(row, lists), ...cellsOf(network, result[row])].join(" | ")),
    `Draws beyond a limit, out of ${inThousands(draws.length)}: ${limitsIn(result).map((limit, i) => `${counts[i]} ${limit}`).join(", ")}.`,
    ...sayAssumed(allAssumed(network, assumptions, true), hasTimes(result) ? whatIsAssumed([network]) : ASSUMED),
    ...(inFull === undefined ? [] : ["", "The typical draw in full:", ...everythingIn(typical.network, inFull, show)]),
  ].join("\n");
}

/** Without what the summary already says above. */
function everythingIn(network: Network, result: PowerFlowResult | TimeSeriesResult, show: readonly string[]): string[] {
  if (!isOverTime(result)) {
    return result.converged ? [...whatStandsOut(network, result, true), ...showResults(network, result, show)] : [summarize(network, result)];
  }
  if (result.hours === 0) return [summarizeTimeSeries(result)];
  const failures = result.hoursWithoutSolution > 0 ? problemsIn(result).slice(0, 1) : [];
  return [...failures, ...whatStandsOutOverTime(result, show), ...showResultsOverTime(result, show)];
}

/** Compares variants of a grid with unknown phases, for an AI model or a log. They need the same limits. */
export function summarizeVariantsOnPhases(variants: readonly VariantOnPhases[], options: SummaryOptions = {}): string {
  const usual = isOverTime(variants[0].result)
    ? compareOverTime(variants as VariantOverTime[], options)
    : compareVariants(variants as Variant[], options);
  const drawn = variants.flatMap((variant) => variant.drawn ?? []);
  if (drawn.length === 0) return inOneText(usual);
  const tables = [...compareDraws(variants, drawn), "", "A typical draw in full, the same one in every variant:", ...usual.tables];
  return inOneText({ ...usual, tables });
}

function compareDraws(variants: readonly VariantOnPhases[], drawn: readonly UnknownPhasesResult[]): string[] {
  const [limits] = drawn.map(limitsIn);
  const lists = listsIn(drawn);
  const rows = ALL_ROWS.filter((row) => row !== "typical");
  const [first, ...others] = rows.slice(0, Math.max(1, Math.floor(MOST_ROWS / variants.length)));
  const about = variants.map(({ name, drawn: own, result }) => {
    if (own) return { name, texts: [[howOften(own), ...failuresIn(own)].join(" ")] };
    const some = isOverTime(result) && result.every > 1 ? `, from one step in ${result.every}` : "";
    return { name, texts: [`All phases are known, so there is only a row in the first table${some}.`] };
  });
  return [
    ...sayWho("", about, variants.length),
    "Equipment with the same name gets the same phase in the same draw of every variant, so all differences come from the " +
      `changes. These are the worst values ${anywhere(drawn.find(({ evenly }) => evenly.converged) ?? drawn[0])}.`,
    "",
    `${inCapitals(ROWS[first])}:`,
    ["variant", ...COLUMNS, ...limits.map((limit) => `draws ${limit}`)].join(" | "),
    ...variants.map((variant) => {
      const { name, drawn: own, result } = variant;
      const network = isOverTime(result) ? result.network : (variant as Variant).network;
      const worst = own?.[first] ?? (isOverTime(result) ? worstOverTime(result) : worstNow(network, result));
      return [name, ...cellsOf(network, worst), ...(own?.evenly.converged ? sharesIn(own) : limits.map(() => "-"))].join(" | ");
    }),
    ...others.flatMap((row) => [
      "",
      `${inCapitals(textOf(row, lists))}:`,
      ["variant", ...COLUMNS].join(" | "),
      ...variants.flatMap(({ name, drawn: own }) => (own ? [[name, ...cellsOf(own.network, own[row], false)].join(" | ")] : [])),
    ]),
  ];
}

/** Such as "The phases of 29 loads and 57 static generators are unknown, so they were drawn by chance 100 times." */
function howOften({ network, draws, evenly }: UnknownPhasesResult): string {
  if (!evenly.converged) return "Even if everything is spread evenly, there is no solution, so the unknown phases were not drawn.";
  const unknown = onUnknownPhases(network);
  const kinds = ON_PHASES.flatMap((list) => countOf(list, unknown.filter((each) => each.list === list).length));
  const [are, they] = unknown.length === 1 ? ["The phase", "is unknown, so it was"] : ["The phases", "are unknown, so they were"];
  return `${are} of ${listed(kinds)} ${they} drawn by chance ${inThousands(draws.length)} times.`;
}

function failuresIn(result: UnknownPhasesResult): string[] {
  const { draws, drawsWithoutSolution: count, evenly } = result;
  if (count === 0 || !evenly.converged) return [];
  const many = `${hasTimes(result) ? " at some moment" : ""} in ${inThousands(count)} of ${inThousands(draws.length)} draws`;
  return [`No solution${many}, because the grid cannot carry so much on one phase. They count as the worst draws.`];
}

/** In the same order as the counts. */
const limitsIn = ({ limits: { loadingPercent, vmLowerPu, vmUpperPu, unbalancePercent } }: UnknownPhasesResult): string[] =>
  [`below ${vmLowerPu} pu`, `above ${vmUpperPu} pu`, `above ${loadingPercent}% loading`, `more than ${unbalancePercent}% uneven`];
const countsIn = ({ drawsBelow, drawsAbove, drawsOverloaded, drawsUnbalanced }: UnknownPhasesResult): string[] =>
  [drawsBelow, drawsAbove, drawsOverloaded, drawsUnbalanced].map(inThousands);
/** The same for a table, such as "17 of 1,000". A model took the 17 alone for 17%. */
const sharesIn = (result: UnknownPhasesResult): string[] =>
  countsIn(result).map((count) => (count === "0" ? count : `${count} of ${inThousands(result.draws.length)}`));
const inThousands = (count: number): string => count.toLocaleString("en-US");

/** One cell for each of the columns, with or without the place. Over time, it also says when, or models make that up. */
function cellsOf(network: Network, worst: WorstValues, hasPlaces = true): string[] {
  const { converged, lowestVoltage, highestVoltage, busiestLine, busiestTransformer, highestUnbalance } = worst;
  if (!converged) return COLUMNS.map((_, i) => (i === 0 ? "no solution" : "-"));
  const at = (place: string, found: WorstValue, isHeld = false): string => {
    const { phase, time } = found;
    if (!hasPlaces) return "";
    if (time === undefined) return ` ${place}${phase === "neutral" ? " in the neutral" : onPhase(phase)}`;
    return ` ${place}${inBrackets(found)}${isHeld ? "" : ` ${on({ time })}`}`;
  };
  // What an external grid or a generator holds is the same all the time, so no moment stands out.
  const held = [...network.externalGrids, ...network.generators].map(({ vmPu }) => vmPu);
  const voltage = (found: WorstValue<BusId> | undefined): string => {
    if (found === undefined) return "-";
    const { value, id } = found;
    const isHeld = held.some((vmPu) => Math.abs(vmPu - value) < SAME_PU);
    return `${value.toFixed(4)} (${inVolts(value, network.buses.get(id).vnKv, true)})${at(busName(network, id), found, isHeld)}`;
  };
  const loading = (found: WorstValue | undefined, list: "lines" | "transformers" | "threeWindingTransformers"): string => {
    if (found === undefined) return "unknown";
    return `${found.value.toFixed(1)}${at(loadedName(network, { list, item: network[list].get(found.id as never) }), found)}`;
  };
  return [
    voltage(lowestVoltage), voltage(highestVoltage), loading(busiestLine, "lines"),
    loading(busiestTransformer, busiestTransformer?.list ?? "transformers"),
    // An even spread is only uneven by rounding.
    highestUnbalance === undefined || highestUnbalance.value < 1e-6
      ? "0"
      : `${unevenness(highestUnbalance.value)}${at(busName(network, highestUnbalance.id), highestUnbalance)}`,
  ];
}
