import { short, shortList } from "../checks/findings.ts";
import { checker } from "../network/checker.ts";
import { busName } from "../network/describe.ts";
import { NetworkError } from "../network/errors.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { ShortCircuitBusResult, ShortCircuitResult } from "./result-types.ts";
import { number } from "./summarize.ts";

/** What switchgear can take, as its nameplate says, and where it is. */
export interface Switchgear {
  /** It is at all buses with this nominal voltage in kV. */
  vnKv?: number | undefined;
  /** It is at this bus. Without vnKv and bus, it is at all buses that no other switchgear is given for. */
  bus?: string | undefined;
  /** The current in kA that it can carry for a short time and switch off (rated short-time withstand current). */
  ikKa?: number | undefined;
  /** For how many seconds it can carry that current. Default 1. */
  tkS?: number | undefined;
  /** The first peak in kA that it can take (rated peak withstand current). */
  ipKa?: number | undefined;
}
const FIELDS = ["vnKv", "bus", "ikKa", "tkS", "ipKa"];
/** How many buses to name where it is not enough. */
const MOST_NAMES = 10;

/** Says for each switchgear whether it can take the currents at its buses. Each voltage gets a line of its own. */
export function checkSwitchgear(
  network: Network, result: ShortCircuitResult, switchgear: readonly Switchgear[],
): string[] {
  if (result.case !== "max" || result.fault !== "3ph") {
    throw new NetworkError('switchgear has to take the highest currents, so it only goes with case "max" and fault "3ph".');
  }
  const levels = [...new Set(Array.from(network.buses, ({ vnKv }) => vnKv))].sort((a, b) => b - a);
  switchgear.forEach((item, i) => {
    const check = checker(`switchgear[${i}]`, network);
    check.onlyKnown(item, FIELDS);
    const { bus, vnKv, ...ratings } = item;
    if (bus !== undefined) check.bus("bus", bus);
    else if (vnKv !== undefined && !levels.includes(vnKv)) {
      check.fail(`no bus has a vnKv of ${JSON.stringify(vnKv)}. This grid has ${listed(levels.map(String))} kV.`);
    }
    if (ratings.ikKa === undefined && ratings.ipKa === undefined) {
      check.fail("ikKa or ipKa is missing, the current in kA that it can take.");
    }
    for (const field of ["ikKa", "tkS", "ipKa"] as const) if (ratings[field] !== undefined) check.positive(field, ratings[field]);
    check.finish();
  });

  /** How precisely it says where it is. The most precise one counts for a bus. */
  const precision = ({ bus, vnKv }: Switchgear): number => (bus !== undefined ? 2 : vnKv !== undefined ? 1 : 0);
  const fits = ({ bus, vnKv }: Switchgear, id: ShortCircuitBusResult["id"]): boolean =>
    bus !== undefined ? network.buses.get(bus).id === id : vnKv === undefined || network.buses.get(id).vnKv === vnKv;
  const best = new Map(result.buses.map(({ id }) => {
    return [id, Math.max(...switchgear.map((item) => (fits(item, id) ? precision(item) : -1)))];
  }));
  return switchgear.flatMap((item) => {
    const buses = result.buses.filter(({ id }) => fits(item, id) && best.get(id) === precision(item));
    if (item.bus !== undefined) return [`${item.bus}, ${verdict(network, result.tkS, item, buses)}`];
    return levels.flatMap((kv) => {
      const here = buses.filter(({ id }) => network.buses.get(id).vnKv === kv);
      return here.length === 0 ? [] : [`${kv} kV, ${verdict(network, result.tkS, item, here)}`];
    });
  });
}

function verdict(
  network: Network, lastsS: number, { ikKa, tkS, ipKa }: Switchgear, buses: readonly ShortCircuitBusResult[],
): string {
  const ratedS = tkS ?? 1;
  /** A fault that lasts longer than it can carry its current has to be lower, so that the heat stays the same. */
  const carriesKa = (ikKa ?? Infinity) * Math.sqrt(Math.min(1, ratedS / lastsS));
  const forLonger = carriesKa === ikKa ? "" : `, so ${number(carriesKa)} kA for ${lastsS} s`;
  const ratings = [
    ...(ikKa === undefined ? [] : [`${ikKa} kA for ${ratedS} s${tkS === undefined ? " (assumed)" : ""}${forLonger}`]),
    ...(ipKa === undefined ? [] : [`a peak of ${ipKa} kA`]),
  ];
  const use = (bus: ShortCircuitBusResult): number =>
    Math.max(bus.ikssKa / (ikKa ?? Infinity), bus.ithKa / carriesKa, bus.ipKa / (ipKa ?? Infinity));
  const inWords = (bus: ShortCircuitBusResult): string => {
    const currents = [
      ...(ikKa === undefined ? [] : [`Ik'' ${number(bus.ikssKa)}`, `Ith ${number(bus.ithKa)}`]),
      ...(ipKa === undefined ? [] : [`ip ${number(bus.ipKa)}`]),
    ];
    return `${busName(network, bus.id)} (${currents.join(", ")} kA)`;
  };

  const sorted = buses.filter(({ energised }) => energised).sort((a, b) => use(b) - use(a));
  const tooHigh = sorted.filter((bus) => use(bus) > 1);
  const closest = sorted[tooHigh.length];
  const share = closest === undefined ? "" : `${short(use(closest) * 100)}% of what it can take`;
  let answer: string;
  if (sorted.length === 0) answer = "enough, because nothing feeds a fault there";
  else if (tooHigh.length > 0) {
    const where = sorted.length === 1 ? "for" : `at ${tooHigh.length} of ${sorted.length} buses:`;
    const reach = sorted.length - tooHigh.length === 1 ? "The other one reaches" : "The others reach at most";
    const others = closest === undefined ? "" : `. ${reach} ${share}`;
    answer = `NOT enough ${where} ${shortList(tooHigh.map(inWords), MOST_NAMES)}${others}`;
  } else if (sorted.length === 1) answer = `enough for ${inWords(closest)}, ${share}`;
  else answer = `enough at ${sorted.length === 2 ? "both" : `all ${sorted.length}`} buses. The highest is ${inWords(closest)}, ${share}`;
  const missing = ikKa === undefined ? "the current that it can carry and switch off (ikKa)" : "the peak that it can take (ipKa)";
  const unchecked = ikKa === undefined || ipKa === undefined ? ` Not checked, because it is not given: ${missing}.` : "";
  return `${listed(ratings)}: ${answer}.${unchecked}`;
}
