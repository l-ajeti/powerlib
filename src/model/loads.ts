import type { Load, Motor } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";

/** Something that draws power, such as a load or a running motor. */
export type Consumer = Omit<Load, "id" | "profile" | "mwhPerYear">;

export const ALWAYS_THE_SAME = { constZPPercent: 0, constIPPercent: 0, constZQPercent: 0, constIQPercent: 0 };

/** What a motor draws while it runs, as a load. */
export function motorAsLoad(motor: Motor): Consumer {
  const { name, inService, bus, pnMechMw, cosPhi, efficiencyPercent, loadingPercent, scaling } = motor;
  const pMw = (pnMechMw * loadingPercent) / efficiencyPercent;
  const qMvar = pMw * Math.sqrt(1 / cosPhi ** 2 - 1);
  return { name, inService, bus, pMw, qMvar, scaling, phase: undefined, ...ALWAYS_THE_SAME };
}

export const allLoads = ({ loads, motors }: Network): Consumer[] => [...loads, ...Array.from(motors, motorAsLoad)];

/** The parts of a power at 1 pu: the same at any voltage, in proportion to the voltage, and in proportion to its square. */
export type PowerParts = readonly [constant: number, linear: number, square: number];

const split = (power: number, constI: number, constZ: number): PowerParts =>
  [power * (1 - (constI + constZ) / 100), (power * constI) / 100, (power * constZ) / 100];

/** The active and the reactive power that something draws, in MW and Mvar. */
export function drawnParts(load: Omit<Consumer, "name" | "inService" | "bus" | "phase">): { p: PowerParts; q: PowerParts } {
  const { pMw, qMvar, scaling, constZPPercent, constIPPercent, constZQPercent, constIQPercent } = load;
  return {
    p: split(pMw * scaling, constIPPercent, constZPPercent),
    q: split(qMvar * scaling, constIQPercent, constZQPercent),
  };
}

export const atVoltage = ([constant, linear, square]: PowerParts, vmPu: number): number =>
  constant + vmPu * (linear + vmPu * square);
