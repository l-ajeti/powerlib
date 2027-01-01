import { ratedMvaOfBattery, USUAL_BATTERY } from "../model/batteries.ts";
import { feedsMva } from "../model/rated-power.ts";
import { type Extreme, isLowVoltage, type ShortCircuitCase, USUAL } from "../model/short-circuit-case.ts";
import { isInverter, ratedMvaOfMotor, usualMotorRx } from "../model/short-circuit-sources.ts";
import { isMachine } from "../model/supply.ts";
import { isAverage } from "../network/average-power.ts";
import { busName, describe } from "../network/describe.ts";
import type { Battery, BusId, ExternalGrid, Generator, Motor, StaticGenerator, Transformer } from "../network/equipment.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import { checkPercent, isShare, type Warn } from "./check-line.ts";
import { highestLoadKa, LARGEST_GENERATOR_KA, unitHint } from "./check-power.ts";
import { converted, type Findings, short } from "./findings.ts";

/** Where the checks of a short circuit put what they find. */
export interface ShortCircuitNotes {
  /** Missing data and contradictions. There is no result as long as any are left. */
  readonly problems: Findings;
  readonly unlikely: Findings;
  /** For a usual value that stands in for missing data. The text ends with a comma, and the equipment follows. */
  assume(value: string, label: string): void;
}

/** Looks at the data of everything that feeds a short circuit. */
export function checkSources(network: Network, { extreme }: ShortCircuitCase, notes: ShortCircuitNotes): void {
  const isActive = ({ inService, bus }: { inService: boolean; bus: BusId }): boolean =>
    inService && network.buses.get(bus).inService;
  const generators = [...network.generators].filter(isActive);
  for (const grid of network.externalGrids) if (isActive(grid)) checkExternalGrid(network, grid, extreme, notes);
  for (const generator of generators) if (isMachine(generator)) checkGenerator(network, generator, notes);
  // The lowest current does without all others.
  if (extreme === "min") return;
  for (const motor of network.motors) if (isActive(motor)) checkMotor(network, motor, notes);
  for (const inverter of generators) if (!isMachine(inverter)) checkInverter(network, "Generator", inverter, notes);
  for (const generator of network.staticGenerators) {
    if (!isActive(generator)) continue;
    if (isInverter(generator)) checkInverter(network, "Static generator", generator, notes);
    else checkAsynchronous(network, generator, notes);
  }
  for (const battery of network.batteries) if (isActive(battery)) checkBattery(network, battery, notes);
}

function checkExternalGrid(
  network: Network, grid: ExternalGrid, extreme: Extreme, { problems, unlikely, assume }: ShortCircuitNotes,
): void {
  const label = describe(network, "External grid", grid);
  const [field, which] = extreme === "max" ? (["sScMaxMva", "highest"] as const) : (["sScMinMva", "lowest"] as const);
  if (grid[field] === undefined) {
    const text = `${field} is missing, the ${which} short-circuit power of that grid in MVA. Its operator knows it.`;
    problems.add(field, label, text);
  }
  if (grid.rxMax === undefined && (extreme === "max" || grid.rxMin === undefined)) {
    assume(`${USUAL.rx} as rxMax, the resistance divided by the reactance, ${FOR_PEAK}`, label);
  }
  const { sScMaxMva = Infinity, sScMinMva = 0 } = grid;
  if (sScMinMva > sScMaxMva) problems.add("range", label, `sScMinMva is ${sScMinMva}, above sScMaxMva with ${sScMaxMva}.`);

  const { vnKv } = network.buses.get(grid.bus);
  const toKa = 1 / (Math.sqrt(3) * vnKv);
  for (const field of ["sScMaxMva", "sScMinMva"] as const) {
    const mva = grid[field];
    if (mva === undefined || (mva * toKa > 0.4 && mva * toKa < 200)) continue;
    const hint = mva * toKa < 1 ? `${mva} kA is ${short(mva / toKa)}` : `${mva} kVA is ${converted(mva, 0.001)}`;
    const problem = `which means ${short(mva * toKa)} kA at ${vnKv} kV, where 1 to 60 is normal`;
    unlikely.add(field, label, `${field} is ${mva}, ${problem}. It is in MVA, so ${hint}.`);
  }
  for (const field of ["rxMax", "rxMin"] as const) checkRatio(field, grid[field], (rule, text) => unlikely.add(rule, label, text));
}

const RATED_VOLTAGE = "the nominal voltage of its bus as vnKv, the rated voltage,";
/** Otherwise models calculate again with other ratios, to see whether that changes the answer. */
const FOR_PEAK = "which mostly matters for the peak,";

function checkGenerator(network: Network, generator: Generator, notes: ShortCircuitNotes): void {
  const { problems, unlikely, assume } = notes;
  const { bus, snMva, xdssPu, rdssOhm, vnKv, cosPhi, pgPercent = 0, pMw, scaling, powerStationTrafo } = generator;
  const label = describe(network, "Generator", generator);
  if (snMva === undefined && xdssPu === undefined) {
    const which = "its rated power in MVA and its subtransient reactance in per unit, such as 0.2";
    problems.add("ratings", label, `snMva and xdssPu are missing, ${which}. Its nameplate and data sheet have them.`);
  } else if (snMva === undefined) {
    problems.add("snMva", label, "snMva is missing, its rated power in MVA. Its nameplate has it.");
  } else if (xdssPu === undefined) {
    const which = "its subtransient reactance in per unit, such as 0.2";
    problems.add("xdssPu", label, `xdssPu is missing, ${which}. Its data sheet has it.`);
  }
  if (vnKv === undefined) assume(RATED_VOLTAGE, label);
  if (cosPhi === undefined) assume(`${USUAL.cosPhi} as cosPhi, the rated power factor,`, label);
  if (rdssOhm === undefined) assume("the usual share of its reactance as rdssOhm, the resistance,", label);
  if (powerStationTrafo !== undefined) checkUnit(network, generator, network.transformers.get(powerStationTrafo), notes);

  const warn: Warn = (rule, text) => unlikely.add(`Generator ${rule}`, label, text);
  const kv = vnKv ?? network.buses.get(bus).vnKv;
  checkRatedVoltage(network, bus, vnKv, warn);
  if (Math.abs(pgPercent) > 15) warn("pgPercent", `pgPercent is ${pgPercent}, where 0 to 10 is normal. It is in percent.`);
  if (xdssPu !== undefined && xdssPu > 1) {
    warn("xdssPu", `xdssPu is ${xdssPu}. It is in per unit, so ${xdssPu}% is ${converted(xdssPu, 0.01)}.`);
  } else if (xdssPu !== undefined && xdssPu < 0.05) {
    warn("xdssPu", `xdssPu is ${xdssPu}, where 0.1 to 0.35 is normal. It is in per unit of the ratings.`);
  }
  if (snMva === undefined) return;
  const highestKa = isLowVoltage(kv) ? 10 : LARGEST_GENERATOR_KA;
  if (snMva > highestKa * Math.sqrt(3) * kv) {
    checkCurrent({ field: "snMva", value: snMva, unit: "MVA", smallUnit: "kVA" }, snMva, kv, highestKa, warn);
  } else if (Math.abs(pMw * scaling) > 1.5 * snMva) {
    warn("snMva", `snMva is ${snMva}, but it feeds in ${short(Math.abs(pMw * scaling))} MW.`);
  } else if (xdssPu !== undefined && rdssOhm !== undefined) {
    const x = (xdssPu * kv ** 2) / snMva;
    if (rdssOhm > x / 2) {
      warn("rdssOhm", `rdssOhm is ${rdssOhm}, next to a reactance of ${short(x)} ohm. Up to 0.15 times the reactance is normal.`);
    }
  }
}

/** Looks at the transformer that belongs to a generator. */
function checkUnit(
  network: Network, generator: Generator, transformer: Transformer, { problems, unlikely, assume }: ShortCircuitNotes,
): void {
  const { bus } = generator;
  const { lvBus, inService, snMva, oltc, ptPercent, tapStepPercent } = transformer;
  const label = describe(network, "Transformer", transformer);
  if (!canBeJoined(network, bus, lvBus)) {
    const text = `bus is ${busName(network, bus)}, but its powerStationTrafo, ${label}, has lvBus ${busName(network, lvBus)}.`;
    problems.add("powerStationTrafo", describe(network, "Generator", generator), text);
  }
  if (!inService) return;
  if (oltc === true && !hasLimit(transformer)) {
    problems.add("snMva", label, `snMva is ${snMva}, which only says that its rated power is unknown. With oltc it has to be known.`);
  }
  if (oltc === undefined) assume("false as oltc, which means no on-load tap changer,", label);
  if (oltc !== true && ptPercent === undefined && tapStepPercent !== 0) {
    assume("0 as ptPercent, how far its taps are off tapNeutral for good,", label);
  }
  if (Math.abs(ptPercent ?? 0) > 30) {
    unlikely.add("ptPercent", label, `ptPercent is ${ptPercent}, where 0 to 15 is normal. It is in percent of the voltage.`);
  }
}

/** Whether two buses are the same one, or would be with all switches between buses closed. */
function canBeJoined(network: Network, bus: BusId, other: BusId): boolean {
  const reached = new Set([bus]);
  // The set grows while this goes through it.
  for (const from of reached) {
    if (from === other) return true;
    for (const { bus, toBus } of network.switches) {
      if (toBus === undefined) continue;
      if (bus === from) reached.add(toBus);
      if (toBus === from) reached.add(bus);
    }
  }
  return false;
}

function checkMotor(network: Network, motor: Motor, { problems, unlikely, assume }: ShortCircuitNotes): void {
  const { bus, pnMechMw, lrcPu, rx, vnKv, efficiencyPercent, efficiencyNPercent } = motor;
  const label = describe(network, "Motor", motor);
  const kv = vnKv ?? network.buses.get(bus).vnKv;
  if (lrcPu === undefined) {
    const which = "its starting current divided by its rated current, which is usually 4 to 8";
    problems.add("lrcPu", label, `lrcPu is missing, ${which}. Its data sheet has it.`);
  }
  if (vnKv === undefined) assume(RATED_VOLTAGE, label);
  if (rx === undefined) assume(`${usualMotorRx(kv)} as rx, the resistance divided by the reactance, ${FOR_PEAK}`, label);
  if (efficiencyNPercent === undefined && efficiencyPercent === 100) {
    assume("100 as efficiencyNPercent, the rated efficiency,", label);
  }

  const warn: Warn = (rule, text) => unlikely.add(`Motor ${rule}`, label, text);
  checkRatedVoltage(network, bus, vnKv, warn);
  checkRatio("rx", rx, warn);
  checkStartingCurrent(lrcPu, warn);
  const [field, efficiency] =
    efficiencyNPercent === undefined ? ["efficiencyPercent", efficiencyPercent] : ["efficiencyNPercent", efficiencyNPercent];
  checkPercent(field, efficiency, warn);
  if (isShare(efficiency)) return;
  const power = { field: "pnMechMw", value: pnMechMw, unit: "MW", smallUnit: "kW" };
  checkCurrent(power, ratedMvaOfMotor(motor), kv, highestLoadKa(network, bus), warn);
}

/** Looks at a generator without an inverter, or with one that only carries a part of the power. */
function checkAsynchronous(network: Network, generator: StaticGenerator, notes: ShortCircuitNotes): void {
  const { bus, generatorType, snMva, lrcPu, maxIkKa, kappa, rx } = generator;
  const { problems, unlikely, assume } = notes;
  const label = describe(network, "Static generator", generator);
  const warn: Warn = (rule, text) => unlikely.add(`Static generator ${rule}`, label, text);
  const ratedMva = snMva ?? feedsMva(generator);
  const { vnKv } = network.buses.get(bus);
  if (generatorType === "async") {
    if (lrcPu === undefined) {
      const which = "its current with a locked rotor divided by its rated current, which is usually 4 to 8";
      problems.add("generator lrcPu", label, `lrcPu is missing, ${which}. Its data sheet has it.`);
    }
    if (ratedMva === 0) problems.add("generator snMva", label, NO_RATING);
    else assumeRating(generator, label, notes);
    checkStartingCurrent(lrcPu, warn);
  } else {
    if (maxIkKa === undefined) {
      const which = `the highest value of its current at any moment of a short circuit at its bus (${vnKv} kV), in kA`;
      problems.add("maxIkKa", label, `maxIkKa is missing, ${which}. Its maker knows it.`);
    }
    if (kappa === undefined) assume(`${USUAL.kappa} as kappa, maxIkKa divided by the peaks later on,`, label);
    checkHighestCurrent(maxIkKa, ratedMva / (Math.sqrt(3) * vnKv), vnKv, warn);
  }
  if (rx === undefined) assume(`${USUAL.rx} as rx, the resistance divided by the reactance, ${FOR_PEAK}`, label);
  checkRatio("rx", rx, warn);
  checkRating(network, generator, warn);
}

/** Warns about a highest current that does not fit the rated one, such as one for the other side of its transformer. */
function checkHighestCurrent(maxIkKa: number | undefined, ratedKa: number, vnKv: number, warn: Warn): void {
  if (maxIkKa === undefined || ratedKa === 0) return;
  const times = maxIkKa / ratedKa;
  if (times > 2 && times < 20) return;
  const problem = `${short(times)} times its rated current at ${vnKv} kV, where 4 to 10 is normal`;
  const hint = times > 1000 ? `It is in kA, so ${maxIkKa} A is ${converted(maxIkKa, 0.001)}.` : "It belongs to the voltage of its bus.";
  warn("maxIkKa", `maxIkKa is ${maxIkKa}, ${problem}. ${hint}`);
}

/** Stands in for the snMva of a battery. */
export const USUAL_RATING = `its capacityMwh divided by ${USUAL_BATTERY.hours} as snMva, its highest power,`;
const NO_RATING = "snMva is missing, its rated power in MVA. Its nameplate has it.";

/** What a generator feeds in can stand for its rated power, but not if that is only the average of a year. */
function assumeRating(
  generator: StaticGenerator | Generator, label: string, { problems, assume }: Pick<ShortCircuitNotes, "problems" | "assume">,
): void {
  if (generator.snMva !== undefined) return;
  if (isAverage(generator)) problems.add("generator snMva", label, NO_RATING);
  else assume("the power it feeds in as snMva, the rated power,", label);
}

const USUAL_K = `${USUAL.k} as k, the short-circuit current divided by the rated one,`;

/** A battery feeds in through an inverter. */
function checkBattery(network: Network, battery: Battery, { unlikely, assume }: ShortCircuitNotes): void {
  const { bus, k, snMva, capacityMwh } = battery;
  if (k === 0) return;
  const label = describe(network, "Battery", battery);
  if (snMva === undefined) assume(USUAL_RATING, label);
  if (k === undefined) assume(USUAL_K, label);
  const warn: Warn = (rule, text) => unlikely.add(`Battery ${rule}`, label, text);
  checkRatio("k", k, warn);
  const size = snMva === undefined
    ? { field: "capacityMwh", value: capacityMwh, unit: "MWh", smallUnit: "kWh" }
    : { field: "snMva", value: snMva, unit: "MVA", smallUnit: "kVA" };
  checkCurrent(size, ratedMvaOfBattery(battery), network.buses.get(bus).vnKv, highestLoadKa(network, bus), warn);
}

function checkInverter(
  network: Network, kind: string, inverter: StaticGenerator | Generator, notes: ShortCircuitNotes,
): void {
  const { k } = inverter;
  if (k === 0) return;
  const { unlikely, assume } = notes;
  const label = describe(network, kind, inverter);
  assumeRating(inverter, label, notes);
  if (k === undefined) assume(USUAL_K, label);

  const warn: Warn = (rule, text) => unlikely.add(`${kind} ${rule}`, label, text);
  checkRatio("k", k, warn);
  checkRating(network, inverter, warn);
}

/** Looks at the rated power, or at the one that stands in for it. */
function checkRating(network: Network, generator: StaticGenerator | Generator, warn: Warn): void {
  const { bus, pMw, snMva } = generator;
  const power =
    snMva === undefined
      ? { field: "pMw", value: pMw, unit: "MW", smallUnit: "kW" }
      : { field: "snMva", value: snMva, unit: "MVA", smallUnit: "kVA" };
  checkCurrent(power, snMva ?? feedsMva(generator), network.buses.get(bus).vnKv, highestLoadKa(network, bus), warn);
}

function checkStartingCurrent(lrcPu: number | undefined, warn: Warn): void {
  checkRatio("lrcPu", lrcPu, warn, 15);
  if (lrcPu !== undefined && lrcPu < 1) warn("lrcPu", `lrcPu is ${lrcPu}, where 4 to 8 is normal.`);
}

function checkRatio(field: string, ratio: number | undefined, warn: Warn, highest = 5): void {
  if (ratio === undefined || ratio <= highest) return;
  warn(field, `${field} is ${ratio}. It is a ratio, so ${ratio}% is ${converted(ratio, 0.01)}.`);
}

function checkRatedVoltage(network: Network, bus: BusId, vnKv: number | undefined, warn: Warn): void {
  const busKv = network.buses.get(bus).vnKv;
  const isNear = (kv: number): boolean => kv > 0.8 * busKv && kv < 1.25 * busKv;
  if (vnKv === undefined || isNear(vnKv)) return;
  const hint = isNear(vnKv / 1000) ? ` It is in kV, so ${vnKv} V is ${converted(vnKv, 0.001)}.` : "";
  warn("vnKv", `vnKv is ${vnKv}, but ${busName(network, bus)} has ${busKv} kV.${hint}`);
}

/** Warns about a rated current that no real equipment has, which is usually kW given as MW. */
function checkCurrent(
  { field, value, unit, smallUnit }: { field: string; value: number; unit: string; smallUnit: string },
  mva: number, kv: number, highestKa: number, warn: Warn,
): void {
  const ka = mva / (Math.sqrt(3) * kv);
  if (ka <= highestKa) return;
  warn(field, `${field} is ${value}, a current of ${short(ka)} kA at ${kv} kV. ${unitHint(field, value, unit, smallUnit)}`);
}
