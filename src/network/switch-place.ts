import { busName, describe } from "./describe.ts";
import type { Switch } from "./equipment.ts";
import type { Network } from "./network.ts";

export interface SwitchPlace {
  /** Position of the line or transformer among all lines, followed by all transformers. */
  readonly branch: number;
  /** The high-voltage side of a transformer counts as its from end. */
  readonly end: "from" | "to";
}

/** Finds the end of the line or transformer where a switch is, or says why it cannot be there. */
export function placeOf(network: Network, { bus, line, transformer }: Switch): SwitchPlace | string {
  const { lines, transformers } = network;
  const found = line === undefined ? transformers.get(transformer!) : lines.get(line);
  const [from, to] = "hvBus" in found ? [found.hvBus, found.lvBus] : [found.fromBus, found.toBus];
  if (bus !== from && bus !== to) {
    const label = describe(network, "hvBus" in found ? "Transformer" : "Line", found);
    return `bus is ${busName(network, bus)}, but ${label} connects ${busName(network, from)} and ${busName(network, to)}.`;
  }
  return { branch: line ?? lines.size + transformer!, end: bus === from ? "from" : "to" };
}

/** What makes a switch impossible, if anything. Buses, lines and transformers can change after it was added. */
export function switchProblem(network: Network, item: Switch): string | undefined {
  const { bus, toBus, closed } = item;
  if (toBus === undefined) {
    const place = placeOf(network, item);
    return typeof place === "string" ? place : undefined;
  }
  const [a, b] = [network.buses.get(bus), network.buses.get(toBus)];
  if (!closed || !a.inService || !b.inService || a.vnKv === b.vnKv) return undefined;
  const ends = `${busName(network, bus)} (${a.vnKv} kV) and ${busName(network, toBus)} (${b.vnKv} kV)`;
  return `it joins ${ends}. That takes a transformer, or one of them has the wrong vnKv.`;
}
