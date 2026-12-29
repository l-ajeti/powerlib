import type { FixedPower, Motor } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";

/** What a motor draws while it runs, as a load. */
export function motorAsLoad(motor: Motor): FixedPower {
  const { name, inService, bus, pnMechMw, cosPhi, efficiencyPercent, loadingPercent, scaling } = motor;
  const pMw = (pnMechMw * loadingPercent) / efficiencyPercent;
  return { name, inService, bus, pMw, qMvar: pMw * Math.sqrt(1 / cosPhi ** 2 - 1), scaling };
}

/** Everything that draws a constant power. */
export const allLoads = ({ loads, motors }: Network): FixedPower[] => [...loads, ...Array.from(motors, motorAsLoad)];
