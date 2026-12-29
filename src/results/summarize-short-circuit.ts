import { shortList } from "../checks/findings.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import { busName, describe } from "../network/describe.ts";
import { closestNames } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { ShortCircuitCurrents, ShortCircuitResult } from "./result-types.ts";
import { number } from "./summarize.ts";
import { checkSwitchgear, type Switchgear } from "./switchgear.ts";

export interface ShortCircuitSummaryOptions {
  /** Names of buses to add to the table, or of lines with an open end, or "buses" for a longer table. */
  show?: readonly string[] | undefined;
  /** What the switchgear can take, by voltage or by bus. The answer says where that is not enough. */
  switchgear?: readonly Switchgear[] | undefined;
}

const SHORT_TABLE = 30;
const LONGEST_TABLE = 100;
const MOST_LEVELS = 12;

/** Where a fault can be: at a bus or at the open end of a line. */
interface Place extends ShortCircuitCurrents {
  /** The name of the bus or of the line. */
  readonly name: string;
  /** Such as 'open end of Line "Cable" at Village'. For a bus, it is only its name. */
  readonly label: string;
  readonly isBus: boolean;
  readonly vnKv: number;
}

/** Puts the currents into a few lines for an AI model or a log: what stands out, what was assumed, and a table. */
export function summarizeShortCircuit(
  network: Network, result: ShortCircuitResult, { show = [], switchgear = [] }: ShortCircuitSummaryOptions = {},
): string {
  const { fault, case: extreme, buses, assumptions, warnings } = result;
  const isMax = extreme === "max";
  // What matters most comes first: the highest currents for switchgear, and the lowest ones for protection.
  const fed = placesIn(network, result).sort((a, b) => (isMax ? b.ikssKa - a.ikssKa : a.ikssKa - b.ikssKa));
  const unfed = buses.filter(({ energised }) => !energised).map(({ id }) => busName(network, id));

  const phases = fault === "3ph" ? "three" : "two";
  const title = `The ${isMax ? "highest" : "lowest"} short-circuit currents after IEC 60909, for faults between ${phases} phases.`;
  const list = (heading: string, items: readonly string[]): string[] =>
    items.length === 0 ? [] : [heading, ...items.map((item) => `- ${item}`)];
  return [
    ...(warnings.length === 0 ? [`${title} No warnings.`] : list(`${title} Check this before you trust the numbers:`, warnings)),
    `Faults to earth are not included. ${isMax ? HIGHER_TO_EARTH : lowerToEarth(fed)}`,
    "",
    ...describeLevels(fed, isMax),
    ...(unfed.length === 0 ? [] : [`Nothing feeds a fault at ${shortList(unfed)}.`]),
    ...(switchgear.length === 0 ? [] : ["", ...list("Switchgear:", checkSwitchgear(network, result, switchgear))]),
    ...(assumptions.length === 0 ? [] : ["", ...list("Assumed, because the grid does not say it:", assumptions)]),
    "",
    ...writeTable(network, result, fed, show),
  ].join("\n");
}

function placesIn(network: Network, { case: extreme, buses, openEnds }: ShortCircuitResult): Place[] {
  const atBuses = buses.filter(({ energised }) => energised).map((bus): Place => {
    const name = busName(network, bus.id);
    return { ...bus, name, label: name, isBus: true, vnKv: network.buses.get(bus.id).vnKv };
  });
  // The line itself lowers the current at its open end, so switchgear gets the most at a bus.
  if (extreme === "max") return atBuses;
  return [...atBuses, ...openEnds.map((end): Place => {
    const line = describe(network, "Line", network.lines.get(end.id));
    const label = `open end of ${line} at ${busName(network, end.bus)}`;
    return { ...end, name: end.name ?? line, label, isBus: false, vnKv: network.buses.get(end.bus).vnKv };
  })];
}

const HIGHER_TO_EARTH = "Next to a transformer or grid with an earthed neutral point, they can have higher currents.";
const lowerToEarth = (fed: readonly Place[]): string =>
  fed.some(({ vnKv }) => isLowVoltage(vnKv))
    ? "They can have lower currents, so this does not say whether the fuses in a low-voltage grid trip."
    : "They can have lower currents.";

/** "3 buses and 2 open line ends" */
function count(places: readonly Place[]): string {
  const buses = places.filter(({ isBus }) => isBus).length;
  const ends = places.length - buses;
  const several = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);
  return `${several(buses, "bus", "buses")}${ends === 0 ? "" : ` and ${several(ends, "open line end", "open line ends")}`}`;
}

/** One line for each voltage. The places are sorted by their current. */
function describeLevels(fed: readonly Place[], isMax: boolean): string[] {
  const at = (ka: number, { label, isBus }: Place): string => `${number(ka)} kA at ${isBus ? "" : "the "}${label}`;
  const levels = [...new Set(fed.map(({ vnKv }) => vnKv))].sort((a, b) => b - a);
  const lines = levels.slice(0, MOST_LEVELS).map((kv) => {
    const here = fed.filter(({ vnKv }) => vnKv === kv);
    const [first, last] = [here[0], here[here.length - 1]];
    const [low, high] = isMax ? [last, first] : [first, last];
    const sharpest = here.reduce((most, place) => (place.ipKa > most.ipKa ? place : most));
    if (here.length === 1) return `${kv} kV: ${at(high.ikssKa, high)}${isMax ? `, with a peak of ${number(high.ipKa)} kA` : ""}.`;
    const peak = isMax ? `, with a peak of up to ${at(sharpest.ipKa, sharpest)}` : "";
    const isSame = number(low.ikssKa) === number(high.ikssKa);
    const range = isSame ? `${number(high.ikssKa)} kA at each` : `from ${at(low.ikssKa, low)} to ${at(high.ikssKa, high)}`;
    return `${kv} kV, ${count(here)}: ${range}${peak}.`;
  });
  const left = levels.length - lines.length;
  if (left > 0) lines.push(left === 1 ? "The lowest voltage is left out here." : `The ${left} lowest voltages are left out here.`);
  return lines;
}

/** The first places, and those that were asked for by name. */
function writeTable(
  network: Network, { fault, case: extreme, tkS, buses }: ShortCircuitResult, fed: readonly Place[], show: readonly string[],
): string[] {
  const row = ({ label, vnKv, ikssKa, ipKa, ithKa, skssMva }: Place): string => {
    const currents = [ikssKa, ipKa, ithKa, ...(skssMva === undefined ? [] : [skssMva])];
    return [label, vnKv, ...currents.map(number)].join(", ");
  };
  const shown = fed.slice(0, show.includes("buses") ? LONGEST_TABLE : SHORT_TABLE);
  const names = [...new Set(show)].filter((name) => name !== "buses");
  const others = fed.slice(shown.length).filter(({ name }) => names.includes(name));
  const all = buses.map(({ id }) => busName(network, id));
  const unknown = names.filter((name) => !all.includes(name) && !fed.some((place) => place.name === name)).map((name) => {
    return `There is no bus named "${name}".${closestNames(name, all)}`;
  });

  const note: string[] = [];
  if (shown.length < fed.length) {
    const more = shown.length < LONGEST_TABLE ? ', or for "buses" to get more of them' : "";
    const which = extreme === "max" ? "highest" : "lowest";
    note.push(`The ${shown.length} of ${count(fed)} with the ${which} currents. Ask for others by name${more}.`);
  }
  const columns = `bus, voltage kV, Ik'' kA, peak ip kA, Ith for ${tkS} s kA${fault === "3ph" ? ", Sk'' MVA" : ""}`;
  return [...note, columns, ...[...shown, ...others].map(row), ...(unknown.length === 0 ? [] : ["", ...unknown])];
}
