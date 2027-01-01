import { shortList } from "../checks/findings.ts";
import { busName } from "../network/describe.ts";
import type { Network } from "../network/network.ts";
import type { Outage, Outages } from "../outages.ts";
import { automaticTaps } from "../tap-changers.ts";
import { highestOver, onPhase, type VoltageAt, voltagesAt } from "./busiest-phase.ts";
import type { BusResult, ConvergedPowerFlow } from "./result-types.ts";
import {
  allAssumed, isOnPhases, type Loaded, loadedName, loadingsOf, number, sayAssumed, summarize, type SummaryOptions, whyUnknown,
} from "./summarize.ts";
import { compareVariants, type Variant } from "./summarize-variants.ts";

export interface OutageSummaryOptions extends SummaryOptions {
  /** How many outages to show in the table. Default 10. */
  most?: number | undefined;
}

const TAPS_STAY = "Automatic tap changers stay where they were before the outage, because they need a while to react.";

const PROBLEMS = ["no solution", "buses without supply", "voltage outside 0.9 to 1.1 pu", "loading above 100%"] as const;
type Problem = (typeof PROBLEMS)[number];
/** How many outages to name for each problem. */
const MOST_NAMES = 15;

/** How far a voltage is outside 0.9 to 1.1 pu. */
const beyond = (vmPu: number): number => Math.max(0, 0.9 - vmPu, vmPu - 1.1);
/** The same for the worst phase of a bus. */
const beyondAt = (bus: BusResult): number => highestOver(bus, beyond);
const fromOne = (vmPu: number): number => Math.abs(vmPu - 1);
/** What is beyond a limit without any outage only counts after one if it gets worse by this much. */
const WORSE_PU = 0.01;
const WORSE_PERCENT = 5;

/**
 * Says which outages cause which problems and how bad they get, and shows the worst ones next to the grid without an
 * outage.
 *
 * It takes them straight from runOutages. They are calculated one after the other then, and only the worst ones stay in
 * memory.
 */
export function summarizeOutages(
  outages: Iterable<Outage> & Partial<Pick<Outages, "size" | "unfinished">>,
  { network, result }: Pick<Variant, "network" | "result">,
  { most = 10, ...options }: OutageSummaryOptions = {},
): string {
  if (!result.converged) {
    return `${summarize(network, result)}\nThat is the grid without any outage, so there is nothing to compare outages with.`;
  }
  const already = countProblems(network, result);
  const rankings = new Map(PROBLEMS.map((problem) => [problem, new Ranking(most)]));
  const harmless = new Ranking(most);
  const extremes = new Extremes();
  let count = 0;
  let bad = 0;
  for (const outage of outages) {
    const { problems, closest } = compare(outage, result, extremes);
    // The table shows the lowest and highest values. If they were beyond the limits before, others are the news.
    const news = problems.filter(({ kind }) => already.has(kind)).map(({ text }) => text);
    const shown = news.length === 0 ? outage : { ...outage, notes: [...outage.notes, news.join("; ")] };
    for (const { kind, severity, short } of problems) rankings.get(kind)!.add(shown, severity, short);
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
  const overall = extremes.inWords();
  if (bad + unfinished.length > 0) {
    lines.push(...overall, `Problems after ${bad + unfinished.length} of ${reached} outages. Each list starts with the worst:`);
    const groups = [...rankings].map(([problem, { names }]): [string, string[]] => [problem, names]);
    groups.splice(1, 0, ["no solution found, but there was no time for a full search", unfinished]);
    for (const [problem, names] of groups) {
      if (names.length > 0) lines.push(`- ${problem} (${names.length}): ${shortList(names, MOST_NAMES)}`);
    }
  } else if (already.size > 0) lines.push(`No outage adds a problem or makes one worse (${count} calculated).`, ...overall);
  else {
    const loading = known === 0 ? "" : ", and no loading is above 100%";
    lines.push(`No problem after any outage (${count} calculated): all voltages are within 0.9 to 1.1 pu${loading}.`, ...overall);
  }
  const { warnings, tables } = compareVariants([{ name: "0", notes: [], network, result }, ...[...rows].slice(0, most)], options);
  return [
    ...lines,
    ...(why === undefined ? [] : [`Loading: unknown${why}.`]),
    ...(automaticTaps(network).length === 0 ? [] : [TAPS_STAY]),
    ...(count > most ? [`The table has the ${most} ${bad > 0 ? "worst, taking turns between the problems" : "closest to a limit"}.`] : []),
    "",
    ...warnings, ...tables,
    ...sayAssumed(allAssumed(network, result.assumptions, isOnPhases(result))),
  ].join("\n");
}

/** The lowest and highest voltage and the highest loading over all outages, and where they are. */
class Extremes {
  readonly #found: { [which in "lowest" | "highest" | "loading"]?: { value: number; where: string } } = {};

  addVoltage({ id, vmPu, phase }: VoltageAt, network: Network, outage: string): void {
    const { lowest, highest } = this.#found;
    const where = (): string => `${busName(network, id)}${onPhase(phase)} (without ${outage})`;
    if (lowest === undefined || vmPu < lowest.value) this.#found.lowest = { value: vmPu, where: where() };
    if (highest === undefined || vmPu > highest.value) this.#found.highest = { value: vmPu, where: where() };
  }

  addLoading(loaded: Loaded, network: Network, outage: string): void {
    const { loading } = this.#found;
    if (loading !== undefined && loaded.loading <= loading.value) return;
    this.#found.loading = { value: loaded.loading, where: `${plainName(network, loaded)}${loaded.where} (without ${outage})` };
  }

  /** A line of text, or none if no outage has a solution. */
  inWords(): string[] {
    const { lowest, highest, loading } = this.#found;
    if (lowest === undefined || highest === undefined) return [];
    const pu = ({ value, where }: typeof lowest): string => `${value.toFixed(4)} pu at ${where}`;
    const most = loading === undefined ? "" : `, and highest loading ${loading.value.toFixed(1)}% in ${loading.where}`;
    return [`Over all outages: lowest voltage ${pu(lowest)}, highest ${pu(highest)}${most}.`];
  }
}

/** Without the kind of equipment, because lists of problems are long enough. */
const plainName = (network: Network, loaded: Loaded): string => loaded.item.name ?? loadedName(network, loaded);

/** The outages with one kind of problem, the worst first. */
class Ranking {
  readonly #most: number;
  readonly #all: Array<{ name: string; severity: number }> = [];
  /** The first few, with everything that is known about them. */
  worst: Array<{ outage: Variant; severity: number }> = [];

  constructor(most: number) {
    this.#most = most;
  }

  /** The detail goes behind the name of the outage, in brackets. */
  add(outage: Variant, severity: number, detail?: string): void {
    this.#all.push({ name: detail === undefined ? outage.name : `${outage.name} (${detail})`, severity });
    this.worst = [...this.worst, { outage, severity }].sort((a, b) => b.severity - a.severity).slice(0, this.#most);
  }

  get names(): string[] {
    return this.#all.sort((a, b) => b.severity - a.severity).map(({ name }) => name);
  }
}

/** Everything that is beyond a limit in this grid. */
function countProblems(network: Network, result: ConvergedPowerFlow): Map<Problem, number> {
  const without = result.buses.filter(({ id, energised }) => !energised && network.buses.get(id).inService);
  const outside = result.buses.filter((bus) => bus.energised && beyondAt(bus) > 0);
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
  readonly short: string;
  /** Also says how it was before. */
  readonly text: string;
}

/** What goes wrong in an outage, but not without it, and how close it comes to a limit. */
function compare({ name, network, result }: Variant, before: ConvergedPowerFlow, extremes: Extremes): { problems: Found[]; closest: number } {
  if (!result.converged) {
    const short = `the grid carries ${number(result.carriesPercent)}% of its load`;
    return { problems: [{ kind: "no solution", severity: -result.carriesPercent, short, text: "" }], closest: 0 };
  }

  const cutOff = result.buses.filter(({ id, energised }) => !energised && before.buses[id].energised);
  const outside = result.buses.filter((bus) => {
    if (!bus.energised) return false;
    const earlier = beyondAt(before.buses[bus.id]);
    return beyondAt(bus) > (earlier > 0 ? earlier + WORSE_PU : 0);
  });
  for (const bus of result.buses) if (bus.energised) for (const at of voltagesAt(bus)) extremes.addVoltage(at, network, name);
  const loadings = loadingsOf(network, result);
  for (const loaded of loadings) extremes.addLoading(loaded, network, name);
  const over = loadings.filter(({ list, item, loading }) => {
    const earlier = before[list][item.id].loadingPercent!;
    return loading > (earlier > 100 ? earlier + WORSE_PERCENT : 100);
  });

  const problems: Found[] = [];
  if (cutOff.length > 0) {
    const lostMw = result.totals.unsuppliedLoadMw - before.totals.unsuppliedLoadMw;
    const buses = cutOff.length === 1 ? "bus" : "buses";
    const text = `${cutOff.length} more ${buses} without supply (${number(lostMw)} MW of load)`;
    const short = `${cutOff.length} ${buses}${lostMw > 0 ? ` with ${number(lostMw)} MW of load` : ""}`;
    problems.push({ kind: "buses without supply", severity: lostMw, short, text });
  }
  if (outside.length > 0) {
    const { id, vmPu, phase } = outside.flatMap(voltagesAt).reduce((worst, at) => (beyond(at.vmPu) > beyond(worst.vmPu) ? at : worst));
    const others = outside.length === 1 ? "" : ` and ${outside.length - 1} more like that`;
    const short = `${vmPu.toFixed(4)} pu at ${busName(network, id)}${onPhase(phase)}`;
    const earlier = voltagesAt(before.buses[id]).find((voltage) => voltage.phase === phase)?.vmPu ?? before.buses[id].vmPu;
    const text = `${short} (before ${earlier.toFixed(4)})${others}`;
    problems.push({ kind: "voltage outside 0.9 to 1.1 pu", severity: beyond(vmPu), short, text });
  }
  if (over.length > 0) {
    const most = over.reduce((worst, one) => (one.loading > worst.loading ? one : worst));
    const { list, item, loading } = most;
    const others = over.length === 1 ? "" : ` and ${over.length - 1} more like that`;
    const earlier = before[list][item.id].loadingPercent!.toFixed(1);
    const percent = `${loading.toFixed(1)}% in`;
    const text = `${percent} ${loadedName(network, most)}${most.where} (before ${earlier}%)${others}`;
    problems.push({ kind: "loading above 100%", severity: loading, short: `${percent} ${plainName(network, most)}${most.where}`, text });
  }
  const closest =
    loadings.length > 0
      ? loadings.reduce((highest, { loading }) => Math.max(highest, loading), 0)
      : result.buses.reduce((furthest, bus) => (bus.energised ? Math.max(furthest, highestOver(bus, fromOne)) : furthest), 0);
  return { problems, closest };
}
