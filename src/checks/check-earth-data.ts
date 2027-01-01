import { isCable } from "../model/earth-impedances.ts";
import { type EarthNetwork, MATTERS, type Unknown } from "../model/earth-network.ts";
import { isLowVoltage, USUAL } from "../model/short-circuit-case.ts";
import { isMachine } from "../model/supply.ts";
import { describe } from "../network/describe.ts";
import type { ExternalGrid, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { listed } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { readVectorGroup } from "../network/vector-group.ts";
import { type Assumed, Assumptions, converted, Findings, short } from "./findings.ts";

/** Refuses data for faults to earth that cannot be right, and returns warnings about unlikely values. */
export function checkEarthData(network: Network, checks: boolean): string[] {
  const [wrong, unlikely] = [new Findings(), new Findings()];
  for (const grid of network.externalGrids) {
    if (grid.inService && network.buses.get(grid.bus).inService) checkExternalGrid(network, grid, wrong, unlikely);
  }
  for (const line of network.lines) if (line.inService) checkLine(network, line, unlikely);
  for (const item of network.transformers) if (item.inService) checkTransformer(network, item, unlikely);
  for (const item of network.threeWindingTransformers) if (item.inService) checkTransformer(network, item, unlikely);
  if (wrong.messages.length > 0) throw new NetworkError(wrong.messages);
  return checks ? unlikely.messages : [];
}

function checkExternalGrid(network: Network, grid: ExternalGrid, wrong: Findings, unlikely: Findings): void {
  const label = describe(network, "External grid", grid);
  const { vnKv } = network.buses.get(grid.bus);
  for (const [field, power] of [["ik1MaxKa", "sScMaxMva"], ["ik1MinKa", "sScMinMva"]] as const) {
    const [ik1, mva] = [grid[field], grid[power]];
    if (ik1 === undefined || mva === undefined) continue;
    // Without any impedance on the way back, the current is one and a half times that of three phases.
    const threePhases = mva / (Math.sqrt(3) * vnKv);
    if (ik1 < 1.5 * threePhases) continue;
    const isInAmps = ik1 / 1000 < 1.5 * threePhases;
    const hint = isInAmps ? ` It is in kA, so ${ik1} A is ${converted(ik1, 0.001)}.` : "";
    const most = `${power} ${mva} means ${short(threePhases)} kA for three phases, and one line to earth gives less than 1.5 times that`;
    wrong.add(field, label, `${field} is ${ik1}, but ${most}.${hint}`);
  }
  for (const field of ["x0xMax", "x0xMin", "r0x0Max", "r0x0Min"] as const) {
    const [ratio, most] = [grid[field] ?? 0, field.startsWith("x0x") ? 20 : 5];
    if (ratio > most) unlikely.add(field, label, `${field} is ${ratio}. It is a ratio, so ${ratio}% is ${converted(ratio, 0.01)}.`);
  }
}

function checkLine(network: Network, line: Line, unlikely: Findings): void {
  const { rOhmPerKm: r, cNfPerKm: c, r0OhmPerKm: r0, c0NfPerKm: c0 } = line;
  const label = describe(network, "Line", line);
  if (r0 !== undefined && r0 < 0.9 * r) {
    const text = `r0OhmPerKm is ${r0}, below rOhmPerKm with ${r}. The way back always adds to the resistance.`;
    unlikely.add("r0OhmPerKm", label, text);
  }
  if (c0 === undefined || c <= 0) return;
  if (c0 < 0) {
    unlikely.add("c0NfPerKm", label, `c0NfPerKm is ${c0}, negative unlike cNfPerKm with ${c}.`);
  } else if (c0 > 1.1 * c) {
    const text = `c0NfPerKm is ${c0}, above cNfPerKm with ${c}. It is only the part of the capacitance that leads to earth.`;
    unlikely.add("c0NfPerKm", label, text);
  } else if (c0 > 0 && c0 < c / 20) {
    const hint = `It is in nF, so ${c0} uF is ${converted(c0, 1000)}.`;
    unlikely.add("c0NfPerKm", label, `c0NfPerKm is ${c0}, next to nothing beside cNfPerKm with ${c}. ${hint}`);
  }
}

function checkTransformer(network: Network, item: Transformer | ThreeWindingTransformer, unlikely: Findings): void {
  const isPair = "vkPercent" in item;
  const label = describe(network, isPair ? "Transformer" : "Three-winding transformer", item);
  const warn = (field: string, text: string): void => unlikely.add(`${isPair} ${field}`, label, `${field} is ${text}`);
  const pairs = isPair
    ? ([["vk0Percent", item.vk0Percent, "vkPercent", item.vkPercent]] as const)
    : (["Hv", "Mv", "Lv"] as const).map((side) => {
        return [`vk0${side}Percent`, item[`vk0${side}Percent`], `vk${side}Percent`, item[`vk${side}Percent`]] as const;
      });
  for (const [field, vk0, usualField, vk] of pairs) {
    if (vk0 === undefined) continue;
    const isLikely = (percent: number): boolean => Math.abs(percent / vk) > 0.02 && Math.abs(percent / vk) < 5;
    if (vk0 < 0 && vk > 0) warn(field, `${vk0}, negative unlike ${usualField} with ${vk}.`);
    if (isLikely(vk0)) continue;
    const isShare = isLikely(vk0 * 100);
    const hint = isShare ? ` It is in percent, so a share of ${vk0} is ${converted(vk0, 100)}.` : "";
    warn(field, `${vk0}, far from ${usualField} with ${vk}.${hint}`);
  }
  const { mag0Percent: mag0 } = item;
  const group = item.vectorGroup === undefined ? undefined : readVectorGroup(item.vectorGroup, isPair ? 2 : 3);
  // Next to a delta winding with a bus, the core does not count at all. One inside lets far more current through than a core.
  const least = group === undefined || group.windings.includes("d") ? 0 : group.hasInnerDelta ? 20 : 200;
  if (mag0 !== undefined && mag0 < least) {
    const hint = `It is in percent of ${pairs[0][0]}, so ${mag0} times as much is ${converted(mag0, 100)}.`;
    warn("mag0Percent", `${mag0}, less than transformers have. ${hint}`);
  }
  // The resistance of an earth electrode is often known, and does not belong there.
  const rn = isPair && isLowVoltage(item.vnLvKv) ? (item.rnLvOhm ?? 0) : 0;
  if (rn > 0.1) {
    const hint = "With a fourth conductor, the current returns through it, and the resistance of the earth electrode does not count.";
    warn("rnLvOhm", `${rn}, which leaves next to no current. ${hint}`);
  }
}

/** Says what has to be known for faults to earth, and what was assumed. */
export function describeEarthData(
  network: Network, { gaps, assumed, isUnearthed }: EarthNetwork,
): { missing: string[]; assumptions: string[] } {
  const [missing, assumptions] = [new Findings(), new Assumptions()];
  for (const gap of gaps) missing.add(`${gap.field} ${kindOf(gap)}`, describe(network, kindOf(gap), gap.item), whatIsMissing(gap));
  for (const value of assumed) {
    const isEarthed = !value.nodes.some((node) => isUnearthed[node] === 1);
    // Next to an earthed star point, the capacitance of lines hardly adds anything.
    if (value.field === "c0NfPerKm" && isEarthed) continue;
    assumptions.add(whatIsAssumed(network, value, isEarthed), describe(network, kindOf(value), value.item));
  }
  for (const generator of network.generators) {
    if (!generator.inService || !isMachine(generator) || !network.buses.get(generator.bus).inService) continue;
    assumptions.add("a star point without a connection to earth", describe(network, "Generator", generator));
  }
  return { missing: missing.messages, assumptions: assumptions.messages };
}

export function kindOf({ item }: Unknown): string {
  if ("fromBus" in item) return "Line";
  if ("mvBus" in item) return "Three-winding transformer";
  return "hvBus" in item ? "Transformer" : "External grid";
}

export function whatIsMissing({ field, item }: Unknown): string {
  const example = "mvBus" in item ? '"YNyn0d5"' : '"Dyn5"';
  switch (field) {
    case "vectorGroup":
      return `vectorGroup is missing, how its windings are connected, such as ${example}. Its nameplate has it.`;
    case "mag0Percent": {
      const inner = item.vectorGroup === undefined ? undefined : readVectorGroup(item.vectorGroup, 2);
      const usual = inner?.hasInnerDelta
        ? "Its test report has it. Or add it with three windings."
        : "300 to 1000 is normal with a core of three limbs, and its test report has it.";
      return `mag0Percent is missing, its magnetising impedance for currents to earth in percent of vk0Percent. ${usual}`;
    }
    case "r0OhmPerKm":
      return "r0OhmPerKm and x0OhmPerKm are missing, its impedance per km for currents that return through the earth. Its data sheet or operator has them.";
    default:
      return "x0xMax is missing, the reactance of that grid for currents to earth divided by the usual one. Its operator knows it. The highest current from one line to earth there, ik1MaxKa, does as well.";
  }
}

/**
 * What stands in for the unknown impedance of a line for currents that return through the earth or the neutral. Up to 1 kV, it
 * is that of a neutral as thick as the phases, and the hint says what a thinner one would change.
 */
export function assumedForReturn(network: Network, line: Line, hint: string, why = "as usual"): Assumed {
  const [r, x] = [line.r0OhmPerKm === undefined, line.x0OhmPerKm === undefined];
  const isLow = isLowVoltage(network.buses.get(line.fromBus).vnKv);
  if (isLow && r) return ["100 as neutralPercent, a neutral as thick as the phases,", `With a thinner one, such as 50, ${hint}.`];
  const both = r && x ? "rOhmPerKm and xOhmPerKm as r0OhmPerKm and x0OhmPerKm" : r ? "rOhmPerKm as r0OhmPerKm" : "xOhmPerKm as x0OhmPerKm";
  return `${USUAL.earthReturn} times ${both}, ${isLow ? "as usual" : why},`;
}

const HARDLY_MATTERS = `which changes the given currents by less than ${100 * MATTERS}%`;

function whatIsAssumed(network: Network, value: Unknown, isEarthed: boolean): Assumed {
  const { field, item } = value;
  switch (field) {
    case "r0OhmPerKm": {
      const why = isEarthed ? HARDLY_MATTERS : "which hardly matters without an earthed star point";
      return assumedForReturn(network, item, "less current flows", why);
    }
    case "c0NfPerKm":
      return `${isCable(item) ? "" : "half of "}cNfPerKm as c0NfPerKm, the capacitance to earth,`;
    case "vk0Percent": {
      const isZigzag = item.vectorGroup?.toLowerCase().includes("z") ?? false;
      const what = "the short-circuit voltage for currents to earth,";
      if ("mvBus" in item) return `${USUAL.x0Share} times the usual reactances as vk0HvPercent, vk0MvPercent and vk0LvPercent, ${what}`;
      return isZigzag ? `a tenth of vkPercent as vk0Percent, ${what}` : `${USUAL.x0Share} times the usual reactance as vk0Percent, ${what}`;
    }
    case "vectorGroup":
      return `"${item.vectorGroup}" as vectorGroup, how the windings are connected, because of the stdType,`;
    case "mag0Percent":
      return `no current through its core for the unknown mag0Percent, ${HARDLY_MATTERS},`;
    case "starPoint": {
      const where = listed(value.sides.map((side) => `${side}-voltage`));
      return `a direct connection between star point and earth on the ${where} side, because of the N in vectorGroup,`;
    }
    default:
      return `${USUAL.r0x0} as r0x0Max, the resistance divided by the reactance for currents to earth,`;
  }
}
