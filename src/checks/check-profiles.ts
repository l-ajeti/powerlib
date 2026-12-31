import { findSupply } from "../model/supply.ts";
import { describe } from "../network/describe.ts";
import { KIND_OF } from "../network/grid-json.ts";
import type { Network } from "../network/network.ts";
import type { Profiles } from "../profiles/profiles.ts";
import type { Timetable } from "../profiles/timetable.ts";
import { highestLoadKa, powerLimits } from "./check-power.ts";
import { converted, Findings, short, shortList } from "./findings.ts";

/** Values are usually shares of the highest power, so factors above this look like a power. */
const HIGHEST_FACTOR = 2;
const MINUTES_PER_DAY = 1440;

export interface ProfileWarnings {
  readonly messages: readonly string[];
  /** Loads and generators whose power is probably too large at every moment. The messages say why. */
  readonly tooLarge: readonly string[];
}

/** Warns about values over time that are probably something else than what they count as. */
export function checkProfiles(
  network: Network, sources: readonly Profiles[], { followers, columns, unused }: Timetable,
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
    const label = describe(network, KIND_OF[list], item);
    if (size === "pMw" && Math.abs(mwPerValue * highest) > HIGHEST_FACTOR * Math.abs(item.pMw)) {
      const text = `the values of "${name}" multiply its pMw, but they go up to ${short(highest)}.`;
      unlikely.add(`factor ${column}`, label, `${text} If they are a power, their name has to say so, as in "${name} (kW)".`);
      tooLarge.push(label);
    }
    if (size !== "mwhPerYear" || !("mwhPerYear" in item)) continue;
    const highestMw = Math.abs(mwPerValue * highest * item.scaling);
    const problem = tooMuch(item.bus, highestMw, highestLoadKa(network, item.bus));
    const days = (values.length * sources[source].stepMinutes) / MINUTES_PER_DAY;
    if (problem !== undefined) {
      const text = `mwhPerYear is ${item.mwhPerYear}, which takes up to ${short(highestMw)} MW, ${problem}.`;
      unlikely.add("energy", label, `${text} It is in MWh, so ${item.mwhPerYear} kWh is ${converted(item.mwhPerYear!, 0.001)}.`);
      tooLarge.push(label);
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
  return { messages, tooLarge };
}
