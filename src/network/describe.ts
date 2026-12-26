import type { BusId } from "./equipment.ts";
import { labelOf, type Named } from "./names.ts";
import type { Network } from "./network.ts";

type Placed = Named & { readonly [field in "bus" | "fromBus" | "toBus" | "hvBus" | "lvBus"]?: BusId | undefined };

/** 'Line "Main cable"', or 'Line 3 (Station to Village)' for a line without a name. */
export function describe(network: Network, kind: string, item: Placed): string {
  const label = labelOf(kind, item.id, item.name);
  const from = item.fromBus ?? item.hvBus;
  const to = item.toBus ?? item.lvBus;
  if (item.name !== undefined) return label;
  if (item.bus !== undefined) return `${label} (at ${busName(network, item.bus)})`;
  if (from === undefined || to === undefined) return label;
  return `${label} (${busName(network, from)} to ${busName(network, to)})`;
}

export const busName = (network: Network, id: BusId): string => network.buses.get(id).name ?? `Bus ${id}`;
