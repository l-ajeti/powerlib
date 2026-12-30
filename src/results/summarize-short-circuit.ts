import { shortList } from "../checks/findings.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import { busName, describe } from "../network/describe.ts";
import { NetworkError } from "../network/errors.ts";
import { closestNames, listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Fault, ShortCircuitCurrents, ShortCircuitResult } from "./result-types.ts";
import { number } from "./summarize.ts";
import { checkSwitchgear, type Switchgear } from "./switchgear.ts";

export interface ShortCircuitSummaryOptions {
  /** Names of buses, or of lines with an open end, for a table with only those. Or "buses" for a longer table. */
  show?: readonly string[] | undefined;
  /** What the switchgear can take, by voltage or by bus. The answer says where that is not enough. */
  switchgear?: readonly Switchgear[] | undefined;
  /** What has to be known for faults to earth, if none of the results is about them for that reason. */
  missing?: readonly string[] | undefined;
}

const SHORT_TABLE = 30;
const LONGEST_TABLE = 100;
const MOST_LEVELS = 12;

export const FAULT_IN_WORDS: Readonly<Record<Fault, string>> = {
  "3ph": "between three phases",
  "2ph": "between two phases",
  "2ph-earth": "between two phases and earth",
  "1ph": "from one phase to earth",
};

/** Where a fault can be: at a bus or at the open end of a line. */
interface Place {
  /** The name of the bus or of the line. */
  readonly name: string;
  /** Such as 'open end of Line "Cable" at Village'. For a bus, it is only its name. */
  readonly label: string;
  readonly isBus: boolean;
  readonly vnKv: number;
  /** For each result, in the same order. */
  readonly currents: readonly ShortCircuitCurrents[];
}

/**
 * Puts the currents into a few lines for an AI model or a log: what stands out, what was assumed, and a table. It also takes
 * the results of several faults in the same grid, to show them side by side. The table has all currents of the first one.
 */
export function summarizeShortCircuit(
  network: Network, result: ShortCircuitResult | readonly ShortCircuitResult[],
  { show = [], switchgear = [], missing = [] }: ShortCircuitSummaryOptions = {},
): string {
  const results = "buses" in result ? [result] : result;
  const [{ case: extreme, buses }] = results;
  if (results.some((other) => other.case !== extreme)) {
    throw new NetworkError("The highest and the lowest currents need a summary of their own, but these results have both.");
  }
  const isMax = extreme === "max";
  const fed = placesIn(network, results);
  const unfed = buses.filter(({ energised }) => !energised).map(({ id }) => busName(network, id));

  const all = (texts: (result: ShortCircuitResult) => readonly string[]): string[] => [...new Set(results.flatMap(texts))];
  const [warnings, assumptions] = [all((item) => item.warnings), all((item) => item.assumptions)];
  // Whoever only asks about other places does without this data. It is the same for every kind of fault to earth.
  const partlyMissing = all((item) => item.missing);
  const unknownAt = fed.filter(({ currents }) => !currents.every(isKnown)).map(({ label }) => label);
  const faults = listed(results.map(({ fault }) => FAULT_IN_WORDS[fault]));
  const title = `The ${isMax ? "highest" : "lowest"} short-circuit currents after IEC 60909, for faults ${faults}.`;
  const hasEarthFault = results.some(({ fault }) => fault.includes("earth") || fault === "1ph");
  const why = missing.length === 0 ? "" : ", because data is missing";
  return [
    ...(warnings.length === 0 ? [`${title} No warnings.`] : list(`${title} Check this before you trust the numbers:`, warnings)),
    ...(hasEarthFault ? [] : [`Faults to earth are not included${why}. ${isMax ? HIGHER_TO_EARTH : lowerToEarth(fed)}`]),
    ...results.flatMap((item, i) => ["", ...describeFault(item, i, fed, results.length > 1)]),
    ...(unfed.length === 0 ? [] : [...(results.length > 1 ? [""] : []), `Nothing feeds a fault at ${shortList(unfed)}.`]),
    ...(missing.length === 0 ? [] : ["", ...list("Missing data for faults to earth:", missing)]),
    ...(partlyMissing.length === 0 ? [] : ["", ...list(`Missing data for faults to earth at ${shortList(unknownAt)}:`, partlyMissing)]),
    ...(switchgear.length === 0 ? [] : ["", ...list("Switchgear:", checkSwitchgear(network, results, switchgear))]),
    ...(assumptions.length === 0 ? [] : ["", ...list("Assumed, because the grid does not say it:", assumptions)]),
    "",
    ...writeTable(network, results, fed, show),
  ].join("\n");
}

const list = (heading: string, items: readonly string[]): string[] => [heading, ...items.map((item) => `- ${item}`)];

/** What matters most comes first: the highest currents for switchgear, and the lowest ones for protection. */
function placesIn(network: Network, results: readonly ShortCircuitResult[]): Place[] {
  const [{ case: extreme, buses, openEnds }] = results;
  const isMax = extreme === "max";
  const places = buses.flatMap(({ id, energised }, i): Place[] => {
    const name = busName(network, id);
    const currents = results.map((result) => result.buses[i]);
    return energised ? [{ name, label: name, isBus: true, vnKv: network.buses.get(id).vnKv, currents }] : [];
  });
  // The line itself lowers the current at its open end, so switchgear gets the most at a bus.
  for (const [i, end] of isMax ? [] : openEnds.entries()) {
    const line = describe(network, "Line", network.lines.get(end.id));
    const label = `open end of ${line} at ${busName(network, end.bus)}`;
    const currents = results.map((result) => result.openEnds[i]);
    places.push({ name: end.name ?? line, label, isBus: false, vnKv: network.buses.get(end.bus).vnKv, currents });
  }
  /** What is no short circuit comes last, and then the places where nothing is known. */
  const rank = ({ currents }: Place): { group: number; ka: number } => {
    const known = results.map(({ fault }, i) => ({ fault, ...currents[i] })).filter(isKnown);
    const strong = known.filter((item) => !isNoShortCircuit(item.fault, item));
    const all = (strong.length > 0 ? strong : known).map(({ ikssKa }) => ikssKa);
    return { group: strong.length > 0 ? 0 : known.length > 0 ? 1 : 2, ka: isMax ? -Math.max(0, ...all) : Math.min(Infinity, ...all) };
  };
  return places
    .map((place) => ({ place, ...rank(place) }))
    .sort((a, b) => a.group - b.group || (a.ka === b.ka ? 0 : a.ka - b.ka))
    .map(({ place }) => place);
}

const isKnown = ({ ikssKa }: ShortCircuitCurrents): boolean => !Number.isNaN(ikssKa);

/** Without an earthed star point, a fault from one phase to earth hardly has any current. */
const isNoShortCircuit = (fault: Fault, { isUnearthed }: ShortCircuitCurrents): boolean => fault === "1ph" && isUnearthed === true;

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
  const parts = [...(buses === 0 ? [] : [several(buses, "bus", "buses")]), ...(ends === 0 ? [] : [several(ends, "open line end", "open line ends")])];
  return parts.join(" and ");
}

/** The currents of one kind of fault, voltage by voltage. */
function describeFault(
  { fault, case: extreme }: ShortCircuitResult, index: number, fed: readonly Place[], isOneOfMany: boolean,
): string[] {
  const at = (ka: number, { label, isBus }: Place): string => `${number(ka)} kA at ${isBus ? "" : "the "}${label}`;
  const range = (places: readonly Place[], field: "ikssKa" | "ipKa" = "ikssKa"): { low: string; high: string; isSame: boolean } => {
    const sorted = [...places].sort((a, b) => a.currents[index][field] - b.currents[index][field]);
    // Of several with the same current, the first one in the table comes first here too.
    const [low, high] = [sorted[0], sorted.find((place) => place.currents[index][field] === sorted.at(-1)!.currents[index][field])!];
    const [lowKa, highKa] = [low, high].map((place) => place.currents[index][field]);
    return { low: at(lowKa, low), high: at(highKa, high), isSame: number(lowKa) === number(highKa) };
  };
  const describeRange = (places: readonly Place[]): string => {
    const { low, high, isSame } = range(places);
    if (places.length === 1) return high;
    return isSame ? `${number(places[0].currents[index].ikssKa)} kA at each` : `from ${low} to ${high}`;
  };

  const levels = [...new Set(fed.map(({ vnKv }) => vnKv))].sort((a, b) => b - a);
  const lines = levels.slice(0, MOST_LEVELS).flatMap((kv) => {
    const here = fed.filter(({ vnKv }) => vnKv === kv);
    const known = here.filter(({ currents }) => isKnown(currents[index]));
    const weak = known.filter(({ currents }) => isNoShortCircuit(fault, currents[index]));
    const strong = known.filter((place) => !weak.includes(place));
    const unknown = here.filter((place) => !known.includes(place));
    /** If a voltage takes several lines, each one says which buses it is about. The current of a single one names it anyway. */
    const which = (places: readonly Place[]): string => {
      if (places.length === 1 && (places !== unknown || here.length === 1)) return `${kv} kV`;
      const names = places.length < here.length ? ` (${shortList(places.map(({ label }) => label))})` : "";
      return `${kv} kV, ${count(places)}${names}`;
    };
    const texts: string[] = [];
    if (strong.length > 0) {
      const highest = range(strong, "ipKa").high;
      const peak = strong.length === 1 ? `, with a peak of ${number(strong[0].currents[index].ipKa)} kA` : `, with a peak of up to ${highest}`;
      texts.push(`${which(strong)}: ${describeRange(strong)}${extreme === "max" ? peak : ""}.`);
    }
    if (weak.length > 0) texts.push(`${which(weak)}: no short circuit, because ${NOT_EARTHED}. Current to earth: ${describeRange(weak)}.`);
    if (unknown.length > 0) texts.push(`${which(unknown)}: not known, because data is missing.`);
    return texts;
  });
  const left = levels.length - MOST_LEVELS;
  if (left > 0) lines.push(left === 1 ? "The lowest voltage is left out here." : `The ${left} lowest voltages are left out here.`);

  const hasWeak = fed.some(({ currents }) => isKnown(currents[index]) && isNoShortCircuit(fault, currents[index]));
  const words = FAULT_IN_WORDS[fault];
  return [
    ...(isOneOfMany ? list(`${words[0].toUpperCase()}${words.slice(1)}:`, lines) : lines),
    ...(hasWeak ? ["Where it is no short circuit, the grid can often stay in service for a while."] : []),
  ];
}

const NOT_EARTHED = "no star point is earthed there, or only through a coil";

/** The places that were asked for by name, or else the first ones. */
function writeTable(
  network: Network, results: readonly ShortCircuitResult[], fed: readonly Place[], show: readonly string[],
): string[] {
  const [{ fault, case: extreme, tkS, buses }, ...further] = results;
  const row = ({ label, vnKv, currents: [first, ...others] }: Place): string => {
    const { ikssKa, ipKa, ithKa, skssMva, ikEarthKa } = first;
    const cells = [ikssKa, ipKa, ithKa, skssMva, ikEarthKa, ...others.map((item) => item.ikssKa)].filter((value) => value !== undefined);
    return [label, vnKv, ...cells.map((value) => (Number.isNaN(value) ? "unknown" : number(value)))].join(", ");
  };
  const isLong = show.includes("buses");
  const names = [...new Set(show)].filter((name) => name !== "buses");
  const asked = fed.filter(({ name }) => names.includes(name));
  const first = !isLong && asked.length > 0 ? [] : fed.slice(0, isLong ? LONGEST_TABLE : SHORT_TABLE);
  const shown = [...first, ...asked.filter((place) => !first.includes(place))];
  const all = buses.map(({ id }) => busName(network, id));
  const unknown = names.filter((name) => !all.includes(name) && !fed.some((place) => place.name === name)).map((name) => {
    return `There is no bus named "${name}".${closestNames(name, all)}`;
  });

  const note: string[] = [];
  if (first.length > 0 && first.length < fed.length) {
    const more = isLong ? "" : ', or for "buses" to get more of them';
    const which = extreme === "max" ? "highest" : "lowest";
    note.push(`The ${first.length} of ${count(fed)} with the ${which} currents. Ask for others by name${more}.`);
  }
  const columns = [
    "bus", "voltage kV", "Ik'' kA", "peak ip kA", `Ith for ${tkS} s kA`,
    ...(fault === "3ph" ? ["Sk'' MVA"] : fault === "2ph-earth" ? ["into the earth kA"] : []),
    ...further.map((item) => `Ik'' ${FAULT_IN_WORDS[item.fault]} kA`),
  ];
  return [...note, columns.join(", "), ...shown.map(row), ...(unknown.length === 0 ? [] : ["", ...unknown])];
}
