import { checkShortCircuit } from "./checks/check-short-circuit.ts";
import { type ShortCircuitCase, voltageFactor } from "./model/short-circuit-case.ts";
import { buildShortCircuitModel } from "./model/short-circuit-model.ts";
import { checker } from "./network/checker.ts";
import { lookupIn } from "./network/names.ts";
import type { Network } from "./network/network.ts";
import type { ShortCircuitBusResult, ShortCircuitOpenEndResult, ShortCircuitResult } from "./results/result-types.ts";

export interface ShortCircuitOptions {
  /** The highest current, which switchgear has to survive, or the lowest, which protection has to notice. Default "max". */
  case?: "max" | "min" | undefined;
  /**
   * Between all three phases or between two of them. Default "3ph" for "max", "2ph" for "min", because these are the highest
   * and the lowest currents.
   */
  fault?: "3ph" | "2ph" | undefined;
  /** How many seconds the fault lasts, for ithKa. Default 1. */
  tkS?: number | undefined;
  /** How far the voltage in low-voltage grids can be above the nominal one, in percent. Default 10. */
  lvTolPercent?: 6 | 10 | undefined;
  /** Refuse impossible values such as a line from 20 kV to 0.4 kV, and warn about unlikely ones. Default true. */
  checks?: boolean | undefined;
}

/**
 * Calculates the current of a short circuit at every bus and at the open ends of lines, after the standard IEC 60909.
 * External grids, generators, motors and inverters feed the fault. The lowest current does not count on the last two,
 * because they may be off. Loads never count.
 *
 * Throws a NetworkError if the network cannot be right, or if it does not say how strong its sources are. Look at the
 * warnings and assumptions before trusting the numbers.
 */
export function runShortCircuit(network: Network, options: ShortCircuitOptions = {}): ShortCircuitResult {
  const { case: extreme = "max", tkS = 1, lvTolPercent = 10, checks = true } = options;
  const { fault = extreme === "min" ? "2ph" : "3ph" } = options;
  const check = checker("The options", undefined);
  if ((fault as string) === "1ph") check.fail("faults to earth are not possible yet, only fault \"3ph\" and \"2ph\".");
  else check.oneOf("fault", fault, ["3ph", "2ph"]);
  check.oneOf("case", extreme, ["max", "min"]);
  check.positive("tkS", tkS);
  if (lvTolPercent !== 6 && lvTolPercent !== 10) check.fail(`lvTolPercent must be 6 or 10, got ${lvTolPercent}.`);
  check.finish();

  const which: ShortCircuitCase = { extreme, lvTolPercent };
  const { assumptions, warnings } = checkShortCircuit(network, which, checks);
  const model = buildShortCircuitModel(network, which);
  const { nodeOfBus, impedance, peakImpedance, inverterMva, unitAt } = model;
  // The voltage between two phases is higher by the root of 3, but its current goes through the impedance twice.
  const share = fault === "3ph" ? 1 : Math.sqrt(3) / 2;
  const currentsAt = (node: number, vnKv: number) => {
    const toOhm = vnKv ** 2 / network.baseMva;
    const [rkOhm, xkOhm] = [impedance.re[node] * toOhm, impedance.im[node] * toOhm];
    const drivingKv = voltageFactor(vnKv, which) * (unitAt.get(node)?.generator.vnKv ?? vnKv);
    const fromVoltage = (share * drivingKv) / (Math.sqrt(3) * Math.hypot(rkOhm, xkOhm));
    const fromInverters = (share * inverterMva[node]) / (Math.sqrt(3) * vnKv);
    const ikssKa = fromVoltage + fromInverters;
    const kappa = peakFactor(peakImpedance.re[node], peakImpedance.im[node]);
    return {
      ikssKa,
      // An inverter limits its current from the start.
      ipKa: Math.SQRT2 * (kappa * fromVoltage + fromInverters),
      ithKa: ikssKa * Math.sqrt(1 + fadingHeat(kappa, network.frequencyHz, tkS)),
      skssMva: fault === "3ph" ? Math.sqrt(3) * vnKv * ikssKa : undefined,
      rkOhm,
      xkOhm,
    };
  };
  const buses = Array.from(network.buses, ({ id, name, vnKv }): ShortCircuitBusResult => {
    const node = nodeOfBus[id];
    return node < 0 ? { id, name, ...WITHOUT_SUPPLY } : { id, name, energised: true, ...currentsAt(node, vnKv) };
  });
  const openEnds = model.openEnds.map(({ line: { id, name }, bus, node }): ShortCircuitOpenEndResult => {
    return { id, name, bus, ...currentsAt(node, network.buses.get(bus).vnKv) };
  });
  return {
    fault, case: extreme, tkS, lvTolPercent, buses, bus: lookupIn("bus", buses), openEnds, assumptions, warnings,
  };
}

const WITHOUT_SUPPLY = {
  energised: false, ikssKa: 0, ipKa: 0, ithKa: 0, skssMva: 0, rkOhm: Infinity, xkOhm: Infinity,
} as const;

/**
 * How much higher the first peak is than that of the steady current. The current starts with a part that fades, at most
 * as large as the steady one. The standard calls this kappa.
 */
const peakFactor = (r: number, x: number): number => Math.min(2, 1.02 + 0.98 * Math.exp((-3 * r) / x));

/** Heat of the part that fades, as a share of the heat of the steady current. The standard calls it m. */
function fadingHeat(kappa: number, frequencyHz: number, tkS: number): number {
  const fading = 2 * frequencyHz * tkS * Math.log(kappa - 1);
  return fading === 0 ? 2 : Math.expm1(2 * fading) / fading;
}
