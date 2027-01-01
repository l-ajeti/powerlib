import { short } from "../checks/findings.ts";
import { describe } from "../network/describe.ts";
import type { Battery } from "../network/equipment.ts";
import { listed } from "../network/names.ts";
import { number, type Table } from "./summarize.ts";
import type { Compared } from "./summarize-variants.ts";
import { inMwh, isSome, on, withoutDayOf } from "./time-in-words.ts";
import type { Extreme, TimeSeriesResult } from "./time-series-types.ts";

const WORST = ["highest loading", "lowest voltage", "highest voltage"] as const;
/** When it matters most what batteries do. Undefined for a voltage that never changes, such as that of an external grid. */
export type WorstMoments = Readonly<Record<(typeof WORST)[number], Extreme | undefined>>;

interface OverTime {
  readonly result: TimeSeriesResult;
  readonly worst: WorstMoments;
}

/** Those that can do something. Without supply, they do nothing. */
const inUse = ({ network, buses }: TimeSeriesResult): Battery[] =>
  [...network.batteries].filter(({ inService, bus }) => inService && buses[bus].highest !== undefined);

/**
 * What batteries do over this time: how often they are full, what they do at the worst moments, and how much of their solar
 * power homes use themselves.
 */
export function batteryLine({ result, worst }: OverTime): string[] {
  const batteries = inUse(result);
  if (batteries.length === 0) return [];
  const capacity = batteries.reduce((sum, { capacityMwh }) => sum + capacityMwh, 0);
  const moments = new Map<number, { at: Extreme; names: string[] }>();
  for (const name of WORST) {
    const at = worst[name];
    if (at !== undefined) moments.set(at.step, { at, names: [...(moments.get(at.step)?.names ?? []), name] });
  }
  const they = batteries.length === 1 ? "it" : "they";
  return [[
    `Batteries: ${batteries.length} with ${number(capacity)} MWh${daysFullIn(result, batteries)}.`,
    ...Array.from(moments.values(), ({ at, names }) => `At the ${listed(names)}, ${on(at)}, ${they} ${whatTheyDo(result, batteries, at)}.`),
    ...ownUseLine(result, batteries),
  ].join(" ")];
}

/** ", full on 168 days", or ", full on 151 to 170 days" if they are different. Nothing if nobody knows what they hold. */
function daysFullIn(result: TimeSeriesResult, batteries: readonly Battery[]): string {
  const days = batteries.flatMap(({ id }) => result.battery(id).daysFull ?? []);
  if (days.length === 0) return "";
  const [fewest, most] = [Math.min(...days), Math.max(...days)];
  if (most === 0) return ", never full";
  return `, full on ${fewest === most ? "" : `${fewest} to `}${most} ${most === 1 ? "day" : "days"}`;
}

/**
 * What all batteries together do at one moment, such as "do nothing (full since 10:00)" or "draw 0.0531 MW (62% full)". This
 * says best why they help at the worst moment, or why they do not.
 */
function whatTheyDo(result: TimeSeriesResult, batteries: readonly Battery[], at: Extreme): string {
  const then = result.networkAt(at.step).batteries;
  const mw = batteries.reduce((sum, { id }) => sum + then.get(id).pMw!, 0);
  const s = batteries.length === 1 ? "s" : "";
  const does = isSome(mw) ? `${mw > 0 ? `draw${s}` : `feed${s} in`} ${number(Math.abs(mw))} MW` : `do${s && "es"} nothing`;
  const full = howFull(result, batteries, at);
  return full === undefined ? does : `${does} (${full})`;
}

/** Such as "full since 10:00", "62% full" or "empty". Undefined if all have values of their own, because nobody knows it then. */
function howFull(result: TimeSeriesResult, batteries: readonly Battery[], { step, time }: Extreme): string | undefined {
  const known = batteries.flatMap(({ id, capacityMwh }) => {
    const { contentAt, fullSince } = result.battery(id);
    const content = contentAt(step);
    return content === undefined ? [] : [{ content, capacityMwh, since: fullSince(step) }];
  });
  if (known.length === 0) return undefined;
  // If they did not get full at the same time, this is when the last one did.
  const since = known.flatMap((battery) => battery.since ?? []).sort((a, b) => b.step - a.step);
  if (since.length === known.length) return `full since ${withoutDayOf(time, since[0].time)}`;
  const sum = (field: "content" | "capacityMwh"): number => known.reduce((total, battery) => total + battery[field], 0);
  const share = sum("content") / sum("capacityMwh");
  return isSome(share) ? `${short(100 * share)}% full` : "empty";
}

/** What share of their solar power all homes use themselves, and those with a battery, if not all have one. */
function ownUseOf(result: TimeSeriesResult, batteries: readonly Battery[]): { all: string; withBattery?: string; homes: number } | undefined {
  const all = result.ownUse();
  if (all === undefined) return undefined;
  const some = batteries.length === 0 ? undefined : result.ownUse(batteries.map(({ bus }) => bus));
  const isShare = some !== undefined && some.homes < all.homes;
  return { all: short(all.percent), homes: all.homes, ...(isShare && { withBattery: short(some.percent) }) };
}

function ownUseLine(result: TimeSeriesResult, batteries: readonly Battery[]): string[] {
  const own = ownUseOf(result, batteries);
  if (own === undefined) return [];
  if (own.homes === 1) return [`The home uses ${own.all}% of its solar power itself.`];
  return [`Homes use ${own.all}% of their solar power themselves${own.withBattery ? `, and those with a battery ${own.withBattery}%` : ""}.`];
}

/** A row about batteries for each variant, if any of them has some. It also says for the others what batteries could change. */
export function compareBatteries(variants: ReadonlyArray<OverTime & { readonly name: string }>): string[] {
  const all = variants.map((variant) => ({ ...variant, batteries: inUse(variant.result) }));
  if (all.every(({ batteries }) => batteries.length === 0)) return [];
  const power = (peak: Extreme | undefined): string => (peak && isSome(peak.value) ? `${number(peak.value)} ${on(peak)}` : "0");
  const energy = (mwh: number | undefined): string => (mwh === undefined ? "-" : inMwh(mwh));
  return [
    "",
    [
      "variant", "highest MW from external grids", "highest MW into them", "MWh into batteries", "MWh out of them",
      "% of their solar power that homes use themselves", ...WORST.map((name) => `batteries at the ${name}`),
    ].join(" | "),
    ...all.map(({ name, result, worst, batteries }) => {
      const { energy: { toBatteriesMwh, fromBatteriesMwh }, highestPower: { fromExternalGridsMw, toExternalGridsMw } } = result;
      const own = ownUseOf(result, batteries);
      const use = own === undefined ? "-" : `${own.all}${own.withBattery ? ` (${own.withBattery} with a battery)` : ""}`;
      // The highest loading and the highest voltage are often at the same moment.
      const known = new Map<number, string>();
      const moments = WORST.map((kind) => {
        const at = worst[kind];
        if (batteries.length === 0 || at === undefined) return "-";
        if (!known.has(at.step)) known.set(at.step, whatTheyDo(result, batteries, at));
        return known.get(at.step)!;
      });
      return [name, power(fromExternalGridsMw), power(toExternalGridsMw), energy(toBatteriesMwh), energy(fromBatteriesMwh), use, ...moments].join(" | ");
    }),
  ];
}

/** What each battery does. */
export const batteryTable = ({ network, batteries = [] }: TimeSeriesResult): Table => ({
  title: "battery, MWh into it, MWh out of it, days on which it is full",
  order: "that take in most",
  rows: batteries.map(({ id, chargedMwh, dischargedMwh, daysFull }) => {
    const battery = network.batteries.get(id);
    const cells = battery.inService ? [inMwh(chargedMwh), inMwh(dischargedMwh), String(daysFull ?? "unknown")] : ["out of service"];
    return { cells: [battery.name ?? describe(network, "Battery", battery), ...cells], weight: chargedMwh };
  }),
});

export const batteriesCompared = (result: TimeSeriesResult): Compared => ({
  ...batteryTable(result),
  title: "battery: MWh in / out (days on which it is full)",
  textOf: ([, into, out, days]) => (out === undefined ? into : `${into} / ${out} (${days})`),
});
