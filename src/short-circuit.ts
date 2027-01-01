import { checkEarthData, describeEarthData } from "./checks/check-earth-data.ts";
import { checkShortCircuit } from "./checks/check-short-circuit.ts";
import { type Complex, subtract, times } from "./linalg/complex.ts";
import { buildEarthNetwork } from "./model/earth-network.ts";
import { type ShortCircuitCase, voltageFactor } from "./model/short-circuit-case.ts";
import { buildShortCircuitModel } from "./model/short-circuit-model.ts";
import { checker } from "./network/checker.ts";
import { NetworkError } from "./network/errors.ts";
import { lookupIn } from "./network/names.ts";
import type { Network } from "./network/network.ts";
import type {
  Fault, ShortCircuitBusResult, ShortCircuitCurrents, ShortCircuitOpenEndResult, ShortCircuitResult,
} from "./results/result-types.ts";

export interface ShortCircuitOptions {
  /** The highest current, which switchgear has to survive, or the lowest, which protection has to notice. Default "max". */
  case?: "max" | "min" | undefined;
  /**
   * What the fault connects: all three lines, two of them, two of them and earth, or one line and earth.
   * Default "3ph" for "max", "2ph" for "min". Close to a transformer with an earthed star point, a fault to earth can give
   * even more. In low voltage, one from a single line to earth usually gives the lowest current.
   */
  fault?: Fault | undefined;
  /** How many seconds the fault lasts, for ithKa. Default 1. */
  tkS?: number | undefined;
  /** How far the voltage in low-voltage grids can be above the nominal one, in percent. Default 10. */
  lvTolPercent?: 6 | 10 | undefined;
  /** Refuse impossible values such as a line from 20 kV to 0.4 kV, and warn about unlikely ones. Default true. */
  checks?: boolean | undefined;
}

/**
 * Calculates the current of a short circuit at every bus and at the open ends of lines, after the standard IEC 60909.
 * External grids, generators, motors and inverters feed the fault, also those of batteries. The lowest current does not
 * count on motors and inverters, because they may be off. Loads never count.
 *
 * Throws a NetworkError if the network cannot be right, or if it does not say how strong its sources are. For faults to
 * earth, it also has to say how its transformers are connected. If that is only missing for some buses, they get NaN and
 * missing says why. Look at the warnings and assumptions before trusting the numbers.
 */
export function runShortCircuit(network: Network, options: ShortCircuitOptions = {}): ShortCircuitResult {
  const { case: extreme = "max", tkS = 1, lvTolPercent = 10, checks = true } = options;
  const { fault = extreme === "min" ? "2ph" : "3ph" } = options;
  const check = checker("The options", undefined);
  check.oneOf("fault", fault, ["3ph", "2ph", "2ph-earth", "1ph"]);
  check.oneOf("case", extreme, ["max", "min"]);
  check.positive("tkS", tkS);
  if (lvTolPercent !== 6 && lvTolPercent !== 10) check.fail(`lvTolPercent must be 6 or 10, got ${lvTolPercent}.`);
  check.finish();

  const isToEarth = fault === "1ph" || fault === "2ph-earth";
  const which: ShortCircuitCase = { extreme, lvTolPercent };
  const { assumptions, warnings } = checkShortCircuit(network, which, checks);
  if (isToEarth) warnings.push(...checkEarthData(network, checks));
  const model = buildShortCircuitModel(network, which);
  const { supply: { nodeOfBus }, impedance, peakImpedance, inverterMva } = model;
  const earth = isToEarth ? buildEarthNetwork(network, which, model) : undefined;
  const missing: string[] = [];
  if (earth !== undefined) {
    const found = describeEarthData(network, earth);
    if (found.missing.length > 0 && nodeOfBus.every((node) => node < 0 || Number.isNaN(earth.impedance.re[node]))) {
      throw new NetworkError(found.missing);
    }
    missing.push(...found.missing);
    assumptions.push(...found.assumptions);
  }

  const unitAt = new Map(model.units.map((unit) => [nodeOfBus[unit.generator.bus], unit]));
  const currentsAt = (node: number, vnKv: number): ShortCircuitCurrents => {
    const toOhm = vnKv ** 2 / network.baseMva;
    const z1: Complex = [impedance.re[node] * toOhm, impedance.im[node] * toOhm];
    const z0: Complex | undefined = earth && [earth.impedance.re[node] * toOhm, earth.impedance.im[node] * toOhm];
    const perKv = currentPerKv(fault, z1, z0);
    const drivingKv = (voltageFactor(vnKv, which) * (unitAt.get(node)?.generator.vnKv ?? vnKv)) / Math.sqrt(3);
    const isUnearthed = earth && (z0?.[0] === Infinity || earth.isUnearthed[node] === 1);
    // The current of inverters raises the voltage at the fault, which then drives more current through it. But if one line
    // touches the earth and no star point is earthed, the voltages between the lines stay as they are. Inverters do not
    // notice that.
    const isNoticed = fault !== "1ph" || !isUnearthed;
    const invertersKv = isNoticed ? (Math.hypot(...z1) * inverterMva[node]) / (Math.sqrt(3) * vnKv) : 0;
    const ikssKa = (drivingKv + invertersKv) * perKv.line;
    const kappa = peakFactor(peakImpedance.re[node], peakImpedance.im[node]);
    return {
      ikssKa,
      // An inverter limits its current from the start.
      ipKa: Math.SQRT2 * (kappa * drivingKv + invertersKv) * perKv.line,
      ithKa: ikssKa * Math.sqrt(1 + fadingHeat(kappa, network.frequencyHz, tkS)),
      ikEarthKa: perKv.earth === undefined ? undefined : (drivingKv + invertersKv) * perKv.earth,
      skssMva: fault === "3ph" ? Math.sqrt(3) * vnKv * ikssKa : undefined,
      rkOhm: z1[0],
      xkOhm: z1[1],
      rk0Ohm: z0?.[0],
      xk0Ohm: z0?.[1],
      isUnearthed,
    };
  };
  const buses = Array.from(network.buses, ({ id, name, vnKv }): ShortCircuitBusResult => {
    const node = nodeOfBus[id];
    return node < 0 ? { id, name, ...withoutSupply(fault) } : { id, name, energised: true, ...currentsAt(node, vnKv) };
  });
  const openEnds = model.openEnds.map(({ line: { id, name }, bus, node }): ShortCircuitOpenEndResult => {
    return { id, name, bus, ...currentsAt(node, network.buses.get(bus).vnKv) };
  });
  return {
    fault, case: extreme, tkS, lvTolPercent, buses, bus: lookupIn("bus", buses), openEnds, missing, assumptions, warnings,
  };
}

function withoutSupply(fault: Fault): Omit<ShortCircuitBusResult, "id" | "name"> {
  const isToEarth = fault === "1ph" || fault === "2ph-earth";
  const noWay = isToEarth ? Infinity : undefined;
  return {
    energised: false, ikssKa: 0, ipKa: 0, ithKa: 0, ikEarthKa: fault === "2ph-earth" ? 0 : undefined, skssMva: 0,
    rkOhm: Infinity, xkOhm: Infinity, rk0Ohm: noWay, xk0Ohm: noWay, isUnearthed: isToEarth ? false : undefined,
  };
}

/** A third of a turn, as between the voltages of two lines. */
const THIRD: Complex = [-1 / 2, Math.sqrt(3) / 2];

/**
 * The current of a fault in kA for each kV between a line and earth before it, given the impedances on its way in ohm. With
 * two lines to earth, line is the higher one of their currents, and earth is what both send into the earth.
 *
 * Every fault splits into parts that flow in all three lines at once and parts that go around them. The impedances for
 * both, and how the fault connects them, are the zero, positive and negative sequence of the standard. The negative one
 * counts as equal to the positive one, as the standard allows far from generators.
 */
function currentPerKv(fault: Fault, z1: Complex, z0: Complex = [0, 0]): { line: number; earth?: number } {
  const size = Math.hypot(...z1);
  const between = Math.sqrt(3) / 2 / size;
  if (fault === "3ph") return { line: 1 / size };
  if (fault === "2ph") return { line: between };
  const hasNoWay = z0[0] === Infinity;
  if (fault === "1ph") return { line: hasNoWay ? 0 : 3 / Math.hypot(2 * z1[0] + z0[0], 2 * z1[1] + z0[1]) };
  if (hasNoWay) return { line: between, earth: 0 };
  const all = Math.hypot(z1[0] + 2 * z0[0], z1[1] + 2 * z0[1]);
  const [one, other] = [1, -1].map((turn) => Math.hypot(...subtract(z0, times([THIRD[0], turn * THIRD[1]], z1))));
  return { line: (Math.sqrt(3) * Math.max(one, other)) / (size * all), earth: 3 / all };
}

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
