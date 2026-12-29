import { shortList } from "../checks/findings.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import { busName } from "../network/describe.ts";
import { closestNames } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { ShortCircuitBusResult, ShortCircuitResult } from "./result-types.ts";
import { number } from "./summarize.ts";
import { checkSwitchgear, type Switchgear } from "./switchgear.ts";

export interface ShortCircuitSummaryOptions {
  /** Names of buses to add to the table, or "buses" for a longer table. */
  show?: readonly string[] | undefined;
  /** What the switchgear can take, by voltage or by bus. The answer says where that is not enough. */
  switchgear?: readonly Switchgear[] | undefined;
}

const SHORT_TABLE = 30;
const LONGEST_TABLE = 100;
const MOST_LEVELS = 12;

/** Puts the currents into a few lines for an AI model or a log: what stands out, what was assumed, and a table. */
export function summarizeShortCircuit(
  network: Network, result: ShortCircuitResult, { show = [], switchgear = [] }: ShortCircuitSummaryOptions = {},
): string {
  const { fault, case: extreme, buses, assumptions, warnings } = result;
  const isMax = extreme === "max";
  // What matters most comes first: the highest currents for switchgear, and the lowest ones for protection.
  const fed = buses.filter(({ energised }) => energised);
  fed.sort((a, b) => (isMax ? b.ikssKa - a.ikssKa : a.ikssKa - b.ikssKa));
  const unfed = buses.filter(({ energised }) => !energised).map(({ id }) => busName(network, id));

  const phases = fault === "3ph" ? "three" : "two";
  const title = `The ${isMax ? "highest" : "lowest"} short-circuit currents after IEC 60909, for faults between ${phases} phases.`;
  const list = (heading: string, items: readonly string[]): string[] =>
    items.length === 0 ? [] : [heading, ...items.map((item) => `- ${item}`)];
  return [
    ...(warnings.length === 0 ? [`${title} No warnings.`] : list(`${title} Check this before you trust the numbers:`, warnings)),
    `Faults to earth are not included. ${isMax ? HIGHER_TO_EARTH : lowerToEarth(network, fed)}`,
    "",
    ...describeLevels(network, fed, isMax),
    ...(unfed.length === 0 ? [] : [`Nothing feeds a fault at ${shortList(unfed)}.`]),
    ...(switchgear.length === 0 ? [] : ["", ...list("Switchgear:", checkSwitchgear(network, result, switchgear))]),
    ...(assumptions.length === 0 ? [] : ["", ...list("Assumed, because the grid does not say it:", assumptions)]),
    "",
    ...writeTable(network, result, fed, show),
  ].join("\n");
}

const HIGHER_TO_EARTH = "Next to a transformer or grid with an earthed neutral point, they can have higher currents.";
const lowerToEarth = (network: Network, fed: readonly ShortCircuitBusResult[]): string =>
  fed.some(({ id }) => isLowVoltage(network.buses.get(id).vnKv))
    ? "They can have lower currents, so this does not say whether the fuses in a low-voltage grid trip."
    : "They can have lower currents.";

/** One line for each voltage. The buses are sorted by their current. */
function describeLevels(network: Network, fed: readonly ShortCircuitBusResult[], isMax: boolean): string[] {
  const kvOf = ({ id }: ShortCircuitBusResult): number => network.buses.get(id).vnKv;
  const at = (ka: number, { id }: ShortCircuitBusResult): string => `${number(ka)} kA at ${busName(network, id)}`;
  const levels = [...new Set(fed.map(kvOf))].sort((a, b) => b - a);
  const lines = levels.slice(0, MOST_LEVELS).map((kv) => {
    const here = fed.filter((bus) => kvOf(bus) === kv);
    const [first, last] = [here[0], here[here.length - 1]];
    const [low, high] = isMax ? [last, first] : [first, last];
    const sharpest = here.reduce((most, bus) => (bus.ipKa > most.ipKa ? bus : most));
    if (here.length === 1) return `${kv} kV: ${at(high.ikssKa, high)}${isMax ? `, with a peak of ${number(high.ipKa)} kA` : ""}.`;
    const peak = isMax ? `, with a peak of up to ${at(sharpest.ipKa, sharpest)}` : "";
    const isSame = number(low.ikssKa) === number(high.ikssKa);
    const range = isSame ? `${number(high.ikssKa)} kA at each` : `from ${at(low.ikssKa, low)} to ${at(high.ikssKa, high)}`;
    return `${kv} kV, ${here.length} buses: ${range}${peak}.`;
  });
  const left = levels.length - lines.length;
  if (left > 0) lines.push(left === 1 ? "The lowest voltage is left out here." : `The ${left} lowest voltages are left out here.`);
  return lines;
}

/** The first buses, and those that were asked for by name. */
function writeTable(
  network: Network, { fault, case: extreme, tkS, buses }: ShortCircuitResult, fed: readonly ShortCircuitBusResult[],
  show: readonly string[],
): string[] {
  const nameOf = ({ id }: ShortCircuitBusResult): string => busName(network, id);
  const row = (bus: ShortCircuitBusResult): string => {
    const currents = [bus.ikssKa, bus.ipKa, bus.ithKa, ...(bus.skssMva === undefined ? [] : [bus.skssMva])];
    return [nameOf(bus), network.buses.get(bus.id).vnKv, ...currents.map(number)].join(", ");
  };
  const shown = fed.slice(0, show.includes("buses") ? LONGEST_TABLE : SHORT_TABLE);
  const names = [...new Set(show)].filter((name) => name !== "buses");
  const others = fed.slice(shown.length).filter((bus) => names.includes(nameOf(bus)));
  const all = buses.map(nameOf);
  const unknown = names.filter((name) => !all.includes(name)).map((name) => {
    return `There is no bus named "${name}".${closestNames(name, all)}`;
  });

  const note: string[] = [];
  if (shown.length < fed.length) {
    const more = shown.length < LONGEST_TABLE ? ', or for "buses" to get more of them' : "";
    const which = extreme === "max" ? "highest" : "lowest";
    note.push(`The ${shown.length} of ${fed.length} buses with the ${which} currents. Ask for others by name${more}.`);
  }
  const columns = `bus, voltage kV, Ik'' kA, peak ip kA, Ith for ${tkS} s kA${fault === "3ph" ? ", Sk'' MVA" : ""}`;
  return [...note, columns, ...[...shown, ...others].map(row), ...(unknown.length === 0 ? [] : ["", ...unknown])];
}
