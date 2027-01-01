import { batteriesAsLoads, type BatteryAsLoad } from "../model/batteries.ts";
import type { Unknown } from "../model/earth-network.ts";
import type { GridModel } from "../model/grid-model.ts";
import { neutralShare } from "../model/neutral.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import { describe } from "../network/describe.ts";
import type {
  BusId, ExternalGrid, Generator, Load, StaticGenerator, ThreeWindingTransformer, Transformer,
} from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { KIND_OF, type ListName, pluralOf } from "../network/grid-json.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { assumedForReturn, kindOf, whatIsMissing } from "./check-earth-data.ts";
import { type Assumed, Assumptions, Findings, short, shortList } from "./findings.ts";

/** How uneven the voltages of the three phases may be in percent, by Europe's standard for voltage quality, EN 50160. */
export const MOST_UNEVEN = 2;

interface OnPhase {
  readonly kind: "Load" | "Static generator" | "Battery";
  readonly item: Load | StaticGenerator | BatteryAsLoad;
  /** The part of the grid that shares its neutral. */
  readonly part: number;
}

/** Everything with supply that is on a single phase. */
function onSinglePhases(network: Network, { nodeOfBus, sequences }: GridModel): OnPhase[] {
  if (sequences === undefined) return [];
  const { partOf } = sequences.zero;
  const inList = (kind: OnPhase["kind"], list: Iterable<OnPhase["item"]>): OnPhase[] =>
    Array.from(list).flatMap((item) => {
      const node = nodeOfBus[item.bus];
      return item.inService && item.phase !== undefined && node >= 0 ? [{ kind, item, part: partOf[node / 3] }] : [];
    });
  return [
    ...inList("Load", network.loads), ...inList("Static generator", network.staticGenerators),
    ...inList("Battery", batteriesAsLoads(network)),
  ];
}

/** Everything in service whose phase nobody knows. A battery that shares it with static generators is not one of them. */
export const onUnknownPhases = (network: Network): OnUnknownPhase[] => [
  ...Array.from(network.loads, (item) => ({ list: "loads", item }) as const),
  ...Array.from(network.staticGenerators, (item) => ({ list: "staticGenerators", item }) as const),
  ...batteriesAsLoads(network).filter(({ sharesWith }) => sharesWith.length === 0).map((item) => ({ list: "batteries", item }) as const),
].filter(({ item: { inService, phase } }) => inService && phase === "unknown");

/** The lists with equipment that can be on a single phase. */
export const ON_PHASES = ["loads", "staticGenerators", "batteries"] as const;

export interface OnUnknownPhase {
  readonly list: (typeof ON_PHASES)[number];
  readonly item: Load | StaticGenerator | BatteryAsLoad;
}

/** Refuses equipment whose phase nobody knows, and says what to do. */
export function refuseUnknownPhases(network: Network, hint = "runUnknownPhases draws it by chance many times."): void {
  const unknown = new Findings();
  for (const { list, item } of onUnknownPhases(network)) {
    unknown.add("unknown", describe(network, KIND_OF[list], item), `its phase is unknown. ${hint}`);
  }
  if (unknown.messages.length > 0) throw new NetworkError(unknown.messages);
}

/** Refuses equipment on a single phase where no neutral brings its current back. */
export function checkPhases(network: Network, model: GridModel): void {
  if (model.sequences === undefined) return;
  const { hasNeutral, partOf, gaps } = model.sequences.zero;
  const partsWithNeutral = new Set(partOf.filter((_, place) => hasNeutral[place] === 1));
  const sources = sourcesWithoutNeutral(network, model);
  const wrong = new Findings();
  for (const { kind, item, part } of onSinglePhases(network, model)) {
    const source = sources.find((one) => one.part === part);
    if (partsWithNeutral.has(part) && source === undefined) continue;
    const { vnKv } = network.buses.get(item.bus);
    const around = gaps.filter(({ nodes }) => nodes.some((node) => partOf[node] === part));
    const why = source !== undefined && source.vnKv !== vnKv
      ? comesBackThrough(network, model, source)
      : `there is no neutral at its bus, which has ${vnKv} kV. ${whyNot(network, vnKv, around)}`;
    wrong.add(`phase ${part} ${vnKv}`, describe(network, kind, item), `it is on a single phase, but ${why}`);
  }
  if (wrong.messages.length > 0) throw new NetworkError(wrong.messages);
}

/** Something that holds the voltage, and does not say that it has a neutral. */
interface Source {
  readonly part: number;
  readonly vnKv: number;
  readonly item: ExternalGrid | Generator;
}

function sourcesWithoutNeutral(network: Network, { nodeOfBus, sequences }: GridModel): Source[] {
  const { partOf, gaps } = sequences!.zero;
  const grids = gaps.flatMap(({ field, item }) => (field === "x0x" ? [item] : []));
  const generators = [...network.generators].filter(({ inService, slack, bus }) => inService && slack && nodeOfBus[bus] >= 0);
  return [...grids, ...generators].flatMap((item) => {
    const { vnKv } = network.buses.get(item.bus);
    return isLowVoltage(vnKv) ? [] : [{ part: partOf[nodeOfBus[item.bus] / 3], vnKv, item }];
  });
}

/** Names the transformers that let the current into a part of the grid with another voltage, where hardly any has a neutral. */
function comesBackThrough(network: Network, { nodeOfBus, sequences }: GridModel, { part, vnKv, item }: Source): string {
  const joins = (one: Transformer | ThreeWindingTransformer): boolean => {
    const buses: BusId[] = [one.hvBus, ...("mvBus" in one ? [one.mvBus] : []), one.lvBus];
    return one.inService && buses.filter((bus) => sequences!.zero.partOf[nodeOfBus[bus] / 3] === part).length > 1;
  };
  const between = [...network.transformers, ...network.threeWindingTransformers].filter(joins).map((one) =>
    describe(network, "mvBus" in one ? "Three-winding transformer" : "Transformer", one));
  const grid = "slack" in item ? undefined : describe(network, "External grid", item);
  const isOne = between.length === 1;
  return [
    `its current would come back through the grid with ${vnKv} kV, because ${shortList(between)}`,
    `${isOne ? "has an earthed star point" : "have earthed star points"} on both sides. Most grids with ${vnKv} kV have no neutral.`,
    grid === undefined ? "So" : `If this one does, say so with x0xMax at ${grid}, such as 1. If not,`,
    `${isOne ? "its" : "their"} vectorGroup has to be another one, such as "Dyn5".`,
  ].join(" ");
}

/** Why there is no neutral, given what is unknown about that part of the grid. */
function whyNot(network: Network, vnKv: number, gaps: readonly Unknown[]): string {
  const named = (gap: Unknown): string => describe(network, kindOf(gap), gap.item);
  const transformers = gaps.filter(({ field }) => field !== "x0x");
  if (transformers.length > 0) return transformers.map((gap) => `${named(gap)}: ${whatIsMissing(gap)}`).join(" ");
  if (isLowVoltage(vnKv)) {
    return 'It starts at a transformer with an earthed star point on that side, which an n at the end of vectorGroup stands for, as in "Dyn".';
  }
  const grids = gaps.map(named);
  const exception = grids.length === 0 ? "" : ` If the grid has a neutral there, as in North America, say so with x0xMax at ${listed(grids)}.`;
  return `Equipment at this voltage uses all three phases, so leave out phase.${exception}`;
}

/** An inverter with up to this power can be on a single phase, as in Germany. */
const MOST_FOR_SMALL_SOLAR_MW = 0.0046;

/** What is next to something on a single phase, but does not say which one it is on. */
function assumedEven(network: Network, { nodeOfBus, sequences }: GridModel, parts: ReadonlySet<number>): string[] {
  const isEven = ({ inService, phase, bus }: OnPhase["item"]): boolean =>
    inService && phase === undefined && nodeOfBus[bus] >= 0 && parts.has(sequences!.zero.partOf[nodeOfBus[bus] / 3]);
  const even = {
    loads: [...network.loads].filter(isEven), staticGenerators: [...network.staticGenerators].filter(isEven),
    batteries: batteriesAsLoads(network).filter((item) => isEven(item) && network.batteries.get(item.id).phase === undefined),
  };
  const counts = ON_PHASES.flatMap((list) => countOf(list, even[list].length));
  if (counts.length === 0) return [];
  const isSmall = ({ pMw, scaling }: StaticGenerator): boolean => pMw * scaling > 0 && pMw * scaling <= MOST_FOR_SMALL_SOLAR_MW * (1 + 1e-9);
  const hint = even.staticGenerators.some(isSmall) ? " But solar with up to 4.6 kW is often on a single one." : "";
  return [`A third of the power on each phase for ${listed(counts)} without a phase.${hint}`];
}

/** Such as "1 load" and "1,000 batteries". Nothing for none. */
export function countOf(list: ListName, count: number): string[] {
  const kind = count === 1 ? KIND_OF[list] : pluralOf(KIND_OF[list]);
  return count === 0 ? [] : [`${count.toLocaleString("en-US")} ${kind.toLowerCase()}`];
}

/** What the neutrals of lines can carry. Grids only say that for the phases. */
function limitsOfNeutrals({ lines }: Network, { nodeOfBus, sequences }: GridModel, parts: ReadonlySet<number>): string[] {
  const shares = new Map<number, number>();
  for (const line of lines) {
    const { inService, fromBus, maxIKa, neutralPercent = 100 } = line;
    if (!inService || maxIKa === undefined || neutralPercent === 100 || nodeOfBus[fromBus] < 0) continue;
    if (parts.has(sequences!.zero.partOf[nodeOfBus[fromBus] / 3])) shares.set(neutralPercent, neutralShare(line));
  }
  if (shares.size === 0) return [];
  const limits = [...shares].sort(([a], [b]) => a - b).map(([percent, share], i) => {
    return `${Math.round(100 * share)}% ${i === 0 ? "of maxIKa if neutralPercent" : "if it"} is ${short(percent)}`;
  });
  return [`The limit of a neutral is ${shortList(limits)}.`];
}

const SHARED_PHASE = "the phase of the static generators at the same bus, as if they shared an inverter,";

/** Usual values for what the grid does not say, as far as anything on a single phase depends on it. */
export function assumedForPhases(network: Network, model: GridModel): string[] {
  const onPhases = onSinglePhases(network, model);
  const parts = new Set(onPhases.map(({ part }) => part));
  const { partOf, assumed } = model.sequences!.zero;
  const assumptions = new Assumptions();
  for (const { kind, item } of onPhases) {
    if ("sharesWith" in item && item.sharesWith.length > 0) assumptions.add(SHARED_PHASE, describe(network, kind, item));
  }
  for (const value of assumed) {
    if (!value.nodes.some((node) => node >= 0 && parts.has(partOf[node]))) continue;
    assumptions.add(whatIsAssumed(network, value), describe(network, kindOf(value), value.item));
  }
  return [...assumedEven(network, model, parts), ...assumptions.messages, ...limitsOfNeutrals(network, model, parts)];
}

function whatIsAssumed(network: Network, value: Unknown): Assumed {
  if (value.field === "r0OhmPerKm") return assumedForReturn(network, value.item, "the voltages are worse");
  if (value.field === "mag0Percent") return "100 as mag0Percent, because of the delta winding inside,";
  const group = value.field === "vectorGroup" ? value.item.vectorGroup : undefined;
  const why = group === undefined ? "as usual for transformers to low voltage in Europe" : "because of the stdType";
  return `"${group ?? "Dyn"}" as vectorGroup, how the windings are connected, ${why},`;
}
