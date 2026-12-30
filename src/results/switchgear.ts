import { short, shortList } from "../checks/findings.ts";
import { USUAL } from "../model/short-circuit-case.ts";
import { gridImpedance } from "../model/short-circuit-sources.ts";
import { checker } from "../network/checker.ts";
import { busName } from "../network/describe.ts";
import type { BusId } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Fault, ShortCircuitCurrents, ShortCircuitResult } from "./result-types.ts";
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

/** The currents of one kind of fault at a bus. */
type AtBus = ShortCircuitCurrents & {
  readonly id: BusId;
  readonly fault: Fault;
  /** The first peak if external grids have no resistance, where that is only assumed. */
  readonly highestPeakKa: number;
};

/**
 * Says for each switchgear whether it can take the currents at its buses. Each voltage gets a line of its own. With several
 * results, the fault counts that is the worst for the switchgear.
 */
export function checkSwitchgear(
  network: Network, results: readonly ShortCircuitResult[], switchgear: readonly Switchgear[],
): string[] {
  const [{ case: extreme, tkS, lvTolPercent, buses: all }] = results;
  if (extreme !== "max" || !results.some(({ fault }) => fault === "3ph")) {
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
  const fits = ({ bus, vnKv }: Switchgear, id: BusId): boolean =>
    bus !== undefined ? network.buses.get(bus).id === id : vnKv === undefined || network.buses.get(id).vnKv === vnKv;
  const best = new Map(all.map(({ id }) => {
    return [id, Math.max(...switchgear.map((item) => (fits(item, id) ? precision(item) : -1)))];
  }));
  /** The largest resistance that was only assumed for an external grid, in ohm at 1 kV. */
  const assumedOhm = Math.max(0, ...[...network.externalGrids].map((grid) => {
    const { inService, vnKv } = network.buses.get(grid.bus);
    const isAssumed = grid.inService && inService && grid.rxMax === undefined;
    return isAssumed ? gridImpedance(network, grid, { extreme, lvTolPercent }).r / vnKv ** 2 : 0;
  }));
  const faultsAt = (ids: readonly BusId[]): AtBus[][] => {
    return ids.filter((id) => all[id].energised).map((id) => {
      const rOhm = assumedOhm * network.buses.get(id).vnKv ** 2;
      return results.map(({ fault, buses }) => ({ ...buses[id], fault, highestPeakKa: peakWithout(rOhm, buses[id]) }));
    });
  };
  return switchgear.flatMap((item) => {
    const ids = all.map(({ id }) => id).filter((id) => fits(item, id) && best.get(id) === precision(item));
    if (item.bus !== undefined) return [`${item.bus}, ${verdict(network, tkS, item, faultsAt(ids))}`];
    return levels.flatMap((kv) => {
      const here = ids.filter((id) => network.buses.get(id).vnKv === kv);
      return here.length === 0 ? [] : [`${kv} kV, ${verdict(network, tkS, item, faultsAt(here))}`];
    });
  });
}

const PREFIX: Readonly<Record<Fault, string>> = {
  "3ph": "", "2ph": "two phases: ", "2ph-earth": "two phases to earth: ", "1ph": "one phase to earth: ",
};

/** The buses are those that something feeds. For each one, there are the currents of all kinds of fault. */
function verdict(
  network: Network, lastsS: number, { ikKa, tkS, ipKa }: Switchgear, buses: ReadonlyArray<readonly AtBus[]>,
): string {
  const ratedS = tkS ?? 1;
  /** A fault that lasts longer than it can carry its current has to be lower, so that the heat stays the same. */
  const carriesKa = (ikKa ?? Infinity) * Math.sqrt(Math.min(1, ratedS / lastsS));
  const forLonger = carriesKa === ikKa ? "" : `, so ${number(carriesKa)} kA for ${lastsS} s`;
  const ratings = [
    ...(ikKa === undefined ? [] : [`${ikKa} kA for ${ratedS} s${tkS === undefined ? " (assumed)" : ""}${forLonger}`]),
    ...(ipKa === undefined ? [] : [`a peak of ${ipKa} kA`]),
  ];
  const use = (at: AtBus): number =>
    Math.max(at.ikssKa / (ikKa ?? Infinity), at.ithKa / carriesKa, at.ipKa / (ipKa ?? Infinity));
  const inWords = (at: AtBus): string => {
    const currents = [
      ...(ikKa === undefined ? [] : [`Ik'' ${number(at.ikssKa)}`, `Ith ${number(at.ithKa)}`]),
      ...(ipKa === undefined ? [] : [`ip ${number(at.ipKa)}`]),
    ];
    return `${busName(network, at.id)} (${PREFIX[at.fault]}${currents.join(", ")} kA)`;
  };

  // The worst fault at each bus. Currents that are not known cannot count, which is said below.
  const known = buses.map((faults) => faults.filter(({ ikssKa }) => !Number.isNaN(ikssKa)));
  const sorted = known.map((faults) => faults.reduce((most, at) => (use(at) > use(most) ? at : most))).sort((a, b) => use(b) - use(a));
  const tooHigh = sorted.filter((at) => use(at) > 1);
  const isDoubtful = known.some((faults) => {
    return faults.every((at) => use(at) <= 1) && faults.some(({ highestPeakKa }) => highestPeakKa > (ipKa ?? Infinity));
  });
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
  const unknown = known.filter((faults, i) => faults.length < buses[i].length).length;
  const where = unknown === buses.length ? "" : ` at ${unknown} of them`;
  const withoutEarth = unknown === 0 ? "" : ` Faults to earth are not checked${where}, because data is missing.`;
  const doubt = isDoubtful ? ` With a lower rxMax than the assumed ${USUAL.rx}, the peak can be too high.` : "";
  return `${listed(ratings)}: ${answer}.${doubt}${unchecked}${withoutEarth}`;
}

/**
 * About how high the first peak would be with less resistance on the way. The part of the peak that fades goes with
 * exp(-3 R/X), and the current before it with the impedance. An external grid without resistance has a little more reactance,
 * because its short-circuit power stays the same.
 */
function peakWithout(rOhm: number, { ikssKa, ipKa, rkOhm, xkOhm }: ShortCircuitCurrents): number {
  if (rOhm === 0) return ipKa;
  const r = Math.max(0, rkOhm - rOhm);
  const x = xkOhm + ((rkOhm - r) * (Math.hypot(1, USUAL.rx) - 1)) / USUAL.rx;
  const steadyKa = Math.SQRT2 * ikssKa;
  const peakKa = 1.02 * steadyKa + (ipKa - 1.02 * steadyKa) * Math.exp(3 * (rkOhm / xkOhm - r / x));
  return (Math.min(2 * steadyKa, peakKa) * Math.hypot(rkOhm, xkOhm)) / Math.hypot(r, x);
}
