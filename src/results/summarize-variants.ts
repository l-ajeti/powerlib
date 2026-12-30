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

/** Tables with more numbers than this only come on request. */
const MOST_UNASKED = 60;
/** A table on request has about this many numbers, but at least a few columns. */
const MOST_NUMBERS = 200;
const FEWEST_COLUMNS = 10;
const MOST_NOTES = 3;

/** Compares variants of a grid in a few tables, for an AI model or a log. */
export function summarizeVariants(variants: readonly Variant[], options: SummaryOptions = {}): string {
  const solved = variants.flatMap(({ name, network, result }) => {
    return result.converged ? [{ name, network, values: valuesOf(network, result) }] : [];
  });
  const wanted = options.show ?? [];
  const known = new Set<string>();
  const tables = (Object.keys(TITLES) as Array<keyof typeof TITLES>).flatMap((kind) => {
    /** How much each name matters in the variant where it matters most. */
    const weights = new Map<string, number>();
    for (const { values } of solved) {
      for (const [name, { weight }] of values[kind].cells) weights.set(name, Math.max(weight, weights.get(name) ?? 0));
    }
    const names = [...weights.keys()];
    for (const name of [kind, ...names]) known.add(name);
    const textOf = ({ network, values }: (typeof solved)[number], name: string): string | undefined =>
      values[kind].cells.get(name)?.text ?? (kind === "tapChangers" ? fixedTap(network, name) : undefined);
    // Taps are only worth a table if some of them end at different positions.
    const positionsOf = (name: string) => new Set(solved.flatMap((variant) => textOf(variant, name) ?? []));
    const isNews = kind !== "tapChangers" || names.some((name) => positionsOf(name).size > 1);
    const isShort = isNews && names.length <= SHORT_TABLE && names.length * solved.length <= MOST_UNASKED;
    const asked = names.filter((name) => wanted.includes(name));
    const most = Math.max(FEWEST_COLUMNS, Math.floor(MOST_NUMBERS / solved.length));
    const note = [""];
    let columns = asked;
    if (isShort || (isWanted(kind, wanted, names.length) && names.length <= most)) columns = names;
    else if (isWanted(kind, wanted, names.length)) {
      const others = names.filter((name) => !asked.includes(name)).sort((a, b) => weights.get(b)! - weights.get(a)!);
      columns = [...asked, ...others.slice(0, most)];
      const what = kind.replace("threeW", "three-w").replace("gT", "g t");
      note.push(`The ${most} of ${names.length} ${what} ${solved[0].values[kind].order} in any variant. Ask for others by name.`);
    }
    if (columns.length === 0) return [];
    const rows = solved.map((variant) => [variant.name, ...columns.map((column) => textOf(variant, column) ?? "-")]);
    return [...note, ...[[TITLES[kind], ...columns], ...rows].map((cells) => cells.join(" | "))];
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
  tapChangers: "tap position",
};

/** The one value of a table that gets compared, for each name in it. */
interface Values {
  readonly order: string;
  readonly cells: ReadonlyMap<string, { readonly text: string; readonly weight: number }>;
}

function valuesOf(network: Network, result: ConvergedPowerFlow): Record<keyof typeof TITLES, Values> {
  const { sources, ...others } = tablesOf(network, result);
  const values = ({ order, rows }: typeof sources, textOf: (cells: readonly string[]) => string): Values => {
    return { order, cells: new Map(rows.map(({ cells, weight }) => [cells[0], { text: textOf(cells), weight }])) };
  };
  const second = (table: typeof sources): Values => values(table, ([, value]) => value);
  return {
    buses: second(others.buses),
    lines: second(others.lines),
    transformers: second(others.transformers),
    threeWindingTransformers: second(others.threeWindingTransformers),
    sources: values(sources, ([, p, q, limit]) => `${p} / ${q}${limit ? ` ${limit}` : ""}`),
    tapChangers: second(others.tapChangers),
  };
}

/** Where the taps stay if they do not move by themselves in this variant. */
function fixedTap(network: Network, name: string): string | undefined {
  const items = [...network.transformers, ...network.threeWindingTransformers];
  const tapPos = items.find((item) => item.name === name && item.inService)?.tapPos;
  return tapPos === undefined ? undefined : String(tapPos);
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
