import { shortList } from "../checks/findings.ts";
import { busName } from "../network/describe.ts";
import type { Network } from "../network/network.ts";
import type { Outage, Outages } from "../outages.ts";
import type { ConvergedPowerFlow } from "./result-types.ts";
import { loadedName, loadingsOf, number, summarize, type SummaryOptions, whyUnknown } from "./summarize.ts";
import { summarizeVariants, type Variant } from "./summarize-variants.ts";

export interface OutageSummaryOptions extends SummaryOptions {
  /** How many outages to show in detail. Default 20. */
  most?: number | undefined;
}

const PROBLEMS = ["no solution", "buses without supply", "voltage outside 0.9 to 1.1 pu", "loading above 100%"] as const;
type Problem = (typeof PROBLEMS)[number];
/** How many outages to name for each problem. */
const MOST_NAMES = 20;

/** How far a voltage is outside 0.9 to 1.1 pu. */
const beyond = (vmPu: number): number => Math.max(0, 0.9 - vmPu, vmPu - 1.1);
/** What is beyond a limit without any outage only counts after one if it gets worse by this much. */
const WORSE_PU = 0.01;
const WORSE_PERCENT = 5;

/**
 * Says which outages cause which problems, and shows the worst ones next to the grid without an outage.
 *
 * It takes them straight from runOutages. They are calculated one after the other then, and only the worst ones stay in
 * memory.
 */
export function summarizeOutages(
  outages: Iterable<Outage> & Partial<Pick<Outages, "size" | "unfinished">>,
  { network, result }: Pick<Variant, "network" | "result">,
  { most = 20, ...options }: OutageSummaryOptions = {},
): string {
  if (!result.converged) {
    return `${summarize(network, result)}\nThat is the grid without any outage, so there is nothing to compare outages with.`;
  }
  const already = countProblems(network, result);
  const rankings = new Map(PROBLEMS.map((problem) => [problem, new Ranking(most)]));
  const harmless = new Ranking(most);
  let count = 0;
  let bad = 0;
  for (const outage of outages) {
    const { problems, closest } = compare(outage, result);
    // The table shows the lowest and highest values. If they were beyond the limits before, others are the news.
    const news = problems.filter(({ kind }) => already.has(kind)).map(({ text }) => text);
    const shown = news.length === 0 ? outage : { ...outage, notes: [...outage.notes, news.join("; ")] };
    for (const { kind, severity } of problems) rankings.get(kind)!.add(shown, severity);
    if (problems.length > 0) bad++;
    else if (bad < most) harmless.add(shown, closest);
    count++;
  }

  // First the worst outage for each problem, then the second worst for each, and so on.
  const rows = new Set<Variant>();
  const lists = [...rankings.values()].map(({ worst }) => worst);
  for (let i = 0; i < most; i++) for (const list of lists) if (i < list.length) rows.add(list[i].outage);
  for (const { outage } of harmless.worst) rows.add(outage);

  const known = loadingsOf(network, result).length;
  const why = whyUnknown(network, known);
  const lines: string[] = [];
  const unfinished = (outages.unfinished ?? []).map(({ name }) => name);
  const reached = count + unfinished.length;
  const total = outages.size ?? reached;
  if (reached < total) {
    lines.push(`There was only time for ${reached} of ${total} outages, those of what carries the most power.`);
  }
  if (already.size > 0) {
    const names = [...already].map(([problem, items]) => `${problem} (${items})`);
    lines.push(`Even without an outage: ${names.join(", ")}. This only counts below where an outage makes it worse.`);
  }
  if (bad + unfinished.length > 0) {
    lines.push(`Problems after ${bad + unfinished.length} of ${reached} outages, the worst first:`);
    const groups = [...rankings].map(([problem, { names }]): [string, string[]] => [problem, names]);
    groups.splice(1, 0, ["no solution found, but there was no time for a full search", unfinished]);
    for (const [problem, names] of groups) {
      if (names.length > 0) lines.push(`- ${problem} (${names.length}): ${shortList(names, MOST_NAMES)}`);
    }
  } else if (already.size > 0) lines.push(`No outage adds a problem or makes one worse (${count} calculated).`);
  else {
    const loading = known === 0 ? "" : ", and no loading is above 100%";
    lines.push(`No problem after any outage (${count} calculated): all voltages are within 0.9 to 1.1 pu${loading}.`);
  }
  return [
    ...lines,
    ...(why === undefined ? [] : [`Loading: unknown${why}.`]),
    ...(count > most ? [`The table has the ${most} ${bad > 0 ? "worst, taking turns between the problems" : "closest to a limit"}.`] : []),
    "",
    summarizeVariants([{ name: "0", notes: [], network, result }, ...[...rows].slice(0, most)], options),
  ].join("\n");
}

/** The outages with one kind of problem, the worst first. */
class Ranking {
  readonly #most: number;
  readonly #all: Array<{ name: string; severity: number }> = [];
  /** The first few, with everything that is known about them. */
  worst: Array<{ outage: Variant; severity: number }> = [];

  constructor(most: number) {
    this.#most = most;
  }

  add(outage: Variant, severity: number): void {
    this.#all.push({ name: outage.name, severity });
    this.worst = [...this.worst, { outage, severity }].sort((a, b) => b.severity - a.severity).slice(0, this.#most);
  }

  get names(): string[] {
    return this.#all.sort((a, b) => b.severity - a.severity).map(({ name }) => name);
  }
}

/** Everything that is beyond a limit in this grid. */
function countProblems(network: Network, result: ConvergedPowerFlow): Map<Problem, number> {
  const without = result.buses.filter(({ id, energised }) => !energised && network.buses.get(id).inService);
  const outside = result.buses.filter(({ energised, vmPu }) => energised && beyond(vmPu) > 0);
  const over = loadingsOf(network, result).filter(({ loading }) => loading > 100);
  const counts: Array<[Problem, number]> = [
    ["buses without supply", without.length], ["voltage outside 0.9 to 1.1 pu", outside.length],
    ["loading above 100%", over.length],
  ];
  return new Map(counts.filter(([, count]) => count > 0));
}

interface Found {
  readonly kind: Problem;
  /** Only comparable for the same kind. */
  readonly severity: number;
  readonly text: string;
}

/** What goes wrong in an outage, but not without it, and how close it comes to a limit. */
function compare({ network, result }: Variant, before: ConvergedPowerFlow): { problems: Found[]; closest: number } {
  if (!result.converged) return { problems: [{ kind: "no solution", severity: -result.carriesPercent, text: "" }], closest: 0 };

  const cutOff = result.buses.filter(({ id, energised }) => !energised && before.buses[id].energised);
  const outside = result.buses.filter(({ id, energised, vmPu }) => {
    const earlier = beyond(before.buses[id].vmPu);
    return energised && beyond(vmPu) > (earlier > 0 ? earlier + WORSE_PU : 0);
  });
  const loadings = loadingsOf(network, result);
  const over = loadings.filter(({ list, item, loading }) => {
    const earlier = before[list][item.id].loadingPercent!;
    return loading > (earlier > 100 ? earlier + WORSE_PERCENT : 100);
  });

  const problems: Found[] = [];
  if (cutOff.length > 0) {
    const lostMw = result.totals.unsuppliedLoadMw - before.totals.unsuppliedLoadMw;
    const text = `${cutOff.length} more ${cutOff.length === 1 ? "bus" : "buses"} without supply (${number(lostMw)} MW of load)`;
    problems.push({ kind: "buses without supply", severity: lostMw, text });
  }
  if (outside.length > 0) {
    const { id, vmPu } = outside.reduce((worst, bus) => (beyond(bus.vmPu) > beyond(worst.vmPu) ? bus : worst));
    const others = outside.length === 1 ? "" : ` and ${outside.length - 1} more like that`;
    const text = `${vmPu.toFixed(4)} pu at ${busName(network, id)} (before ${before.buses[id].vmPu.toFixed(4)})${others}`;
    problems.push({ kind: "voltage outside 0.9 to 1.1 pu", severity: beyond(vmPu), text });
  }
  if (over.length > 0) {
    const most = over.reduce((worst, one) => (one.loading > worst.loading ? one : worst));
    const { list, item, loading } = most;
    const others = over.length === 1 ? "" : ` and ${over.length - 1} more like that`;
    const earlier = before[list][item.id].loadingPercent!.toFixed(1);
    const text = `${loading.toFixed(1)}% in ${loadedName(network, most)} (before ${earlier}%)${others}`;
    problems.push({ kind: "loading above 100%", severity: loading, text });
  }
  const closest =
    loadings.length > 0
      ? loadings.reduce((highest, { loading }) => Math.max(highest, loading), 0)
      : result.buses.reduce((furthest, { energised, vmPu }) => (energised ? Math.max(furthest, Math.abs(vmPu - 1)) : furthest), 0);
  return { problems, closest };
}
