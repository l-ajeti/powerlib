import { MOST_UNEVEN } from "../checks/check-phases.ts";
import { short, shortList } from "../checks/findings.ts";
import { allLoads } from "../model/loads.ts";
import { PHASES } from "../model/phases.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import { findSupply } from "../model/supply.ts";
import { firstPairOf } from "../model/three-windings.ts";
import { busName, describe } from "../network/describe.ts";
import type { BusId, Line, LineId, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { KIND_OF } from "../network/grid-json.ts";
import { hasLimit } from "../network/has-limit.ts";
import { closestNames, listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { automaticTaps } from "../tap-changers.ts";
import { busiestConductor, highestOver, onPhase, sortedVoltages, type VoltageAt } from "./busiest-phase.ts";
import type { BusResult, ConvergedPowerFlow, PowerFlowResult } from "./result-types.ts";

export interface SummaryOptions {
  /**
   * Tables to add ("buses", "lines", "transformers", "sources" or "tapChangers"), or names of single items in them.
   * Transformers with three windings have a table of their own, which comes with "transformers". Sources are the external
   * grids and generators, and static generators with a qCurve. Tap changers are those that move by themselves.
   */
  show?: readonly string[] | undefined;
}

/** Tables up to this length are always shown. */
export const SHORT_TABLE = 12;
/** Longer tables stop here, after the rows that matter most. */
const LONGEST_TABLE = 100;
/** Up to this many sources or automatic tap changers get a line of text. */
const MOST_IN_WORDS = 5;
/** These have lines of text, so they only become a table on request. */
const IN_WORDS = ["sources", "tapChangers"];
export const ASSUMED = "Assumed, because the grid does not say it:";

/** The answer in a few lines of text, for an AI model or a log: what stands out, and the tables of a small grid. */
export function summarize(network: Network, result: PowerFlowResult, options: SummaryOptions = {}): string {
  const { warnings } = result;
  if (!result.converged) {
    const others = warnings.filter((warning) => !result.reason.includes(warning)).map((warning) => `- ${warning}`);
    return [`No solution. ${result.reason}`, ...(others.length > 0 ? ["Also check:", ...others] : [])].join("\n");
  }
  return [
    ...sayWarnings(warnings), "", ...whatStandsOut(network, result),
    ...sayAssumed(allAssumed(network, result.assumptions, isOnPhases(result))),
    ...showResults(network, result, options.show),
  ].join("\n");
}

export const CHECK = "check this before you trust the numbers:";
export const inCapitals = (text: string): string => `${text[0].toUpperCase()}${text.slice(1)}`;
export const sayWarnings = (warnings: readonly string[], solved = "Solved"): string[] =>
  warnings.length === 0 ? ["Solved, no warnings."] : [`${solved}, but ${CHECK}`, ...warnings.map((warning) => `- ${warning}`)];

/** The most important values, one kind of them in each line. If chance decides what is on L1, its voltages say nothing. */
export const whatStandsOut = (network: Network, result: ConvergedPowerFlow, isByChance = false): string[] => [
  voltageLine(network, result),
  loadingLine(network, result),
  ...phaseLine(network, result, isByChance),
  lossLine(network, result),
  ...sourceLines(network, result),
  ...limitLine(network, result),
  ...tapLine(network, result),
];

export const showResults = (network: Network, result: ConvergedPowerFlow, show: readonly string[] = []): string[] =>
  showTables(tablesOf(network, result), show, IN_WORDS);

/** Whether the phases can differ, because something is on a single one. Then voltages are to the neutral. */
export const isOnPhases = ({ buses }: ConvergedPowerFlow): boolean => buses[0]?.phases !== undefined;

/** What a result assumes, and what 1 pu is if its text has volts to the neutral. */
export function allAssumed(network: Network, assumptions: readonly string[] = [], hasVolts: boolean): string[] {
  const usesStandard = hasVolts && [...network.buses].some(({ vnKv }) => vnKv === 0.4);
  return [...assumptions, ...(usesStandard ? ["1 pu is 230 V to the neutral, as in EN 50160, and not 230.9 V (400 V / √3)."] : [])];
}

/** Lists usual values that stand in for missing ones, after an empty line. Whoever passes the results on has to know them. */
export const sayAssumed = (assumptions: readonly string[] = [], heading = ASSUMED): string[] =>
  assumptions.length === 0 ? [] : ["", heading, ...assumptions.map((text) => `- ${text}`)];

/** Tables that are short or asked for, and single rows from the others. Some only come if they are asked for. */
export function showTables(
  tables: Readonly<Record<string, Table>>, wanted: readonly string[], onlyOnRequest: readonly string[],
): string[] {
  const shown = Object.entries(tables).filter(([name, { rows }]) => {
    const isShort = rows.length > 0 && rows.length <= SHORT_TABLE && !onlyOnRequest.includes(name);
    return isShort || isWanted(name, wanted, rows.length);
  });
  const inFull = shown.flatMap(([, { rows }]) => (rows.length <= LONGEST_TABLE ? rows.map(({ cells }) => cells[0]) : []));
  const names = wanted.filter((name) => !Object.hasOwn(tables, name) && !inFull.includes(name));
  return [...shown.flatMap(([, table]) => ["", ...write(table)]), ...lookUp(tables, names)];
}

/** Whether this table was asked for. Transformers with three windings come with all others, if there are any. */
export const isWanted = (table: string, wanted: readonly string[], count: number): boolean =>
  wanted.includes(table) || (table === "threeWindingTransformers" && count > 0 && wanted.includes("transformers"));

function voltageLine(network: Network, result: ConvergedPowerFlow): string {
  const voltages = sortedVoltages(result.buses);
  const at = ({ id, vmPu, phase }: VoltageAt): string =>
    `${vmPu.toFixed(3)} pu (${inVolts(vmPu, network.buses.get(id).vnKv, isOnPhases(result))}) at ${busName(network, id)}${onPhase(phase)}`;
  const outside = [...new Set(voltages.filter(({ vmPu }) => vmPu < 0.9 || vmPu > 1.1).map(({ id }) => busName(network, id)))];
  const verdict = outside.length === 0 ? "All are within 0.9 to 1.1 pu." : `Outside 0.9 to 1.1 pu: ${shortList(outside)}.`;
  return `Voltage: from ${at(voltages[0])} to ${at(voltages[voltages.length - 1])}. ${verdict}`;
}

/** In kV between two phases. Where each phase has its own at low voltage, people know the one against the neutral. */
export const inVolts = (vmPu: number, vnKv: number, isPerPhase: boolean): string =>
  isPerPhase && isLowVoltage(vnKv) ? `${(vmPu * voltsToNeutral(vnKv)).toFixed(0)} V` : `${number(vmPu * vnKv)} kV`;
/** Next to 400 V, the standard has 230 V instead of 230.9. Limits such as 253 V go by that. */
const voltsToNeutral = (vnKv: number): number => (vnKv === 0.4 ? 230 : (1000 * vnKv) / Math.sqrt(3));

/** The unbalancePercent of a bus. Two decimals are enough next to a limit of 2%. */
export const unevenness = (percent: number): string => percent.toFixed(2);

/** The voltages of each phase, how uneven they are, and how much the neutral carries. */
function phaseLine(network: Network, { buses, lines }: ConvergedPowerFlow, isByChance: boolean): string[] {
  const uneven = buses.filter((bus): bus is BusResult & { unbalancePercent: number } =>
    bus.energised && bus.unbalancePercent !== undefined);
  if (uneven.length === 0) return [];
  const worst = uneven.reduce((most, bus) => (bus.unbalancePercent > most.unbalancePercent ? bus : most));
  const start = isByChance ? "up" : `${ofEachPhase(network, uneven)}. Up`;
  const text = `Phases: ${start} to ${unevenness(worst.unbalancePercent)}% uneven, at ${busName(network, worst.id)} (EN 50160 allows ${MOST_UNEVEN}%).`;
  const busiest = lines.reduce((most, { id, neutralKa = 0 }) => (neutralKa > most.neutralKa ? { id, neutralKa } : most), { id: -1, neutralKa: 0 });
  if (busiest.neutralKa === 0) return [text];
  const line = describe(network, "Line", network.lines.get(busiest.id as LineId));
  return [`${text} Highest current in a neutral: ${short(1000 * busiest.neutralKa)} A in ${line}.`];
}

/** "L1 from 1.017 to 1.049 pu (244 V to 252 V), L2 from ...", at low voltage if the grid has some, because people live there. */
function ofEachPhase(network: Network, buses: readonly BusResult[]): string {
  const vnKvOf = ({ id }: BusResult): number => network.buses.get(id).vnKv;
  const atHome = buses.filter((bus) => isLowVoltage(vnKvOf(bus)));
  const texts = PHASES.map((phase) => {
    const voltages = (atHome.length > 0 ? atHome : buses).map((bus) => ({ vmPu: bus.phases![phase].vmPu, vnKv: vnKvOf(bus) }));
    const [low, high] = [voltages.reduce((a, b) => (b.vmPu < a.vmPu ? b : a)), voltages.reduce((a, b) => (b.vmPu > a.vmPu ? b : a))];
    const volts = [low, high].map(({ vmPu, vnKv }) => inVolts(vmPu, vnKv, true)).join(" to ");
    return `${phase} from ${low.vmPu.toFixed(3)} to ${high.vmPu.toFixed(3)} pu (${volts})`;
  });
  return texts.join(", ");
}

const lineHasLimit = (network: Network, line: Line): boolean => hasLimit(line, network.buses.get(line.fromBus).vnKv);

export interface Loaded {
  readonly list: "lines" | "transformers" | "threeWindingTransformers";
  readonly item: Line | Transformer | ThreeWindingTransformer;
  readonly loading: number;
  /** The phase with the highest loading, or the neutral, such as " on L2". Empty if all are the same. */
  readonly where: string;
}

/** Every line and transformer that is in service and has a limit. */
export function limitedIn(network: Network): Array<Pick<Loaded, "list" | "item">> {
  const limited: Array<Pick<Loaded, "list" | "item">> = [];
  const add = (list: Loaded["list"], item: Loaded["item"], isKnown: boolean): void => {
    if (item.inService && isKnown) limited.push({ list, item });
  };
  for (const line of network.lines) add("lines", line, lineHasLimit(network, line));
  for (const item of network.transformers) add("transformers", item, hasLimit(item));
  for (const item of network.threeWindingTransformers) add("threeWindingTransformers", item, hasLimit(item));
  return limited;
}

export const loadingsOf = (network: Network, result: ConvergedPowerFlow): Loaded[] =>
  limitedIn(network).map(({ list, item }) => {
    const found = result[list][item.id];
    return { list, item, loading: found.loadingPercent!, where: busiestConductor(found) };
  });

export const loadedName = (network: Network, { list, item }: Pick<Loaded, "list" | "item">): string =>
  describe(network, KIND_OF[list], item);

/** Goes after "unknown" if limitedIn leaves out some lines, or knows none at all. */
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
  const first = items.slice(0, over > 0 ? over : 3).map((item) => `${loadedName(network, item)} ${item.loading.toFixed(1)}%${item.where}`);
  const known = over > 0 ? `${over} above 100%, ${shortList(first)}` : `all below 100%, highest ${listed(first)}`;
  return `Loading: ${known}.${why === undefined ? "" : ` Unknown${why}.`}`;
}

/** What all limits on the feed-in hold back together, in MW. Undefined if nothing has one. */
export function heldBackIn({ staticGenerators }: ConvergedPowerFlow): number | undefined {
  const each = staticGenerators.flatMap(({ heldBackMw }) => heldBackMw ?? []);
  return each.length === 0 ? undefined : each.reduce((sum, mw) => sum + mw, 0);
}

function lossLine(network: Network, result: ConvergedPowerFlow): string {
  const { buses, totals } = result;
  const fedIn = buses.reduce((sum, { pMw }) => sum + Math.max(0, -pMw), 0);
  const share = fedIn > 0 ? `, ${short((totals.lossesMw / fedIn) * 100)}% of the power fed in` : "";
  const supplied = allLoads(network).filter(({ inService, bus }) => inService && buses[bus].energised);
  const dependsOnVoltage = supplied.some(({ constZPPercent, constIPPercent }) => constZPPercent !== 0 || constIPPercent !== 0);
  const atNominal = supplied.reduce((sum, { pMw, scaling }) => sum + pMw * scaling, 0);
  const instead = dependsOnVoltage ? `, instead of ${short(atNominal)} MW at 1 pu` : "";
  const { batteriesMw } = totals;
  const does = batteriesMw === undefined ? "" : ` Batteries ${batteriesMw < 0 ? "feed in" : "draw"} ${short(Math.abs(batteriesMw))} MW.`;
  const heldBack = heldBackIn(result);
  const limits = heldBack === undefined ? "" : ` Limits on feed-in hold back ${short(heldBack)} MW.`;
  return `Losses: ${short(totals.lossesMw)} MW${share}. Loads draw ${short(totals.loadMw)} MW${instead}.${does}${limits}`;
}

function sourceLines(network: Network, result: ConvergedPowerFlow): string[] {
  const inWords = (pMw: number, qMvar: number): string => {
    const verb = (value: number): string => (value < 0 ? "receives" : "supplies");
    const second = verb(pMw) === verb(qMvar) ? "" : `${verb(qMvar)} `;
    return `${verb(pMw)} ${short(Math.abs(pMw))} MW and ${second}${short(Math.abs(qMvar))} Mvar`;
  };
  const list = (kind: string, sources: ReadonlyArray<{ pMw: number; qMvar: number; label: string }>): string[] => {
    const inFull = sources.length > MOST_IN_WORDS ? [] : sources;
    if (sources.length === inFull.length) return inFull.map(({ label, pMw, qMvar }) => `${label} ${inWords(pMw, qMvar)}.`);
    const sum = (field: "pMw" | "qMvar"): number => sources.reduce((total, source) => total + source[field], 0);
    return [`All ${sources.length} ${kind} together: ${inWords(sum("pMw"), sum("qMvar"))}.`];
  };
  const { grids, generators, inverters } = sourcesOf(network, result);
  return [
    ...list("external grids", grids), ...list("generators", generators), ...list("static generators with a qCurve", inverters),
  ];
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

/** Says where the taps that move by themselves have ended, and which voltage that gives. */
function tapLine(network: Network, result: ConvergedPowerFlow): string[] {
  const all = automaticTaps(network).map(({ list, item, bus }) => {
    const { tapPos } = result[list][item.id];
    const { energised, vmPu } = result.buses[bus];
    const voltage = energised ? `${vmPu.toFixed(4)} pu` : "no voltage";
    const hasMoved = tapPos !== item.tapPos;
    const moved = hasMoved ? `moved from tap ${item.tapPos} to ${tapPos}` : `stays at tap ${tapPos}`;
    return { hasMoved, text: `${describe(network, KIND_OF[list], item)} ${moved}, with ${voltage} at ${busName(network, bus)}` };
  });
  if (all.length === 0) return [];
  if (all.length <= MOST_IN_WORDS) return [`Automatic tap changers: ${all.map(({ text }) => text).join("; ")}.`];
  const count = all.filter(({ hasMoved }) => hasMoved).length;
  return [`Automatic tap changers: ${count} of ${all.length} moved. Put "tapChangers" in show to see them.`];
}

interface Source {
  readonly label: string;
  readonly name: string;
  readonly pMw: number;
  readonly qMvar: number;
  readonly limitedBy: string | undefined;
}

type Supplied = { pMw: number; qMvar: number; limitedBy?: string | undefined };

/** What everything in service feeds in whose power is a result. That of other static generators is known before. */
function sourcesOf(network: Network, result: ConvergedPowerFlow): Record<"grids" | "generators" | "inverters", Source[]> {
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
    inverters: [...network.staticGenerators].flatMap((item) => {
      if (!item.inService || item.qCurve === undefined) return [];
      return source(describe(network, "Static generator", item), item.name, result.staticGenerators[item.id]);
    }),
  };
}

export interface Table {
  readonly title: string;
  /** What has the most weight, such as "furthest from 1 pu". */
  readonly order: string;
  /** The first cell of each row is a name. Rows with more weight matter more. */
  readonly rows: ReadonlyArray<{ readonly cells: readonly string[]; readonly weight: number }>;
}

/** A calculated number with four digits. What rounding leaves of a 0 is less than a millionth of a watt. */
export const number = (value: number): string => String(Math.abs(value) < 1e-12 ? 0 : Number(value.toPrecision(4)));

/** The name of a line or transformer, or else what it connects. */
export function branchName(network: Network, item: Loaded["item"]): string {
  if (item.name !== undefined) return item.name;
  const buses = "fromBus" in item ? [item.fromBus, item.toBus] : [item.hvBus, ...("mvBus" in item ? [item.mvBus] : []), item.lvBus];
  const [first, ...others] = buses.map((bus) => busName(network, bus));
  return `${first} to ${listed(others)}`;
}

type TableName = "buses" | "lines" | "transformers" | "threeWindingTransformers" | "sources" | "tapChangers";

/**
 * The second cell of each row is what matters most: the voltage of a bus, the loading of a line or transformer, or the
 * position of a tap changer.
 */
export function tablesOf(network: Network, result: ConvergedPowerFlow): Record<TableName, Table> {
  const { from, to } = findSupply(network);
  const byLoading = "with the highest loading";
  const onPhases = isOnPhases(result);
  /** The row of a line or transformer. The node at each of its ends says whether it is open there. */
  const branch = (
    item: Loaded["item"], ends: ReadonlyArray<readonly [bus: BusId, node: number]>, loading: number | undefined,
    values: ReadonlyArray<number | string>,
  ) => {
    const open = ends.filter(([, node]) => node < 0).map(([bus]) => busName(network, bus));
    let cells = [loading?.toFixed(1) ?? "unknown", ...values.map((value) => (typeof value === "string" ? value : number(value)))];
    if (!item.inService) cells = ["out of service"];
    else if (open.length === ends.length) cells = ["no voltage"];
    else if (open.length > 0) cells.push(`open at ${listed(open)}`);
    return { cells: [branchName(network, item), ...cells], weight: loading ?? 0 };
  };
  return {
    buses: {
      title: onPhases
        ? "bus, voltage pu on L1, on L2, on L3, unevenness %, net load MW, net load Mvar"
        : "bus, voltage pu, angle degrees, net load MW, net load Mvar",
      order: "furthest from 1 pu",
      rows: result.buses.map((bus) => {
        const { id, energised, vmPu, vaDegree, phases, unbalancePercent = 0, pMw, qMvar } = bus;
        const each = phases && PHASES.map((phase) => phases[phase].vmPu.toFixed(4));
        const voltages = each ? [...each, unevenness(unbalancePercent)] : [vmPu.toFixed(4), vaDegree.toFixed(2)];
        const values = energised ? [...voltages, number(pMw), number(qMvar)] : ["no voltage"];
        return { cells: [busName(network, id), ...values], weight: highestOver(bus, (voltage) => Math.abs(voltage - 1)) };
      }),
    },
    lines: {
      title: onPhases
        ? "line, loading % of its busiest conductor, current kA on its busiest phase, in the neutral, MW and Mvar into the from end, losses MW"
        : "line, loading %, current kA, MW and Mvar into the from end, losses MW",
      order: byLoading,
      rows: result.lines.map(({ id, loadingPercent, iFromKa, iToKa, neutralKa, pFromMw, qFromMvar, plMw }) => {
        const line = network.lines.get(id);
        const loading = lineHasLimit(network, line) ? loadingPercent : undefined;
        const values = [Math.max(iFromKa, iToKa), ...(neutralKa === undefined ? [] : [neutralKa]), pFromMw, qFromMvar, plMw];
        return branch(line, [[line.fromBus, from[id]], [line.toBus, to[id]]], loading, values);
      }),
    },
    transformers: {
      title: `transformer, loading %${onPhases ? " of its busiest phase" : ""}, MW and Mvar into the high-voltage side, losses MW`,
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
    tapChangers: {
      title: "automatic tap changer, tap position, position before, voltage pu, bus with this voltage",
      order: "that moved furthest",
      rows: automaticTaps(network).map(({ list, item, bus }) => {
        const { tapPos } = result[list][item.id];
        const voltage = result.buses[bus].vmPu.toFixed(4);
        const cells = [branchName(network, item), String(tapPos), String(item.tapPos), voltage, busName(network, bus)];
        return { cells, weight: Math.abs(tapPos - item.tapPos) };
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

const ONE_OF: Readonly<Record<string, string>> = {
  months: "month", buses: "bus", lines: "line", transformers: "transformer", sources: "source", batteries: "battery",
  staticGenerators: "static generator",
};

/** The rows with these names, table by table. */
function lookUp(byName: Readonly<Record<string, Table>>, wanted: readonly string[]): string[] {
  const tables = Object.values(byName);
  const found = tables.flatMap(({ title, rows }) => {
    const asked = rows.filter(({ cells: [name] }) => wanted.includes(name));
    return asked.length === 0 ? [] : ["", title, ...asked.map(({ cells }) => cells.join(", "))];
  });
  const names = tables.flatMap(({ rows }) => rows.map(({ cells }) => cells[0]));
  const kinds = Object.keys(byName).flatMap((name) => ONE_OF[name] ?? []);
  const unknown = [...new Set(wanted)].filter((name) => !names.includes(name)).map((name) => {
    return `There is no ${kinds.slice(0, -1).join(", ")} or ${kinds.at(-1)} named "${name}".${closestNames(name, names)}`;
  });
  return [...found, ...(unknown.length === 0 ? [] : ["", ...unknown])];
}
