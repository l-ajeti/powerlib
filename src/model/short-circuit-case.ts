/** The highest current, which switchgear has to survive, or the lowest one, which protection has to notice. */
export type Extreme = "max" | "min";

export interface ShortCircuitCase {
  readonly extreme: Extreme;
  /** How far the voltage in low-voltage grids can be above the nominal one, in percent. */
  readonly lvTolPercent: 6 | 10;
}

/** Stands in for data that the currents do not depend on much. Results list where it was used. */
export const USUAL = {
  /** Resistance divided by the reactance, of an external grid and of a motor. */
  rx: 0.1,
  lowVoltageMotorRx: 0.42,
  endtempDegree: 80,
  /** Rated power factor of a generator. */
  cosPhi: 0.8,
  /** Short-circuit current of an inverter, divided by its rated current. */
  k: 1.2,
} as const;

/** The standard counts up to exactly 1 kV as low voltage. */
export const isLowVoltage = (vnKv: number): boolean => vnKv <= 1;

/** How far the voltage before the fault can be from the nominal one, as a factor. The standard calls it c. */
export function voltageFactor(vnKv: number, { extreme, lvTolPercent }: ShortCircuitCase): number {
  const isLow = isLowVoltage(vnKv);
  if (extreme === "max") return isLow && lvTolPercent === 6 ? 1.05 : 1.1;
  if (!isLow) return 1;
  return lvTolPercent === 6 ? 0.95 : 0.9;
}

/** Corrections refer to this one, for the lowest current too. */
export const highestVoltageFactor = (vnKv: number, which: ShortCircuitCase): number =>
  voltageFactor(vnKv, { ...which, extreme: "max" });
