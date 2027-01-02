import { short } from "../checks/findings.ts";
import { describe } from "../network/describe.ts";
import type { Load } from "../network/equipment.ts";
import { number, type Table } from "./summarize.ts";
import type { Compared } from "./summarize-variants.ts";
import { countHours, highestMw, inHours, inMwh, isSome } from "./time-in-words.ts";
import type { HeldBack, HeldBackAtWorst, TimeSeriesResult } from "./time-series-types.ts";

/** Those that can hold something back. A limit does nothing without supply, or if nobody knows what it is a share of. */
const inUse = ({ network, buses, heldBack = [] }: TimeSeriesResult): HeldBack[] => heldBack.filter(({ id, sizeMw }) => {
  const { bus, maxFeedInPercent } = network.staticGenerators.get(id);
  return buses[bus].highest !== undefined && (sizeMw !== undefined || maxFeedInPercent === 0);
});

const sumOf = (limits: readonly HeldBack[], field: "mwh" | "couldMwh"): number => limits.reduce((sum, each) => sum + each[field], 0);
const shareLost = (limits: readonly HeldBack[]): string => {
  const mwh = sumOf(limits, "mwh");
  return isSome(mwh) ? short((100 * mwh) / sumOf(limits, "couldMwh")) : "0";
};

/** Such as "0.0131 to 0.168", or a single number if all are the same. */
function rangeOf(values: readonly number[], write: (value: number) => string): string {
  return [...new Set([Math.min(...values), Math.max(...values)].map(write))].join(" to ");
}

/** Such as "60%", or "50 to 60%" if they are different. */
const limitsOf = ({ network }: TimeSeriesResult, limits: readonly HeldBack[]): string =>
  `${rangeOf(limits.map(({ id }) => network.staticGenerators.get(id).maxFeedInPercent!), String)}%`;

/** How close they get to a limit that nobody reaches, in percent of their size. Undefined if nobody knows that. */
function closest(limits: readonly HeldBack[]): string | undefined {
  const known = limits.flatMap(({ highestPercent }) => highestPercent ?? []);
  return known.length === 0 ? undefined : `at most ${short(Math.max(...known))}% would reach the grid`;
}

/** What limits on the feed-in hold back over this time. Single roofs can have higher peaks than the usual values, so it says that too. */
export function limitLine(result: TimeSeriesResult): string[] {
  const limits = inUse(result);
  if (limits.length === 0) return [];
  const isOne = limits.length === 1;
  const who = isOne ? describe(result.network, "Static generator", limits[0]) : `${limits.length} static generators`;
  const may = `may feed in at most ${limitsOf(result, limits)} of ${isOne ? "its" : "their"} size${afterWhat(result, limits)}`;
  const worst = result.heldBackAtWorst();
  return [[`Limit on feed-in: ${who} ${may}.`, whatTheyLose(limits), ...(worst === undefined ? [] : atWorst(worst))].join(" ")];
}

/** What comes before the limit, if anything there can draw power. */
function afterWhat({ network }: TimeSeriesResult, limits: readonly HeldBack[]): string {
  const buses = new Set(limits.map(({ id }) => network.staticGenerators.get(id).bus));
  const isThere = ({ bus, inService }: Pick<Load, "bus" | "inService">): boolean => inService && buses.has(bus);
  const some = [
    ...([...network.loads, ...network.motors].some(isThere) ? ["loads"] : []), ...([...network.batteries].some(isThere) ? ["batteries"] : []),
  ];
  return some.length === 0 ? "" : `, after what ${some.join(" and ")} there draw`;
}

function whatTheyLose(limits: readonly HeldBack[]): string {
  const isOne = limits.length === 1;
  const held = limits.filter(({ hours }) => hours > 0);
  if (held.length === 0) {
    const most = closest(limits);
    return `${isOne ? "It is" : "They are"} never held back${most === undefined ? "" : `, because ${most}`}.`;
  }
  const lost = `${inMwh(sumOf(limits, "mwh"))} MWh, ${shareLost(limits)}% of what ${isOne ? "it" : "they"} could make`;
  if (isOne) return `It is held back for ${countHours(held[0].hours)} and loses ${lost}.`;
  const hours = rangeOf(held.map((each) => each.hours), inHours);
  const time = `${hours} ${hours === "1" ? "hour" : "hours"}`;
  const each = `(${rangeOf(limits.map(({ mwh }) => mwh), inMwh)} MWh each)`;
  if (held.length === limits.length) return `They are held back for ${time} and lose ${lost} ${each}.`;
  return `${held.length} of them ${held.length === 1 ? "is" : "are"} held back, for ${time}. Together, they lose ${lost} ${each}.`;
}

/** 'If all that follow "solar" faced south (profile "solar south"), the loss would be 37 MWh, 5.63%.' Nothing if there would be none. */
function atWorst({ insteadOf, profile, inWords, mwh, percent }: HeldBackAtWorst): string[] {
  if (!isSome(mwh)) return [];
  return [`If all that follow "${insteadOf}" ${inWords} (profile "${profile}"), the loss would be ${inMwh(mwh)} MWh, ${short(percent)}%.`];
}

/**
 * A row about limits for each variant, if any of them has one. What flows into external grids is in the table about batteries, so
 * it is only here if there is none.
 */
export function compareLimits(variants: ReadonlyArray<{ readonly name: string; readonly result: TimeSeriesResult }>, hasBatteryTable: boolean): string[] {
  const all = variants.map(({ name, result }) => ({ name, result, limits: inUse(result), worst: result.heldBackAtWorst() }));
  if (all.every(({ limits }) => limits.length === 0)) return [];
  const known = all.find(({ worst }) => worst !== undefined)?.worst;
  return [
    "",
    [
      "variant", "limit on feed-in", "hours held back", "MWh lost", "% of what they could make", "MWh that each loses",
      ...(known === undefined ? [] : [`MWh lost if all that follow "${known.insteadOf}" ${known.inWords} (profile "${known.profile}")`]),
      ...(hasBatteryTable ? [] : ["highest MW into external grids"]),
    ].join(" | "),
    ...all.map(({ name, result, limits, worst }) => [
      name, ...limitCells(result, limits),
      ...(known === undefined ? [] : [worst === undefined ? (limits.length === 0 ? "0" : "-") : `${inMwh(worst.mwh)} (${short(worst.percent)}%)`]),
      ...(hasBatteryTable ? [] : [highestMw(result.highestPower.toExternalGridsMw)]),
    ].join(" | ")),
  ];
}

function limitCells(result: TimeSeriesResult, limits: readonly HeldBack[]): string[] {
  if (limits.length === 0) return ["none", "0", "0", "0", "0"];
  const hours = rangeOf(limits.map((each) => each.hours), inHours);
  const most = hours === "0" ? closest(limits) : undefined;
  return [
    `${limitsOf(result, limits)} of the size of ${limits.length} static ${limits.length === 1 ? "generator" : "generators"}`,
    `${hours}${most === undefined ? "" : ` (${most})`}`,
    inMwh(sumOf(limits, "mwh")), shareLost(limits), rangeOf(limits.map(({ mwh }) => mwh), inMwh),
  ];
}

/** What the limit of each static generator does. Those without one have no results of their own over time. */
export function limitTable({ network, heldBack = [] }: TimeSeriesResult): Table {
  const limits = new Map(heldBack.map((each) => [each.id, each]));
  return {
    title:
      "static generator, MWh that it makes, MWh lost to its limit, % of what it could make, hours held back, " +
      "limit in % of its size, highest % that would reach the grid without it, size MW",
    order: "that lose most",
    rows: Array.from(network.staticGenerators, (item) => {
      const name = item.name ?? describe(network, "Static generator", item);
      const limit = limits.get(item.id);
      if (limit === undefined) return { cells: [name, item.inService ? "no limit" : "out of service"], weight: -1 };
      const { mwh, couldMwh, percent, hours, highestPercent, sizeMw } = limit;
      const cells = [
        inMwh(couldMwh - mwh), inMwh(mwh), short(percent), inHours(hours), String(item.maxFeedInPercent),
        highestPercent === undefined ? "unknown" : short(highestPercent), sizeMw === undefined ? "unknown" : number(sizeMw),
      ];
      return { cells: [name, ...cells], weight: mwh };
    }),
  };
}

export const limitsCompared = (result: TimeSeriesResult): Compared => ({
  ...limitTable(result),
  title: "static generator: MWh lost to its limit (% of what it could make)",
  textOf: ([, makes, lost, percent]) => (lost === undefined ? makes : `${lost} (${percent}%)`),
});
