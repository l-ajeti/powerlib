import { findSupply } from "../model/supply.ts";
import { meanWithoutValues, mwhPerYearOf } from "../network/average-power.ts";
import { describe } from "../network/describe.ts";
import { KIND_OF } from "../network/grid-json.ts";
import { nameForAll } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Profiles } from "../profiles/profiles.ts";
import type { Timetable } from "../profiles/timetable.ts";
import { highestLoadKa, powerLimits } from "./check-power.ts";
import { converted, convertedTwice, Findings, short, shortList } from "./findings.ts";

/** Values are usually shares of the highest power, so factors above this look like a power. */
const HIGHEST_FACTOR = 2;
/** Whoever gives exactly 1 kW or 1 W as pMw means that the values are in kW or W. */
const UNITS_MW: readonly number[] = [0.001, 0.000001];
/** Loads that need this many times as much energy as a usual one probably have their connected power as pMw. */
const MUCH_MORE = 3;
/** Nearly everything uses more than this in a year. Whoever gives less as mwhPerYear has probably converted kWh twice. */
const LEAST_MWH = 0.02;
/** Grids with less than this are too small for the mean of a whole country. */
const REGION_KV = 60;
const MINUTES_PER_DAY = 1440;
/** The highest voltage that homes have, and the name of their values. */
const [HOME_KV, HOME] = [1, "home"];

export interface ProfileWarnings {
  readonly messages: readonly string[];
  /** Loads and generators whose power is probably too large at every moment. The messages say why. */
  readonly tooLarge: readonly string[];
}

/** Warns about values over time that are probably something else than what they count as. */
export function checkProfiles(
  network: Network, sources: readonly Profiles[], { followers, columns, constant, unused }: Timetable,
): ProfileWarnings {
  const unlikely = new Findings();
  const tooLarge: string[] = [];
  const inService = <Item extends { inService: boolean }>(items: Iterable<Item>): Item[] => [...items].filter((item) => item.inService);
  const { lines, transformers, threeWindingTransformers } = network;
  const tooMuch = powerLimits(
    network, findSupply(network), inService(lines), inService(transformers), inService(threeWindingTransformers),
  );
  for (const { list, item, column, size, mwPerValue } of followers) {
    const { name, highest, values, source } = columns[column];
    // Nobody gave values for this battery.
    if (source < 0) continue;
    const label = describe(network, KIND_OF[list], item);
    const highestMw = Math.abs(mwPerValue * highest * item.scaling);
    const problem = tooMuch(item.bus, highestMw, highestLoadKa(network, item.bus));
    const isInUnit = UNITS_MW.includes(Math.abs(item.pMw)) && problem === undefined;
    if (size === "pMw" && Math.abs(mwPerValue * highest) > HIGHEST_FACTOR * Math.abs(item.pMw) && !isInUnit) {
      const text = `the values of "${name}" go up to ${short(highest)} and multiply its pMw, which makes ${short(highestMw)} MW.`;
      unlikely.add(`factor ${column}`, label, `${text} If they are a power, their name has to say so, as in "${name} (kW)".`);
      tooLarge.push(label);
    }
    const { mwhPerYear: usual, highestMw: most, several, one, local } = sources[source].typical?.[name] ?? {};
    const isSingle = Object.hasOwn(sources[source].single ?? {}, name);
    if (local !== undefined && network.buses.get(item.bus).vnKv < REGION_KV) {
      const text = `"${name}" is the mean of a whole country, so its peaks are too low for a single place.`;
      unlikely.add(`country ${name}`, label, `${text} These fit better: ${shortList(local.map((better) => `"${better}"`))}.`);
    }
    const isOneOfMany = one !== undefined && "phase" in item && item.phase !== undefined;
    if (isOneOfMany) {
      const text = `"${name}" is the mean of many, but equipment on a single phase is usually a single one.`;
      unlikely.add(`one ${name}`, label, `${text} "${one}" fits better.`);
    }
    const mw = item.pMw * item.scaling;
    if (most !== undefined && mw > most) {
      const isInKw = mw > 50 * most && mw <= 1000 * most;
      const unit = `It is in MW, so ${short(mw)} kW is ${converted(mw, 0.001)}.`;
      const better = several === undefined ? "" : ` If this is several at once, "${several}" has the mean of many.`;
      unlikely.add(`most ${name}`, label, `pMw is ${short(mw)}, but a usual "${name}" has up to ${most}.${isInKw ? ` ${unit}` : better}`);
      tooLarge.push(label);
    }
    const mwh = mwhPerYearOf(mwPerValue * columns[column].mean * item.scaling);
    if (list === "loads" && size === "pMw" && !isSingle && !isOneOfMany && usual !== undefined && mwh > MUCH_MORE * usual) {
      const text = `with "${name}" and pMw ${short(item.pMw)}, it uses ${short(mwh)} MWh a year. A usual one needs about ${usual}.`;
      unlikely.add(`usual ${name}`, label, `${text} If it is a single one, ${one === undefined ? "give it mwhPerYear" : `"${one}" fits better`}.`);
      tooLarge.push(label);
    }
    if (size !== "mwhPerYear" || !("mwhPerYear" in item)) continue;
    const days = (values.length * sources[source].stepMinutes) / MINUTES_PER_DAY;
    if (problem !== undefined) {
      const text = `mwhPerYear is ${item.mwhPerYear}, which takes up to ${short(highestMw)} MW, ${problem}.`;
      unlikely.add("energy", label, `${text} It is in MWh, so ${item.mwhPerYear} kWh is ${converted(item.mwhPerYear!, 0.001)}.`);
      tooLarge.push(label);
    } else if (item.mwhPerYear! > 0 && item.mwhPerYear! < LEAST_MWH) {
      unlikely.add("little energy", label, convertedTwice("mwhPerYear", item.mwhPerYear!, " in a whole year"));
    } else if (days > 1 && days < 360) {
      const text = `mwhPerYear counts the average of "${name}" as the average of a year, but the values only cover ${short(days)} days.`;
      unlikely.add(`part of a year ${column}`, label, text);
    }
  }
  const quote = (names: readonly string[]): string => shortList(names.map((name) => `"${name}"`));
  const messages = unlikely.messages;
  if (unused.length > 0) messages.push(`Nothing in the grid has the name of these values, so they are not used: ${quote(unused)}.`);
  if (!columns.some(({ source }) => source === 0)) {
    messages.push(`Nothing in the grid has the name of these values as its own name or profile: ${quote(Object.keys(sources[0].values))}.`);
  }

  // Whoever adds heat pumps to a village easily forgets that its homes need values as well.
  const sum = (powers: readonly number[]): number => powers.reduce((total, mw) => total + Math.abs(mw), 0);
  const still = constant.filter(({ list }) => list === "loads").map(({ item }) => ({ item, mw: meanWithoutValues(item) }));
  const moving = followers.filter(({ list }) => list === "loads");
  const mwStill = sum(still.map(({ mw }) => mw));
  const all = mwStill + sum(moving.map(({ item, column, mwPerValue }) => columns[column].mean * mwPerValue * item.scaling));
  const share = mwStill / all;
  if (share > 0.5) {
    const what = share === 1 ? "No load has values, so all of them draw" : `Loads without values draw ${short(share * 100)}% of the energy of all loads, with`;
    const atHomes = still.filter(({ item, mw }) => mw > 0 && network.buses.get(item.bus).vnKv <= HOME_KV);
    const advice = sum(atHomes.map(({ mw }) => mw)) > all / 2 ? ifTheyAreHomes(network, sources, atHomes) : undefined;
    messages.push(`${what} the same power day and night. ${advice ?? "If that should change over time, give them a profile."}`);
  }
  return { messages, tooLarge };
}

type Constant = Timetable["constant"][number]["item"];

/**
 * In most files, the homes only have their highest power, or that of one moment. If they draw it all year, even a good grid
 * looks too weak. Undefined if these loads need about as much as homes do.
 */
function ifTheyAreHomes(
  { loads }: Network, sources: readonly Profiles[], still: ReadonlyArray<{ readonly item: Constant; readonly mw: number }>,
): string | undefined {
  const usual = sources.flatMap(({ typical }) => typical?.[HOME]?.mwhPerYear ?? [])[0];
  const mwh = mwhPerYearOf(still.reduce((total, { mw }) => total + mw, 0) / still.length);
  if (usual === undefined || mwh <= MUCH_MORE * usual) return undefined;
  const ids = new Set(still.map(({ item }) => item.id));
  const others = [...loads].filter(({ id, inService, profile }) => !ids.has(id) && (inService || profile !== undefined));
  const name = nameForAll(still.map(({ item }) => item.name), others.map((load) => load.name));
  const advice = name === undefined
    ? `give each of them the profile "${HOME}" and mwhPerYear`
    : `give them a profile: loads [{"name": ${JSON.stringify(name)}, "profile": "${HOME}", "mwhPerYear": ${usual}}]`;
  return `That makes ${short(mwh)} MWh a year for each one at up to ${HOME_KV} kV, and a home needs about ${usual}. If they are homes, ` +
    `this is their highest power or that of one moment, and not the usual one. So ${advice}.`;
}
