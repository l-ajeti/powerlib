import { short } from "../checks/findings.ts";
import { describe } from "../network/describe.ts";
import type { Load } from "../network/equipment.ts";
import { listed } from "../network/names.ts";
import { number, type Table } from "./summarize.ts";
import type { Compared } from "./summarize-variants.ts";
import { countHours, highestMw, inHours, inMwh, isSome } from "./time-in-words.ts";
import type { HeldBack, HeldBackByDirection, TimeSeriesResult } from "./time-series-types.ts";

/** One static generator can stand for many roofs. The roof of a home is hardly ever larger than this. */
const MOST_ON_ONE_ROOF_MW = 0.03;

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

/** The range for those without a battery, and the one for those with a battery. Or only one if that makes no difference. */
function byBattery(
  { network }: TimeSeriesResult, limits: readonly HeldBack[], field: "hours" | "mwh", write: (value: number) => string,
): readonly [usual: string, withBattery?: string] {
  const buses = new Set([...network.batteries].filter(({ inService }) => inService).map(({ bus }) => bus));
  const isThere = ({ id }: HeldBack): boolean => buses.has(network.staticGenerators.get(id).bus);
  const [without, withBattery] = [limits.filter((each) => !isThere(each)), limits.filter(isThere)]
    .map((these) => (these.length === 0 ? undefined : rangeOf(these.map((each) => each[field]), write)));
  if (without === undefined || withBattery === undefined) return [(without ?? withBattery)!];
  return without === withBattery ? [without] : [without, withBattery];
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
  return [[`Limit on feed-in: ${who} ${may}.`, whatTheyLose(result, limits), ...ifFacingOneWay(result, limits)].join(" ")];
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

function whatTheyLose(result: TimeSeriesResult, limits: readonly HeldBack[]): string {
  const isOne = limits.length === 1;
  const held = limits.filter(({ hours }) => hours > 0);
  if (held.length === 0) {
    const most = closest(limits);
    return `${isOne ? "It is" : "They are"} never held back${most === undefined ? "" : `, because ${most}`}.`;
  }
  const lost = `${inMwh(sumOf(limits, "mwh"))} MWh, ${shareLost(limits)}% of what ${isOne ? "it" : "they"} could make`;
  if (isOne) return `It is held back for ${countHours(held[0].hours)} and loses ${lost}.`;
  const [hours, hoursWith] = byBattery(result, held, "hours", inHours);
  const [mwh, mwhWith] = byBattery(result, limits, "mwh", inMwh);
  const time = `${hours} ${hours === "1" ? "hour" : "hours"}${hoursWith === undefined ? "" : ` (${hoursWith} with a battery)`}`;
  const each = `(${mwh} MWh each${mwhWith === undefined ? "" : `, ${mwhWith} with a battery`})`;
  if (held.length === limits.length) return `They are held back for ${time} and lose ${lost} ${each}.`;
  return `${held.length} of them ${held.length === 1 ? "is" : "are"} held back, for ${time}. Together, they lose ${lost} ${each}.`;
}

type Loss = Pick<HeldBack, "mwh" | "percent">;
type Direction = HeldBackByDirection["directions"][number];
/** The way in which they would lose most. */
const worstOf = (directions: readonly Direction[]): Direction => directions.reduce((worst, each) => (each.mwh > worst.mwh ? each : worst));
const allFacing = (who: string, { facing, profile }: Direction): string => `all ${who} faced ${facing} (profile "${profile}")`;
const facingEvenly = ({ insteadOf, directions }: HeldBackByDirection): string =>
  `each roof that follows "${insteadOf}" faced one way, the same number ${listed(directions.map(({ facing }) => facing))}`;

/** What they would lose if the same number faced each way. Undefined if there are not enough roofs. A large one probably stands for many. */
function lossIfEvenly({ network }: TimeSeriesResult, limits: readonly HeldBack[], { insteadOf, directions, evenly }: HeldBackByDirection): Loss | undefined {
  const these = limits.filter(({ id }) => network.staticGenerators.get(id).profile === insteadOf);
  return these.length >= directions.length || these.some(({ sizeMw = 0 }) => sizeMw > MOST_ON_ONE_ROOF_MW) ? evenly : undefined;
}

/** What they would lose if each roof faced one way, which the mean of several ways hides. Nothing if that would lose nothing either. */
function ifFacingOneWay(result: TimeSeriesResult, limits: readonly HeldBack[]): string[] {
  const other = result.heldBackByDirection();
  const worst = other && worstOf(other.directions);
  if (other === undefined || worst === undefined || !isSome(worst.mwh)) return [];
  const inWords = ({ mwh, percent }: Loss): string => `${inMwh(mwh)} MWh, ${short(percent)}%`;
  const evenly = lossIfEvenly(result, limits, other);
  if (evenly === undefined) return [`If ${allFacing(`that follow "${other.insteadOf}"`, worst)}, the loss would be ${inWords(worst)}.`];
  return [`If ${facingEvenly(other)}, the loss would be ${inWords(evenly)}.`, `If ${allFacing("of them", worst)}, it would be ${inWords(worst)}.`];
}

interface Limited {
  readonly name: string;
  readonly result: TimeSeriesResult;
  readonly limits: readonly HeldBack[];
  readonly other: HeldBackByDirection | undefined;
}

/**
 * A row about limits for each variant, if any of them has one. What flows into external grids is in the table about batteries, so
 * it is only here if there is none.
 */
export function compareLimits(variants: ReadonlyArray<{ readonly name: string; readonly result: TimeSeriesResult }>, hasBatteryTable: boolean): string[] {
  const all = variants.map(({ name, result }) => ({ name, result, limits: inUse(result), other: result.heldBackByDirection() }));
  if (all.every(({ limits }) => limits.length === 0)) return [];
  const columns = [
    ...columnsByDirection(all),
    ...(hasBatteryTable ? [] : [{ title: "highest MW into external grids", cellOf: ({ result }: Limited) => highestMw(result.highestPower.toExternalGridsMw) }]),
  ];
  const titles = ["variant", "limit on feed-in", "hours held back", "MWh lost", "% of what they could make", "MWh that each loses"];
  return [
    "",
    [...titles, ...columns.map(({ title }) => title)].join(" | "),
    ...all.map((each) => [each.name, ...limitCells(each.result, each.limits), ...columns.map(({ cellOf }) => cellOf(each))].join(" | ")),
  ];
}

/** What the variants would lose if each roof faced one way. */
function columnsByDirection(all: readonly Limited[]): Array<{ title: string; cellOf: (each: Limited) => string }> {
  const known = all.flatMap(({ other }) => other ?? []);
  if (known.length === 0) return [];
  const column = (title: string, lossOf: (other: HeldBackByDirection) => Loss | undefined) => ({
    title: `MWh lost if ${title}`,
    cellOf({ limits, other }: Limited): string {
      if (limits.length === 0) return "0";
      const loss = other && lossOf(other);
      return loss === undefined ? "-" : `${inMwh(loss.mwh)} (${short(loss.percent)}%)`;
    },
  });
  // All rows have to be about the same way.
  const worst = worstOf(known.flatMap(({ directions }) => directions));
  const enough = all.find(({ result, limits, other }) => other !== undefined && lossIfEvenly(result, limits, other) !== undefined)?.other;
  return [
    ...(enough === undefined ? [] : [column(facingEvenly(enough), ({ evenly }) => evenly)]),
    column(allFacing(`that follow "${known[0].insteadOf}"`, worst), ({ directions }) => directions.find(({ profile }) => profile === worst.profile)),
  ];
}

function limitCells(result: TimeSeriesResult, limits: readonly HeldBack[]): string[] {
  if (limits.length === 0) return ["none", "0", "0", "0", "0"];
  const [hours, each] = [byBattery(result, limits, "hours", inHours), byBattery(result, limits, "mwh", inMwh)]
    .map(([usual, withBattery]) => (withBattery === undefined ? usual : `${usual} (${withBattery} with a battery)`));
  const most = hours === "0" ? closest(limits) : undefined;
  return [
    `${limitsOf(result, limits)} of the size of ${limits.length} static ${limits.length === 1 ? "generator" : "generators"}`,
    `${hours}${most === undefined ? "" : ` (${most})`}`,
    inMwh(sumOf(limits, "mwh")), shareLost(limits), each,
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
