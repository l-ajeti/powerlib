import { type Extreme, isLowVoltage, type ShortCircuitCase, USUAL } from "../model/short-circuit-case.ts";
import { feedsMva, ratedMvaOf, usualMotorRx } from "../model/short-circuit-sources.ts";
import { isMachine } from "../model/supply.ts";
import { busName, describe } from "../network/describe.ts";
import type { BusId, ExternalGrid, Generator, Motor, StaticGenerator, Transformer } from "../network/equipment.ts";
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
  for (const inverter of network.staticGenerators) {
    if (!isActive(inverter)) continue;
    const { generatorType } = inverter;
    if (generatorType === "current_source") {
      checkInverter(network, "Static generator", inverter, notes);
      continue;
    }
    const what = `generatorType is "${generatorType}", and powerlib cannot calculate what such a generator adds to the highest`;
    const text = `${what} current. Without it, the current would be too low. To leave it out anyway, take it out of service.`;
    notes.problems.add("generatorType", describe(network, "Static generator", inverter), text);
  }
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
  checkRatio("lrcPu", lrcPu, warn, 15);
  if (lrcPu !== undefined && lrcPu < 1) warn("lrcPu", `lrcPu is ${lrcPu}, where 4 to 8 is normal.`);
  const [field, efficiency] =
    efficiencyNPercent === undefined ? ["efficiencyPercent", efficiencyPercent] : ["efficiencyNPercent", efficiencyNPercent];
  checkPercent(field, efficiency, warn);
  if (isShare(efficiency)) return;
  const power = { field: "pnMechMw", value: pnMechMw, unit: "MW", smallUnit: "kW" };
  checkCurrent(power, ratedMvaOf(motor), kv, highestLoadKa(network, bus), warn);
}

function checkInverter(
  network: Network, kind: string, inverter: StaticGenerator | Generator, { unlikely, assume }: ShortCircuitNotes,
): void {
  const { bus, pMw, snMva, k } = inverter;
  if (k === 0) return;
  const label = describe(network, kind, inverter);
  if (snMva === undefined) assume("the power it feeds in as snMva, the rated power,", label);
  if (k === undefined) assume(`${USUAL.k} as k, the short-circuit current divided by the rated one,`, label);

  const warn: Warn = (rule, text) => unlikely.add(`${kind} ${rule}`, label, text);
  checkRatio("k", k, warn);
  const power =
    snMva === undefined
      ? { field: "pMw", value: pMw, unit: "MW", smallUnit: "kW" }
      : { field: "snMva", value: snMva, unit: "MVA", smallUnit: "kVA" };
  checkCurrent(power, snMva ?? feedsMva(inverter), network.buses.get(bus).vnKv, highestLoadKa(network, bus), warn);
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
