import { shortList } from "../checks/findings.ts";
import { NO_SUPPLY } from "../checks/check-supply.ts";
import { realChanges } from "../network/change-grid.ts";
import { busName } from "../network/describe.ts";
import { closestNames } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { ConvergedPowerFlow, PowerFlowResult } from "./result-types.ts";
import { isWanted, loadedName, loadingsOf, number, SHORT_TABLE, type SummaryOptions, tablesOf } from "./summarize.ts";

/** One of several versions of a grid. */
export interface Variant {
  /** Starts every row about it, so it should be short. */
  readonly name: string;
  /** What is different in it, such as the notes from changeGrid. Empty if nothing is. */
  readonly notes: readonly string[];
  readonly network: Network;
  readonly result: PowerFlowResult;
}

/** Longer tables are not shown, even on request. */
const MOST_NUMBERS = 1000;
const MOST_NOTES = 3;

/** Compares variants of a grid in a few tables, for an AI model or a log. */
export function summarizeVariants(variants: readonly Variant[], options: SummaryOptions = {}): string {
  const solved = variants.flatMap(({ name, network, result }) => {
    return result.converged ? [{ name, values: valuesOf(network, result) }] : [];
  });
  const wanted = options.show ?? [];
  const known = new Set<string>();
  const tables = (Object.keys(TITLES) as Array<keyof typeof TITLES>).flatMap((kind) => {
    const names = [...new Set(solved.flatMap(({ values }) => [...values[kind].keys()]))];
    for (const name of [kind, ...names]) known.add(name);
    const inFull = names.length <= SHORT_TABLE || isWanted(kind, wanted, names.length);
    const tooLong = names.length * solved.length > MOST_NUMBERS;
    const columns = inFull && !tooLong ? names : names.filter((name) => wanted.includes(name));
    const note = inFull && tooLong ? ["", `All ${names.length} ${kind} would be too much. Ask for some by name.`] : [];
    if (columns.length === 0) return note;
    const rows = solved.map(({ name, values }) => [name, ...columns.map((column) => values[kind].get(column) ?? "-")]);
    return [...note, "", ...[[TITLES[kind], ...columns], ...rows].map((cells) => cells.join(" | "))];
  });
  const unknown = solved.length === 0 ? [] : wanted.filter((name) => !known.has(name));
  return [
    ...warningsOf(variants),
    "variant | what is different | voltage pu | highest loading % | losses MW",
    ...variants.map(overview),
    ...tables,
    ...unknown.map((name) => `There are no results for "${name}".${closestNames(name, [...known])}`),
  ].join("\n");
}

const TITLES = {
  buses: "voltage pu",
  lines: "line loading %",
  transformers: "transformer loading %",
  threeWindingTransformers: "three-winding transformer loading %",
  sources: "supplies MW / Mvar",
};

function valuesOf(network: Network, result: ConvergedPowerFlow): Record<keyof typeof TITLES, Map<string, string>> {
  const { buses, lines, transformers, threeWindingTransformers, sources } = tablesOf(network, result);
  const second = ({ rows }: typeof buses) => new Map(rows.map(({ cells: [name, value] }) => [name, value]));
  return {
    buses: second(buses),
    lines: second(lines),
    transformers: second(transformers),
    threeWindingTransformers: second(threeWindingTransformers),
    sources: new Map(sources.rows.map(({ cells: [name, p, q, limit] }) => [name, `${p} / ${q}${limit ? ` ${limit}` : ""}`])),
  };
}

function overview({ name, notes, network, result }: Variant): string {
  const plain = realChanges(notes).map((note) => note.replace(/\.$/, ""));
  if (plain.length === 0) plain.push("nothing");
  const inFull = plain.length > MOST_NOTES ? plain.slice(0, MOST_NOTES - 1) : plain;
  const left = plain.length - inFull.length;
  const start = [name, [...inFull, ...(left > 0 ? [`${left} more changes`] : [])].join("; ")];
  if (!result.converged) return [...start, `no solution. ${result.reason}`].join(" | ");
  return [...start, voltageCell(network, result), loadingCell(network, result), number(result.totals.lossesMw)].join(" | ");
}

/** "0.8712 Village to 1.0200 Station and 3 more outside 0.9 to 1.1, none at Mill (0.05 MW of load cut off)" */
function voltageCell(network: Network, { buses, totals }: ConvergedPowerFlow): string {
  const supplied = buses.filter(({ energised }) => energised).sort((a, b) => a.vmPu - b.vmPu);
  const without = buses.filter(({ id, energised }) => !energised && network.buses.get(id).inService);
  const at = ({ id, vmPu }: (typeof supplied)[number]): string => `${vmPu.toFixed(4)} ${busName(network, id)}`;
  const range = supplied.length === 0 ? "" : `${at(supplied[0])} to ${at(supplied[supplied.length - 1])}`;
  const more = supplied.slice(1, -1).filter(({ vmPu }) => vmPu < 0.9 || vmPu > 1.1).length;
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
  return `${highest.loading.toFixed(1)} ${loadedName(network, highest)}${over > 1 ? ` and ${over - 1} more above 100` : ""}`;
}

/** Every warning once, with the variants it is about. The table itself says which buses have no supply. */
function warningsOf(variants: readonly Variant[]): string[] {
  const about = new Map<string, string[]>();
  for (const { name, result } of variants) {
    for (const warning of result.warnings) {
      if (warning.includes(NO_SUPPLY) || (!result.converged && result.reason.includes(warning))) continue;
      about.set(warning, [...(about.get(warning) ?? []), name]);
    }
  }
  if (about.size === 0) return [];
  const whose = (names: readonly string[]): string =>
    names.length === variants.length ? "All variants" : `Variant ${shortList(names)}`;
  return [
    "Check this before you trust the numbers:",
    ...[...about].map(([warning, names]) => `- ${whose(names)}: ${warning}`),
    "",
  ];
}
