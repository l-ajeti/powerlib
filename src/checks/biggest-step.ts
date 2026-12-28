import { isConnected, type Supply } from "../model/supply.ts";
import { PAIRS } from "../model/three-windings.ts";
import { describe } from "../network/describe.ts";
import type { BusId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";

/** The line or transformer with the largest voltage difference between its ends. Open ones do not count. */
export function biggestStep(
  network: Network,
  supply: Supply,
  vmPuOf: (bus: BusId) => number,
): { label: string; pu: number } | undefined {
  const branches = [
    ...Array.from(network.lines, (line) => ({ kind: "Line", item: line, from: line.fromBus, to: line.toBus })),
    ...Array.from(network.transformers, (item) => ({ kind: "Transformer", item, from: item.hvBus, to: item.lvBus })),
    ...[...network.threeWindingTransformers].flatMap((item) => {
      const buses = [item.hvBus, item.mvBus, item.lvBus];
      return PAIRS.map(([a, b]) => ({ kind: "Three-winding transformer", item, from: buses[a], to: buses[b] }));
    }),
  ];
  let biggest: { label: () => string; pu: number } | undefined;
  branches.forEach(({ kind, item, from, to }, k) => {
    if (!isConnected(supply, k)) return;
    const pu = Math.abs(vmPuOf(from) - vmPuOf(to));
    if (biggest === undefined || pu > biggest.pu) biggest = { label: () => describe(network, kind, item), pu };
  });
  return biggest && { label: biggest.label(), pu: biggest.pu };
}
