import { batteriesAsLoads, type BatteryAsLoad, ratedMvaOfBattery } from "../model/batteries.ts";
import { motorAsLoad } from "../model/loads.ts";
import { PHASES } from "../model/phases.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import { isConnected, type Supply } from "../model/supply.ts";
import { firstPairOf } from "../model/three-windings.ts";
import { isAverage } from "../network/average-power.ts";
import { busName, describe } from "../network/describe.ts";
import type {
  Battery, BusId, Line, Load, Phase, StaticGenerator, ThreeWindingTransformer, Transformer,
} from "../network/equipment.ts";
import { KIND_OF } from "../network/grid-json.ts";
import type { Named } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { checkFactor, checkPercent, isLimitInAmps, isPercentage, isShare, type Warn } from "./check-line.ts";
import { ratingsInKva, windingsOf } from "./check-transformer.ts";
import { converted, convertedTwice, Findings, short } from "./findings.ts";

/** Names loads and generators that only have the average power of a year, which hardly says anything about one moment. */
export function averagesIn(network: Network): string[] {
  const averages = new Findings();
  for (const list of ["loads", "staticGenerators"] as const) {
    for (const item of network[list]) {
      if (!item.inService || !isAverage(item)) continue;
      const text = "it has no pMw, so its power is the average of a year, from mwhPerYear. The highest power is usually several times that";
      const needsRating = "qCurve" in item && item.qCurve !== undefined && item.snMva === undefined;
      const more = needsRating ? ", and so is the rated power. Give that as snMva, because the qCurve goes by it." : ".";
      averages.add(`${list} ${needsRating}`, describe(network, KIND_OF[list], item), text + more);
    }
  }
  return averages.messages;
}

/** Warns about loads and generation that do not fit what they are connected to, which is usually kW given as MW. */
export function checkPower(
  network: Network, supply: Supply, lines: readonly Line[], transformers: readonly Transformer[],
  threeWindings: readonly ThreeWindingTransformer[], warnings: Findings,
): void {
  const tooMuch = powerLimits(network, supply, lines, transformers, threeWindings);
  const check = (kind: string, item: Power, highestKa: number): void => {
    const { pMw, qMvar = 0, scaling = 1, step = 1, pnMechMw } = item;
    const label = describe(network, kind, item);
    checkFactor("scaling", scaling, (rule, text) => warnings.add(`${kind} ${rule}`, label, text));

    // With a wrong factor every power would look wrong.
    const times = step * (isPercentage(scaling) ? 1 : scaling);
    const problem = tooMuch(item.bus, Math.hypot(pMw, qMvar) * times, highestKa);
    if (problem === undefined) return;
    const mostlyP = Math.abs(pMw) >= Math.abs(qMvar);
    const [field, value, unit, smallUnit] =
      pnMechMw !== undefined ? ["pnMechMw", pnMechMw, "MW", "kW"] : mostlyP ? ["pMw", pMw, "MW", "kW"] : ["qMvar", qMvar, "Mvar", "kvar"];
    const [factor, perStep] = item.step === undefined ? ["scaling", ""] : ["step", " per step"];
    const given = `${field} is ${converted(value, 1)}${times === 1 ? "" : ` and ${factor} ${times}`}`;
    warnings.add(`${kind} size`, label, `${given}, ${problem}. ${unitHint(field, value, unit + perStep, smallUnit)}`);
  };

  for (const load of network.loads) {
    if (!load.inService) continue;
    check("Load", load, highestLoadKa(network, load.bus));
    checkShares(load, (rule, text) => warnings.add(`Load ${rule}`, describe(network, "Load", load), text));
  }
  for (const motor of network.motors) {
    if (!motor.inService) continue;
    const percentages = ["efficiencyPercent", "loadingPercent"] as const;
    const label = describe(network, "Motor", motor);
    for (const field of percentages) checkPercent(field, motor[field], (rule, text) => warnings.add(`Motor ${rule}`, label, text));
    if (percentages.some((field) => isShare(motor[field]))) continue;
    check("Motor", { ...motor, ...motorAsLoad(motor) }, highestLoadKa(network, motor.bus));
  }
  for (const generator of network.staticGenerators) {
    if (!generator.inService) continue;
    const { bus, pMw, qMvar, scaling, snMva, qCurve } = generator;
    const [label, highestKa] = [describe(network, "Static generator", generator), highestLoadKa(network, bus)];
    // A curve takes the place of qMvar.
    check("Static generator", { ...generator, qMvar: qCurve === undefined ? qMvar : 0 }, highestKa);
    if (pMw * scaling < 0) {
      warnings.add("negative generation", label, `pMw is ${pMw}, so it draws power. Power fed in is positive.`);
    }
    if (snMva === undefined || qCurve === undefined) continue;
    const problem = tooMuch(bus, snMva, highestKa);
    const feedsIn = Math.abs(pMw * scaling);
    if (problem !== undefined) {
      warnings.add("Static generator snMva", label, `snMva is ${snMva}, ${problem}. ${unitHint("snMva", snMva, "MVA", "kVA")}`);
    } else if (feedsIn > 1.5 * snMva && tooMuch(bus, feedsIn, highestKa) === undefined) {
      const text = `snMva is ${snMva}, but it feeds in ${short(feedsIn)} MW. Its qCurve goes by snMva, the rated power.`;
      warnings.add("Static generator rating", label, text);
    }
  }
  for (const generator of network.generators) {
    if (!generator.inService) continue;
    check("Generator", generator, LARGEST_GENERATOR_KA);
    for (const field of ["minQMvar", "maxQMvar"] as const) {
      const limit = generator[field];
      if (limit === undefined || isStandIn(limit)) continue;
      const problem = tooMuch(generator.bus, Math.abs(limit), LARGEST_GENERATOR_KA);
      if (problem === undefined) continue;
      const text = `${field} is ${limit}, ${problem}. ${unitHint(field, limit, "Mvar", "kvar")}`;
      warnings.add(`Generator ${field}`, describe(network, "Generator", generator), text);
    }
  }
  for (const shunt of network.shunts) if (shunt.inService) check("Shunt", shunt, 6);
  for (const battery of network.batteries) {
    if (!battery.inService) continue;
    const { bus, pMw = 0, efficiencyPercent } = battery;
    const highestKa = highestLoadKa(network, bus);
    const warn: Warn = (rule, text) => warnings.add(`Battery ${rule}`, describe(network, "Battery", battery), text);
    if (efficiencyPercent !== undefined) checkPercent("efficiencyPercent", efficiencyPercent, warn);
    const problem = wrongSizeOf(battery, (mva) => tooMuch(bus, mva, highestKa));
    if (problem !== undefined) warn("capacity", problem);
    else check("Battery", { ...battery, pMw }, highestKa);
  }
  checkSinglePhases(network, warnings);
}

/** Batteries take a few hours to fill up. Beyond these limits, one of the units has to be wrong. */
const [FEWEST_HOURS, MOST_HOURS] = [0.05, 200];
/** Even the smallest home batteries hold several times as much as this. */
const LEAST_MWH = 0.0002;

/** Why the size of a battery cannot be right, if it cannot. That is usually kWh given as MWh, or kWh converted twice. */
function wrongSizeOf(battery: Battery, tooMuch: (mva: number) => string | undefined): string | undefined {
  const { capacityMwh, snMva } = battery;
  const ratedMva = ratedMvaOfBattery(battery);
  const inMwh = unitHint("capacityMwh", capacityMwh, "MWh", "kWh");
  const inMva = unitHint("snMva", ratedMva, "MVA", "kVA");
  const problem = tooMuch(ratedMva);
  if (problem !== undefined) {
    return snMva === undefined
      ? `capacityMwh is ${capacityMwh}, so its highest power is ${short(ratedMva)} MW, ${problem}. ${inMwh}`
      : `snMva is ${snMva}, ${problem}. ${inMva}`;
  }
  if (capacityMwh < LEAST_MWH) return convertedTwice("capacityMwh", capacityMwh);
  const hours = capacityMwh / ratedMva;
  if (hours > FEWEST_HOURS && hours < MOST_HOURS) return undefined;
  const text = `capacityMwh is ${capacityMwh} and snMva ${snMva}, so it would fill up in ${short(hours)} hours, where 1 to 10 is normal.`;
  return `${text} ${hours < 1 ? inMva : inMwh}`;
}

/** From this power on, equipment at low voltage usually has all three phases. */
const USUALLY_THREE_PHASES_KW = 11;

/** Warns about a lot of power on a single phase, unless the other two have some there as well, such as in a large building. */
function checkSinglePhases(network: Network, warnings: Findings): void {
  const used = new Map<BusId, Set<Phase>>();
  const large: Array<{ kind: string; item: Load | StaticGenerator | BatteryAsLoad; kw: number }> = [];
  const lists = [["Load", network.loads], ["Static generator", network.staticGenerators], ["Battery", batteriesAsLoads(network)]] as const;
  for (const [kind, list] of lists) {
    for (const item of list) {
      const kw = 1000 * Math.abs(item.pMw * item.scaling);
      if (!item.inService || item.phase === undefined || kw === 0) continue;
      if (item.phase !== "unknown") used.set(item.bus, (used.get(item.bus) ?? new Set()).add(item.phase));
      if (kw >= USUALLY_THREE_PHASES_KW && isLowVoltage(network.buses.get(item.bus).vnKv)) large.push({ kind, item, kw });
    }
  }
  for (const { kind, item, kw } of large) {
    if (used.get(item.bus)?.size === PHASES.length) continue;
    const usual = `From ${USUALLY_THREE_PHASES_KW} kW on, equipment usually has all three, such as chargers for cars.`;
    const hint = kind === "Battery" ? 'set phase to "all"' : "leave out phase";
    warnings.add(`single phase ${hint}`, describe(network, kind, item), `it has ${short(kw)} kW on a single phase. ${usual} If so, ${hint}.`);
  }
}

/** Returns a function that says why this much power cannot be right at a bus, if it cannot. */
export function powerLimits(
  network: Network, supply: Supply, lines: readonly Line[], transformers: readonly Transformer[],
  threeWindings: readonly ThreeWindingTransformer[],
): (bus: BusId, mva: number, highestKa: number) => string | undefined {
  const capacityMva = capacityAtNodes(network, supply, lines, transformers, threeWindings);
  return (bus, mva, highestKa) => {
    const kv = network.buses.get(bus).vnKv;
    const capacity = capacityMva[supply.nodeOfBus[bus]] ?? 0;
    const isKnown = capacity > 0 && capacity < Infinity;
    if (mva <= (isKnown ? 3 * capacity : Math.sqrt(3) * kv * highestKa)) return undefined;
    return isKnown
      ? `${short(mva / capacity)} times what the lines and transformers at ${busName(network, bus)} can carry`
      : `a current of ${short(mva / (Math.sqrt(3) * kv))} kA at ${kv} kV`;
  };
}

/** Warns about shares of a load that change with the voltage if they do not add up. */
function checkShares(load: Load, warn: Warn): void {
  for (const [z, i] of [["constZPPercent", "constIPPercent"], ["constZQPercent", "constIQPercent"]] as const) {
    const wrong = [z, i].filter((field) => isShare(load[field]));
    for (const field of wrong) checkPercent(field, load[field], warn);
    const rest = 100 - load[z] - load[i];
    // Shares such as 14.9 and 85.1 can add up to a tiny bit more than 100.
    if (wrong.length > 0 || [load[z], load[i], rest].every((share) => share > -1e-6 && share < 100 + 1e-6)) continue;
    const parts = `${z} is ${load[z]} and ${i} ${load[i]}, which leaves ${short(rest)}% for constant power`;
    warn(z, `${parts}. Only shares that somebody has measured can be below 0 or above 100.`);
  }
}

type Power = Named & { bus: BusId; pMw: number; qMvar?: number; scaling?: number; step?: number; pnMechMw?: number };

export const LARGEST_GENERATOR_KA = 60;

/** Whether a limit such as 9999 or 1e9 only says that there is none. */
const isStandIn = (limit: number): boolean => /^(9{3,}|10{3,})$/.test(String(Math.abs(limit)));

export const unitHint = (field: string, value: number, unit: string, smallUnit: string): string =>
  `${field} is in ${unit}, so ${converted(Math.abs(value), 1)} ${smallUnit} is ${converted(Math.abs(value), 0.001)}.`;

/** The highest current that a single load could draw at the voltage of its bus. */
export function highestLoadKa(network: Network, bus: BusId): number {
  const { vnKv } = network.buses.get(bus);
  return vnKv <= 1 ? 3.6 : vnKv <= 60 ? 5 : 6;
}

/**
 * What everything connected to a node can carry together. Infinity when that is unknown, or where any missing power comes
 * from.
 *
 * A limit in the wrong unit counts as unknown. Otherwise it would hide a load in the wrong unit.
 */
function capacityAtNodes(
  network: Network, supply: Supply, lines: readonly Line[], transformers: readonly Transformer[],
  threeWindings: readonly ThreeWindingTransformer[],
): Float64Array {
  const { from, to, nodeOfBus, vaUnloaded } = supply;
  const capacity = new Float64Array(vaUnloaded.length);
  const add = (branch: number, mva: number): void => {
    if (!isConnected(supply, branch)) return;
    capacity[from[branch]] += mva;
    capacity[to[branch]] += mva;
  };
  for (const line of lines) {
    const kv = network.buses.get(line.fromBus).vnKv;
    const isWrong = isLimitInAmps(line, kv) || isPercentage(line.df);
    const mva = isWrong ? Infinity : Math.sqrt(3) * kv * (line.maxIKa ?? Infinity) * line.df * line.parallel;
    add(line.id, mva);
  }
  for (const transformer of transformers) {
    const isWrong = ratingsInKva(transformer).length > 0 || isPercentage(transformer.df);
    const mva = isWrong ? Infinity : transformer.snMva * transformer.df * transformer.parallel;
    add(network.lines.size + transformer.id, mva);
  }
  for (const transformer of threeWindings) {
    const k = firstPairOf(network, transformer);
    const nodes = [from[k], to[k], to[k + 1]];
    if (nodes.filter((node) => node >= 0).length < 2) continue;
    const isWrong = ratingsInKva(transformer).length > 0;
    windingsOf(transformer).forEach(({ snMva }, side) => {
      if (nodes[side] >= 0) capacity[nodes[side]] += isWrong ? Infinity : snMva;
    });
  }
  for (const { inService, bus } of [...network.externalGrids, ...[...network.generators].filter(({ slack }) => slack)]) {
    if (inService) capacity[nodeOfBus[bus]] = Infinity;
  }
  return capacity;
}
