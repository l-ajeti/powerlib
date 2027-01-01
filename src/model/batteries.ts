import type { Battery, BusId, StaticGenerator } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { allLoads, ALWAYS_THE_SAME, type Consumer } from "./loads.ts";

/** Stands in for what a battery does not say. */
export const USUAL_BATTERY = {
  /** How long it takes to charge or to empty it with its highest power. */
  hours: 2,
  efficiencyPercent: 90,
  charging: "own solar",
} as const;

/** Its highest power, both while it charges and while it feeds in. */
export const ratedMvaOfBattery = ({ snMva, capacityMwh }: Battery): number => snMva ?? capacityMwh / USUAL_BATTERY.hours;

/** A battery as something that draws power, or feeds it in if that is below 0. */
export type BatteryAsLoad = Consumer & Pick<Battery, "id" | "profile">;

/** All batteries. One that does not say its phase is on that of the static generators at its bus, as if they shared an inverter. */
export function batteriesAsLoads({ batteries, staticGenerators }: Network): BatteryAsLoad[] {
  if (batteries.size === 0) return [];
  const phasesAt = new Map<BusId, Array<StaticGenerator["phase"]>>();
  for (const { inService, bus, phase } of staticGenerators) if (inService) phasesAt.set(bus, [...(phasesAt.get(bus) ?? []), phase]);
  return Array.from(batteries, ({ id, name, inService, bus, pMw = 0, qMvar, profile, phase = commonPhase(phasesAt.get(bus)) }) => {
    return { id, name, inService, bus, pMw, qMvar, profile, phase, scaling: 1, ...ALWAYS_THE_SAME };
  });
}

/** Everything that draws power, and the batteries. */
export const loadsAndBatteries = (network: Network): Consumer[] => [...allLoads(network), ...batteriesAsLoads(network)];

/** The phase that all of these are on. Undefined, which stands for all three, if they are on different ones. */
export const commonPhase = <Phase>([first, ...others]: readonly Phase[] = []): Phase | undefined =>
  others.every((phase) => phase === first) ? first : undefined;
