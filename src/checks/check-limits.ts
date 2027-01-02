import { sizeMwOf } from "../model/feed-in-limits.ts";
import { describe } from "../network/describe.ts";
import type { StaticGenerator } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { Limited } from "../profiles/held-back.ts";
import type { Timetable } from "../profiles/timetable.ts";
import { busesWithSeveral } from "./check-batteries.ts";
import { converted, Findings, short, shortList } from "./findings.ts";

/** Whoever gives a limit this low as maxFeedInPercent probably means a share, such as 0.6 for 60%. */
const LEAST_PERCENT = 1;

interface LimitInUse {
  readonly item: StaticGenerator;
  /** What the limit is a share of. Infinity if nobody knows. */
  readonly sizeMw: number;
  readonly holdsBack: boolean;
}

/** Warns about limits on feed-in that do nothing at a single moment, or that hold back nearly everything. */
export function unlikelyLimitsIn(network: Network): string[] {
  const inUse = [...network.staticGenerators].filter(({ inService }) => inService);
  return unlikely(network, inUse.map((item) => ({ item, sizeMw: sizeMwOf(item), holdsBack: false })));
}

/** Warns about limits that are unlikely over time, or that hold back too little because several homes share them. */
export function checkLimits(network: Network, { limited, found }: Timetable): string[] {
  if (limited.length === 0) return [];
  const all = inOrder(limited);
  const several = busesWithSeveral(found);
  const shared = all.filter(({ item }) => several.has(item.bus));
  const text = `Several homes, or other loads of one kind, share a bus with ${namesOf(network, shared)}. The limit counts for all of them ` +
    "together, as in one building. If they are separate homes, that holds back too little, unless all have the same roof.";
  return [
    ...unlikely(network, all.map(({ item, sizeMw, could, does }) => ({ item, sizeMw, holdsBack: could !== does }))),
    ...(shared.length === 0 ? [] : [text]),
  ];
}

function unlikely(network: Network, limits: readonly LimitInUse[]): string[] {
  const findings = new Findings();
  for (const { item, sizeMw, holdsBack } of limits) {
    const percent = item.maxFeedInPercent;
    if (percent === undefined) continue;
    const add = (rule: string, text: string): void => findings.add(rule, describe(network, "Static generator", item), text);
    if (sizeMw === Infinity && percent > 0) add("size", "maxFeedInPercent does nothing, because its size is not known. Give it as pMw.");
    else if (percent > 0 && percent <= LEAST_PERCENT) {
      const meant = converted(percent, 100);
      add("share", `maxFeedInPercent is ${percent}, so hardly anything may reach the grid. It is in percent, so ${meant}% is ${meant}.`);
    } else if (percent > 100 && !holdsBack) {
      add("above 100", `maxFeedInPercent is ${percent}, which is more than it ever feeds in, so this limit does nothing.`);
    }
  }
  return findings.messages;
}

/** What limits go by if nothing says how large something is, or if there is no home at its bus. */
export function assumedForLimits(network: Network, limited: readonly Limited[]): string[] {
  const all = inOrder(limited);
  const guessed = all.filter(({ sizeFrom }) => sizeFrom === "highest power");
  const alone = all.filter(({ limit: { drawn } }) => drawn.alwaysMw === 0 && drawn.mwPerValue.size === 0);
  const sizes = [...new Set(guessed.map(({ sizeMw }) => sizeMw))].sort((a, b) => a - b);
  const range = [...new Set([sizes[0], sizes.at(-1)!].map((mw) => short(1000 * mw)))].join(" to ");
  return [
    ...(guessed.length === 0 ? [] : [
      `The size of ${namesOf(network, guessed)} is not known, so the limit goes by the highest power over time, ${range} kW. If you know it, give it as pMw.`,
    ]),
    ...(alone.length === 0 ? [] : [`Nothing draws power at the bus of ${namesOf(network, alone)}, so the limit counts for all the power made there.`]),
  ];
}

const inOrder = (limited: readonly Limited[]): Limited[] => [...limited].sort((a, b) => a.item.id - b.item.id);

const namesOf = (network: Network, limited: readonly Limited[]): string =>
  shortList(limited.map(({ item }) => describe(network, "Static generator", item)));
