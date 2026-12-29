import { short, shortList } from "../checks/findings.ts";
import { findSupply } from "../model/supply.ts";
import { firstPairOf } from "../model/three-windings.ts";
import { busName, describe } from "../network/describe.ts";
import type { BusId, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { KIND_OF } from "../network/grid-json.ts";
import { hasLimit } from "../network/has-limit.ts";
import { closestNames, listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { ConvergedPowerFlow, PowerFlowResult } from "./result-types.ts";

export interface SummaryOptions {
  /**
   * Tables to add ("buses", "lines", "transformers" or "sources"), or names of single items in them. Transformers with
   * three windings have a table of their own, which comes with "transformers". Sources are the external grids and
   * generators.
   */
  show?: readonly string[] | undefined;
}

/** Tables up to this length are always shown. */
export const SHORT_TABLE = 12;
/** Longer tables stop here, after the rows that matter most. */
const LONGEST_TABLE = 100;
const MOST_SOURCES = 5;

/** The answer in a few lines of text, for an AI model or a log: what stands out, and the tables of a small grid. */
export function summarize(network: Network, result: PowerFlowResult, options: SummaryOptions = {}): string {
  const { warnings } = result;
  if (!result.converged) {
    const others = warnings.filter((warning) => !result.reason.includes(warning)).map((warning) => `- ${warning}`);
    return [`No solution. ${result.reason}`, ...(others.length > 0 ? ["Also check:", ...others] : [])].join("\n");
  }
  const tables = tablesOf(network, result);
  const wanted = options.show ?? [];
  const shown = Object.entries(tables).filter(
    ([name, { rows }]) => {
      const isShort = rows.length > 0 && rows.length <= SHORT_TABLE && name !== "sources";
      return isShort || isWanted(name, wanted, rows.length);
    },
  );
  const inFull = shown.flatMap(([, { rows }]) => (rows.length <= LONGEST_TABLE ? rows.map(({ cells }) => cells[0]) : []));
  const names = wanted.filter((name) => !Object.hasOwn(tables, name) && !inFull.includes(name));
  return [
    ...(warnings.length === 0
      ? ["Solved, no warnings."]
      : ["Solved, but check this before you trust the numbers:", ...warnings.map((warning) => `- ${warning}`)]),
    "",
    voltageLine(network, result),
    loadingLine(network, result),
    lossLine(result),
    ...sourceLines(network, result),
    ...limitLine(network, result),
    ...shown.flatMap(([, table]) => ["", ...write(table)]),
    ...lookUp(Object.values(tables), names),
  ].join("\n");
}

/** Whether this table was asked for. Transformers with three windings come with all others, if there are any. */
export const isWanted = (table: string, wanted: readonly string[], count: number): boolean =>
  wanted.includes(table) || (table === "threeWindingTransformers" && count > 0 && wanted.includes("transformers"));

function voltageLine(network: Network, result: ConvergedPowerFlow): string {
  const buses = result.buses.filter((bus) => bus.energised).sort((a, b) => a.vmPu - b.vmPu);
  const at = ({ id, vmPu }: (typeof buses)[number]): string =>
    `${vmPu.toFixed(3)} pu (${number(vmPu * network.buses.get(id).vnKv)} kV) at ${busName(network, id)}`;
  const outside = buses.filter(({ vmPu }) => vmPu < 0.9 || vmPu > 1.1).map(({ id }) => busName(network, id));
  const verdict = outside.length === 0 ? "All are within 0.9 to 1.1 pu." : `Outside 0.9 to 1.1 pu: ${shortList(outside)}.`;
  return `Voltage: from ${at(buses[0])} to ${at(buses[buses.length - 1])}. ${verdict}`;
}

const lineHasLimit = (network: Network, line: Line): boolean => hasLimit(line, network.buses.get(line.fromBus).vnKv);

export interface Loaded {
  readonly list: "lines" | "transformers" | "threeWindingTransformers";
  readonly item: Line | Transformer | ThreeWindingTransformer;
  readonly loading: number;
}

/** The loading of everything that is in service and has a limit. */
export function loadingsOf(network: Network, result: ConvergedPowerFlow): Loaded[] {
  const loaded: Loaded[] = [];
  const add = (list: Loaded["list"], item: Loaded["item"], isKnown: boolean): void => {
    if (item.inService && isKnown) loaded.push({ list, item, loading: result[list][item.id].loadingPercent! });
  };
  for (const line of network.lines) add("lines", line, lineHasLimit(network, line));
  for (const item of network.transformers) add("transformers", item, hasLimit(item));
  for (const item of network.threeWindingTransformers) add("threeWindingTransformers", item, hasLimit(item));
  return loaded;
}

export const loadedName = (network: Network, { list, item }: Loaded): string => describe(network, KIND_OF[list], item);

/** Goes after "unknown" if loadingsOf leaves out some lines, or knows none at all. */
export function whyUnknown(network: Network, known: number): string | undefined {
  if (known === 0) return ", because nothing has a limit (maxIKa of lines, snMva of transformers)";
  const left = [...network.lines].filter((line) => line.inService && !lineHasLimit(network, line)).length;
  return left === 0 ? undefined : ` for ${left} ${left === 1 ? "line" : "lines"} without maxIKa`;
}

function loadingLine(network: Network, result: ConvergedPowerFlow): string {
  const items = loadingsOf(network, result).sort((a, b) => b.loading - a.loading);
  const why = whyUnknown(network, items.length);
  if (items.length === 0) return `Loading: unknown${why}.`;
  const over = items.filter(({ loading }) => loading > 100).length;
  const first = items.slice(0, over > 0 ? over : 3).map((item) => `${loadedName(network, item)} ${item.loading.toFixed(1)}%`);
  const known = over > 0 ? `${over} above 100%, ${shortList(first)}` : `all below 100%, highest ${listed(first)}`;
  return `Loading: ${known}.${why === undefined ? "" : ` Unknown${why}.`}`;
}

function lossLine({ buses, totals }: ConvergedPowerFlow): string {
  const fedIn = buses.reduce((sum, { pMw }) => sum + Math.max(0, -pMw), 0);
  const share = fedIn > 0 ? `, ${short((totals.lossesMw / fedIn) * 100)}% of the power fed in` : "";
  return `Losses: ${short(totals.lossesMw)} MW${share}. Loads draw ${short(totals.loadMw)} MW.`;
}

function sourceLines(network: Network, result: ConvergedPowerFlow): string[] {
  const inWords = (pMw: number, qMvar: number): string => {
    const verb = (value: number): string => (value < 0 ? "receives" : "supplies");
    const second = verb(pMw) === verb(qMvar) ? "" : `${verb(qMvar)} `;
    return `${verb(pMw)} ${short(Math.abs(pMw))} MW and ${second}${short(Math.abs(qMvar))} Mvar`;
  };
  const list = (kind: string, sources: ReadonlyArray<{ pMw: number; qMvar: number; label: string }>): string[] => {
    const inFull = sources.length > MOST_SOURCES ? [] : sources;
    if (sources.length === inFull.length) return inFull.map(({ label, pMw, qMvar }) => `${label} ${inWords(pMw, qMvar)}.`);
    const sum = (field: "pMw" | "qMvar"): number => sources.reduce((total, source) => total + source[field], 0);
    return [`All ${sources.length} ${kind} together: ${inWords(sum("pMw"), sum("qMvar"))}.`];
  };
  const { grids, generators } = sourcesOf(network, result);
  return [...list("external grids", grids), ...list("generators", generators)];
}

/** Names the generators that cannot hold their voltage, because they run at a reactive limit. */
function limitLine(network: Network, result: ConvergedPowerFlow): string[] {
  const limited = result.generators.flatMap(({ id, limitedBy }) => {
    if (limitedBy === undefined) return [];
    const generator = network.generators.get(id);
    const voltage = `${result.buses[generator.bus].vmPu.toFixed(4)} pu instead of ${Number(generator.vmPu.toFixed(5))}`;
    return [`${describe(network, "Generator", generator)} is at ${limitedBy} with ${voltage}`];
  });
  return limited.length === 0 ? [] : [`Reactive limits: ${shortList(limited)}.`];
}

interface Source {
  readonly label: string;
  readonly name: string;
  readonly pMw: number;
  readonly qMvar: number;
  readonly limitedBy: string | undefined;
}

type Supplied = { pMw: number; qMvar: number; limitedBy?: string | undefined };

/** What external grids and generators in service feed in. */
function sourcesOf(network: Network, result: ConvergedPowerFlow): { grids: Source[]; generators: Source[] } {
  const source = (label: string, name: string | undefined, { pMw, qMvar, limitedBy }: Supplied): Source => {
    return { label, name: name ?? label, pMw, qMvar, limitedBy };
  };
  return {
    grids: result.externalGrids.flatMap((found) => {
      const item = network.externalGrids.get(found.id);
      return item.inService ? [source(describe(network, "External grid", item), item.name, found)] : [];
    }),
    generators: result.generators.flatMap((found) => {
      const item = network.generators.get(found.id);
      return item.inService ? [source(describe(network, "Generator", item), item.name, found)] : [];
    }),
  };
}

interface Table {
  readonly title: string;
  /** What has the most weight, such as "furthest from 1 pu". */
  readonly order: string;
  /** The first cell of each row is a name. Rows with more weight matter more. */
  readonly rows: ReadonlyArray<{ readonly cells: readonly string[]; readonly weight: number }>;
}

/** A calculated number with four digits. */
export const number = (value: number): string => String(Number(value.toPrecision(4)));

type TableName = "buses" | "lines" | "transformers" | "threeWindingTransformers" | "sources";

/** The second cell of each row is what matters most: the voltage of a bus, or the loading of a line or transformer. */
export function tablesOf(network: Network, result: ConvergedPowerFlow): Record<TableName, Table> {
  const { from, to } = findSupply(network);
  const byLoading = "with the highest loading";
  /** The row of a line or transformer. The node at each of its ends says whether it is open there. */
  const branch = (
    item: Line | Transformer | ThreeWindingTransformer, ends: ReadonlyArray<readonly [bus: BusId, node: number]>,
    loading: number | undefined, values: ReadonlyArray<number | string>,
  ) => {
    const [first, ...others] = ends.map(([bus]) => busName(network, bus));
    const open = ends.filter(([, node]) => node < 0).map(([bus]) => busName(network, bus));
    let cells = [loading?.toFixed(1) ?? "unknown", ...values.map((value) => (typeof value === "string" ? value : number(value)))];
    if (!item.inService) cells = ["out of service"];
    else if (open.length === ends.length) cells = ["no voltage"];
    else if (open.length > 0) cells.push(`open at ${listed(open)}`);
    return { cells: [item.name ?? `${first} to ${listed(others)}`, ...cells], weight: loading ?? 0 };
  };
  return {
    buses: {
      title: "bus, voltage pu, angle degrees, net load MW, net load Mvar",
      order: "furthest from 1 pu",
      rows: result.buses.map(({ id, energised, vmPu, vaDegree, pMw, qMvar }) => {
        const values = [vmPu.toFixed(4), vaDegree.toFixed(2), number(pMw), number(qMvar)];
        return { cells: [busName(network, id), ...(energised ? values : ["no voltage"])], weight: Math.abs(vmPu - 1) };
      }),
    },
    lines: {
      title: "line, loading %, current kA, MW and Mvar into the from end, losses MW",
      order: byLoading,
      rows: result.lines.map(({ id, loadingPercent, iFromKa, iToKa, pFromMw, qFromMvar, plMw }) => {
        const line = network.lines.get(id);
        const loading = lineHasLimit(network, line) ? loadingPercent : undefined;
        const values = [Math.max(iFromKa, iToKa), pFromMw, qFromMvar, plMw];
        return branch(line, [[line.fromBus, from[id]], [line.toBus, to[id]]], loading, values);
      }),
    },
    transformers: {
      title: "transformer, loading %, MW and Mvar into the high-voltage side, losses MW",
      order: byLoading,
      rows: result.transformers.map(({ id, loadingPercent, pHvMw, qHvMvar, plMw }) => {
        const item = network.transformers.get(id);
        const loading = hasLimit(item) ? loadingPercent : undefined;
        const k = network.lines.size + id;
        return branch(item, [[item.hvBus, from[k]], [item.lvBus, to[k]]], loading, [pHvMw, qHvMvar, plMw]);
      }),
    },
    threeWindingTransformers: {
      title:
        "three-winding transformer, highest loading %, loading of the high, medium and low-voltage winding %, " +
        "MW and Mvar into each of them, losses MW",
      order: byLoading,
      rows: result.threeWindingTransformers.map((found) => {
        const item = network.threeWindingTransformers.get(found.id);
        const k = firstPairOf(network, item);
        const ends = [[item.hvBus, from[k]], [item.mvBus, to[k]], [item.lvBus, to[k + 1]]] as const;
        const isKnown = hasLimit(item);
        const each = [found.loadingHvPercent, found.loadingMvPercent, found.loadingLvPercent];
        return branch(item, ends, isKnown ? found.loadingPercent : undefined, [
          ...each.map((loading) => (isKnown ? loading.toFixed(1) : "unknown")),
          found.pHvMw, found.qHvMvar, found.pMvMw, found.qMvMvar, found.pLvMw, found.qLvMvar, found.plMw,
        ]);
      }),
    },
    sources: {
      title: "source, MW and Mvar supplied",
      order: "that supply most",
      rows: Object.values(sourcesOf(network, result)).flat().map(({ name, pMw, qMvar, limitedBy }) => {
        const limit = limitedBy === undefined ? [] : [`at ${limitedBy}`];
        return { cells: [name, number(pMw), number(qMvar), ...limit], weight: Math.hypot(pMw, qMvar) };
      }),
    },
  };
}

function write({ title, order, rows }: Table): string[] {
  if (rows.length <= LONGEST_TABLE) return [title, ...rows.map(({ cells }) => cells.join(", "))];
  const first = [...rows].sort((a, b) => b.weight - a.weight).slice(0, LONGEST_TABLE);
  const note = `The ${LONGEST_TABLE} of ${rows.length} ${order}. Ask for others by name.`;
  return [note, title, ...first.map(({ cells }) => cells.join(", "))];
}

/** The rows with these names, table by table. */
function lookUp(tables: readonly Table[], wanted: readonly string[]): string[] {
  const found = tables.flatMap(({ title, rows }) => {
    const asked = rows.filter(({ cells: [name] }) => wanted.includes(name));
    return asked.length === 0 ? [] : ["", title, ...asked.map(({ cells }) => cells.join(", "))];
  });
  const names = tables.flatMap(({ rows }) => rows.map(({ cells }) => cells[0]));
  const unknown = [...new Set(wanted)].filter((name) => !names.includes(name)).map((name) => {
    return `There is no bus, line, transformer or source named "${name}".${closestNames(name, names)}`;
  });
  return [...found, ...(unknown.length === 0 ? [] : ["", ...unknown])];
}
