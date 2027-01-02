import { short, shortList } from "../checks/findings.ts";
import { NO_SUPPLY } from "../checks/check-supply.ts";
import { realChanges } from "../network/change-grid.ts";
import { busName } from "../network/describe.ts";
import { closestNames } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { onPhase, sortedVoltages, type VoltageAt } from "./busiest-phase.ts";
import type { ConvergedPowerFlow, PowerFlowResult } from "./result-types.ts";
import {
  allAssumed, ASSUMED, CHECK, heldBackIn, inCapitals, inVolts, isOnPhases, isWanted, loadedName, loadingsOf, number, SHORT_TABLE,
  type SummaryOptions, type Table, tablesOf,
} from "./summarize.ts";

/** One of several versions of a grid. */
export interface Variant {
  /** Starts every row about it, so it should be short. */
  readonly name: string;
  /** What is different in it, such as the notes from changeGrid. Empty if nothing is. */
  readonly notes: readonly string[];
  readonly network: Network;
  readonly result: PowerFlowResult;
}

export const CHECK_FIRST = inCapitals(CHECK);
/** Tables with more numbers than this only come on request. */
const MOST_UNASKED = 60;
/** A table on request has about this many numbers, but at least a few columns. */
const MOST_NUMBERS = 200;
const FEWEST_COLUMNS = 10;
const MOST_NOTES = 3;

/** What there is to say about several variants, line by line. */
export interface Comparison {
  readonly warnings: readonly string[];
  readonly tables: readonly string[];
  readonly assumed: readonly string[];
}
export const inOneText = ({ warnings, tables, assumed }: Comparison): string =>
  [...warnings, ...tables, "", ...assumed].join("\n").trimEnd();

/** Compares variants of a grid in a few tables, for an AI model or a log. */
export const summarizeVariants = (variants: readonly Variant[], options: SummaryOptions = {}): string =>
  inOneText(compareVariants(variants, options));

export function compareVariants(variants: readonly Variant[], options: SummaryOptions): Comparison {
  const hasPhases = variants.some(({ result }) => result.converged && isOnPhases(result));
  const hasLimits = variants.some(({ result }) => result.converged && heldBackIn(result) !== undefined);
  const solved = variants.flatMap(({ name, network, result }) => {
    return result.converged ? [{ name, values: valuesOf(network, result, hasPhases) }] : [];
  });
  const warnings = variants.map(({ name, result }) => {
    // The table itself says which buses have no supply.
    const isSaid = (warning: string): boolean =>
      warning.includes(NO_SUPPLY) || (!result.converged && result.reason.includes(warning));
    return { name, texts: result.warnings.filter((warning) => !isSaid(warning)) };
  });
  const assumed = variants.map(({ name, network, result }) => (
    { name, texts: result.converged ? allAssumed(network, result.assumptions, hasPhases) : [] }
  ));
  return {
    warnings: sayWho(CHECK_FIRST, warnings, variants.length),
    tables: [
      `variant | what is different | voltage pu | highest loading % | losses MW${hasLimits ? " | held back by limits on feed-in MW" : ""}`,
      ...variants.map((variant) => overview(variant, hasPhases, hasLimits)),
      // Taps are only worth a table if some of them end at different positions.
      ...sideBySide(solved, options.show ?? [], { ifDifferent: ["tapChangers"] }),
    ],
    assumed: sayWho(ASSUMED, assumed, variants.length),
  };
}

/** A table of one variant. Next to other variants, there is only room for one value from each row. */
export interface Compared extends Table {
  readonly textOf: (cells: readonly string[]) => string;
  /** What to say about a name that only has a row in other variants. */
  readonly otherwise?: ((name: string) => string | undefined) | undefined;
}

interface WhenToShow {
  /** Tables that only come if somebody asks for them. */
  readonly onRequest?: readonly string[];
  /** Tables that only come unasked if their values differ. */
  readonly ifDifferent?: readonly string[];
}

/** Turns the tables of all variants around: each variant gets a row, and each name a column. */
export function sideBySide<Kind extends string>(
  variants: ReadonlyArray<{ readonly name: string; readonly values: Readonly<Record<Kind, Compared>> }>, wanted: readonly string[],
  { onRequest = [], ifDifferent = [] }: WhenToShow = {},
): string[] {
  if (variants.length === 0) return [];
  const known = new Set<string>();
  const tables = (Object.keys(variants[0].values) as Kind[]).flatMap((kind) => {
    /** How much each name matters in the variant where it matters most. */
    const weights = new Map<string, number>();
    const cells = variants.map(({ values }) => {
      const { rows, textOf } = values[kind];
      for (const { cells: [name], weight } of rows) weights.set(name, Math.max(weight, weights.get(name) ?? 0));
      return new Map(rows.map((row) => [row.cells[0], textOf(row.cells)]));
    });
    const names = [...weights.keys()];
    for (const name of [kind, ...names]) known.add(name);
    const textIn = (variant: number, name: string): string | undefined =>
      cells[variant].get(name) ?? variants[variant].values[kind].otherwise?.(name);
    const isDifferent = (name: string): boolean => new Set(variants.flatMap((_, i) => textIn(i, name) ?? [])).size > 1;
    const isNews = !onRequest.includes(kind) && (!ifDifferent.includes(kind) || names.some(isDifferent));
    const isShort = isNews && names.length <= SHORT_TABLE && names.length * variants.length <= MOST_UNASKED;
    const asked = names.filter((name) => wanted.includes(name));
    const most = Math.max(FEWEST_COLUMNS, Math.floor(MOST_NUMBERS / variants.length));
    const { title, order } = variants[0].values[kind];
    const note = [""];
    let columns = asked;
    if (isShort || (isWanted(kind, wanted, names.length) && names.length <= most)) columns = names;
    else if (isWanted(kind, wanted, names.length)) {
      const others = names.filter((name) => !asked.includes(name)).sort((a, b) => weights.get(b)! - weights.get(a)!);
      columns = [...asked, ...others.slice(0, most)];
      const what = kind.replace("threeW", "three-w").replace("gT", "g t");
      note.push(`The ${most} of ${names.length} ${what} ${order} in any variant. Ask for others by name.`);
    }
    if (columns.length === 0) return [];
    const rows = variants.map(({ name }, i) => [name, ...columns.map((column) => textIn(i, column) ?? "-")]);
    return [...note, ...[[title, ...columns], ...rows].map((row) => row.join(" | "))];
  });
  const unknown = wanted.filter((name) => !known.has(name));
  return [...tables, ...unknown.map((name) => `There are no results for "${name}".${closestNames(name, [...known])}`)];
}

/** What gets compared of each table. If any variant has different phases, it is the voltage of each, and the neutral counts too. */
function valuesOf(
  network: Network, result: ConvergedPowerFlow, hasPhases: boolean,
): Record<keyof ReturnType<typeof tablesOf>, Compared> {
  const { buses, lines, transformers, threeWindingTransformers, sources, tapChangers } = tablesOf(network, result);
  const textOf = ([, value]: readonly string[]): string => value;
  /** "0.9127 / 0.9974 / 1.0166", or a single value if all are the same. */
  const ofEachPhase = ([, ...cells]: readonly string[]): string => {
    const voltages = cells.slice(0, 3);
    return voltages.some((voltage) => voltage !== voltages[0]) ? voltages.join(" / ") : voltages[0];
  };
  const withNeutral = ([, loading, , neutralKa]: readonly string[]): string =>
    neutralKa === undefined ? loading : `${loading} (${short(1000 * Number(neutralKa))} A)`;
  const onPhases = isOnPhases(result);
  return {
    buses: { ...buses, title: `voltage pu${hasPhases ? " on L1 / L2 / L3" : ""}`, textOf: onPhases ? ofEachPhase : textOf },
    lines: {
      ...lines, title: `line loading %${hasPhases ? " (current in the neutral)" : ""}`, textOf: onPhases ? withNeutral : textOf,
    },
    transformers: { ...transformers, title: "transformer loading %", textOf },
    threeWindingTransformers: { ...threeWindingTransformers, title: "three-winding transformer loading %", textOf },
    sources: { ...sources, title: "supplies MW / Mvar", textOf: ([, p, q, limit]) => `${p} / ${q}${limit ? ` ${limit}` : ""}` },
    tapChangers: { ...tapChangers, title: "tap position", textOf, otherwise: (name) => fixedTap(network, name) },
  };
}

/** Where the taps stay if they do not move by themselves in this variant. */
function fixedTap(network: Network, name: string): string | undefined {
  const items = [...network.transformers, ...network.threeWindingTransformers];
  const tapPos = items.find((item) => item.name === name && item.inService)?.tapPos;
  return tapPos === undefined ? undefined : String(tapPos);
}

function overview({ name, notes, network, result }: Variant, hasPhases: boolean, hasLimits: boolean): string {
  const start = [name, whatIsDifferent(notes)];
  if (!result.converged) return [...start, `no solution. ${result.reason}`].join(" | ");
  const cells = [voltageCell(network, result, hasPhases), loadingCell(network, result), number(result.totals.lossesMw)];
  return [...start, ...cells, ...(hasLimits ? [number(heldBackIn(result) ?? 0)] : [])].join(" | ");
}

/** The first few changes, or "nothing". */
export function whatIsDifferent(notes: readonly string[]): string {
  const plain = realChanges(notes).map((note) => note.replace(/\.$/, ""));
  if (plain.length === 0) plain.push("nothing");
  const inFull = plain.length > MOST_NOTES ? plain.slice(0, MOST_NOTES - 1) : plain;
  const left = plain.length - inFull.length;
  return [...inFull, ...(left > 0 ? [`${left} more changes`] : [])].join("; ");
}

/**
 * "0.8712 Village to 1.0200 Station and 3 more outside 0.9 to 1.1, none at Mill (0.05 MW of load cut off)". If any variant has
 * different phases, "0.8712 (200 V) Village on L1", because that is against the neutral.
 */
function voltageCell(network: Network, { buses, totals }: ConvergedPowerFlow, hasPhases: boolean): string {
  const voltages = sortedVoltages(buses);
  const [lowest, highest] = [voltages[0], voltages[voltages.length - 1]];
  const without = buses.filter(({ id, energised }) => !energised && network.buses.get(id).inService);
  const volts = ({ id, vmPu }: VoltageAt): string => (hasPhases ? ` (${inVolts(vmPu, network.buses.get(id).vnKv, true)})` : "");
  const at = (voltage: VoltageAt): string =>
    `${voltage.vmPu.toFixed(4)}${volts(voltage)} ${busName(network, voltage.id)}${onPhase(voltage.phase)}`;
  const range = voltages.length === 0 ? "" : `${at(lowest)} to ${at(highest)}`;
  const beyond = new Set(voltages.filter(({ vmPu }) => vmPu < 0.9 || vmPu > 1.1).map(({ id }) => id));
  const more = [...beyond].filter((id) => id !== lowest.id && id !== highest.id).length;
  const outside = more === 0 ? "" : ` and ${more} more outside 0.9 to 1.1`;
  const cutOff = totals.unsuppliedLoadMw > 0 ? ` (${number(totals.unsuppliedLoadMw)} MW of load cut off)` : "";
  const gap = without.length === 0 ? "" : `, none at ${shortList(without.map(({ id }) => busName(network, id)))}${cutOff}`;
  return `${range}${outside}${gap}`;
}

/** '132.1 Line "Main cable" and 2 more above 100' */
function loadingCell(network: Network, result: ConvergedPowerFlow): string {
  const loadings = loadingsOf(network, result);
  if (loadings.length === 0) return "unknown";
  const highest = loadings.reduce((most, one) => (one.loading > most.loading ? one : most));
  const over = loadings.filter(({ loading }) => loading > 100).length;
  const more = over > 1 ? ` and ${over - 1} more above 100` : "";
  return `${highest.loading.toFixed(1)} ${loadedName(network, highest)}${highest.where}${more}`;
}

/** Lists every text once, with the names of the variants it is about. Without a heading, it is no list. */
export function sayWho(
  heading: string, variants: ReadonlyArray<{ readonly name: string; readonly texts: readonly string[] }>, count: number,
): string[] {
  const about = new Map<string, string[]>();
  for (const { name, texts } of variants) for (const text of texts) about.set(text, [...(about.get(text) ?? []), name]);
  if (about.size === 0) return [];
  const whose = (names: readonly string[]): string => (names.length === count ? "All variants" : `Variant ${shortList(names)}`);
  const lines = [...about].map(([text, names]) => `${whose(names)}: ${text}`);
  return heading === "" ? [...lines, ""] : [heading, ...lines.map((line) => `- ${line}`), ""];
}
