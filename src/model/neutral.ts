import type { Line } from "../network/equipment.ts";
import { USUAL } from "./short-circuit-case.ts";

/** Whether the grid says what a current in a line meets on its way back. */
export const isReturnKnown = ({ neutralPercent, r0OhmPerKm, x0OhmPerKm }: Line): boolean =>
  neutralPercent !== undefined || (r0OhmPerKm !== undefined && x0OhmPerKm !== undefined);

/**
 * The impedance per km for currents that are the same in all three phases, so that the neutral brings back three times as much.
 * If nothing is known about the way back, a multiple of the usual impedance stands in for it.
 */
export function returnImpedance(line: Line, multiple: number): { r0OhmPerKm: number; x0OhmPerKm: number } {
  const { rOhmPerKm, xOhmPerKm, neutralPercent } = line;
  // How close the wires are to each other decides about the reactance, and hardly how thick they are.
  const [timesR, timesX] = neutralPercent === undefined ? [multiple, multiple] : [1 + 300 / neutralPercent, USUAL.earthReturn];
  return { r0OhmPerKm: line.r0OhmPerKm ?? timesR * rOhmPerKm, x0OhmPerKm: line.x0OhmPerKm ?? timesX * xOhmPerKm };
}

/**
 * What the neutral of a line can carry, as a share of what a phase can. Thinner wires get rid of their heat more easily, so one
 * that is half as thick can carry two thirds. The limits of cables in the standard DIN VDE 0276-603 are like that.
 */
export const neutralShare = ({ neutralPercent = 100 }: Line): number => (neutralPercent / 100) ** 0.6;
