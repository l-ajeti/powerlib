import { busName, describe } from "./describe.ts";
import type { BusId, Switch } from "./equipment.ts";
import { listed } from "./names.ts";
import type { Network } from "./network.ts";

/** What makes a switch impossible, if anything. Buses, lines and transformers can change after it was added. */
export function switchProblem(network: Network, item: Switch): string | undefined {
  const { bus, toBus, closed } = item;
  if (toBus === undefined) return notAtBus(network, item);
  const [a, b] = [network.buses.get(bus), network.buses.get(toBus)];
  if (!closed || !a.inService || !b.inService || a.vnKv === b.vnKv) return undefined;
  const ends = `${busName(network, bus)} (${a.vnKv} kV) and ${busName(network, toBus)} (${b.vnKv} kV)`;
  return `it joins ${ends}. That takes a transformer, or one of them has the wrong vnKv.`;
}

/** Says so if the line or transformer of a switch does not end at its bus. */
export function notAtBus(network: Network, item: Switch): string | undefined {
  const { label, ends } = elementOf(network, item);
  if (ends.includes(item.bus)) return undefined;
  return `bus is ${busName(network, item.bus)}, but ${label} connects ${listed(ends.map((bus) => busName(network, bus)))}.`;
}

function elementOf(
  network: Network, { line, transformer, threeWindingTransformer }: Switch,
): { label: string; ends: readonly BusId[] } {
  if (line !== undefined) {
    const found = network.lines.get(line);
    return { label: describe(network, "Line", found), ends: [found.fromBus, found.toBus] };
  }
  if (transformer !== undefined) {
    const found = network.transformers.get(transformer);
    return { label: describe(network, "Transformer", found), ends: [found.hvBus, found.lvBus] };
  }
  const found = network.threeWindingTransformers.get(threeWindingTransformer!);
  return { label: describe(network, "Three-winding transformer", found), ends: [found.hvBus, found.mvBus, found.lvBus] };
}
