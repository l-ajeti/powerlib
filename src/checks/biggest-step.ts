import { describe } from "../network/describe.ts";
import type { BusId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";

/** The line or transformer with the largest voltage difference between its ends. */
export function biggestStep(
  network: Network,
  vmPuOf: (bus: BusId) => number | undefined,
): { label: string; pu: number } | undefined {
  const branches = [
    ...Array.from(network.lines, (line) => ({ kind: "Line", item: line, from: line.fromBus, to: line.toBus })),
    ...Array.from(network.transformers, (item) => ({ kind: "Transformer", item, from: item.hvBus, to: item.lvBus })),
  ];
  let biggest: { label: () => string; pu: number } | undefined;
  for (const { kind, item, from, to } of branches) {
    const [a, b] = [vmPuOf(from), vmPuOf(to)];
    if (!item.inService || a === undefined || b === undefined) continue;
    const pu = Math.abs(a - b);
    if (biggest === undefined || pu > biggest.pu) biggest = { label: () => describe(network, kind, item), pu };
  }
  return biggest && { label: biggest.label(), pu: biggest.pu };
}
