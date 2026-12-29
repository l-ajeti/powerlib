import { findSupply } from "../model/supply.ts";
import { busName, describe } from "../network/describe.ts";
import type { BusId, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { KIND_OF } from "../network/grid-json.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import { switchProblem } from "../network/switch-place.ts";
import { automaticTaps } from "../tap-changers.ts";
import { checkLine, isImpedance, linesWithTotalOhms } from "./check-line.ts";
import { checkPower } from "./check-power.ts";
import { checkLoops, checkSupply } from "./check-supply.ts";
import { checkUnusedBands } from "./check-tap-changers.ts";
import { checkTransformer, impedanceMismatch, voltageMismatch } from "./check-transformer.ts";
import { converted, Findings, short, shortList } from "./findings.ts";

export interface GridWarnings {
  /** Unlikely values that change the voltages, the ones with the largest effect first. They can explain a failure. */
  readonly causes: readonly string[];
  /** Whether such values are normal, because the grid is converted from per unit. Then only a failure makes them matter. */
  readonly isConverted: boolean;
  /** Everything else, such as unlikely limits. It cannot keep a grid from being solved. */
  readonly others: readonly string[];
}

/** What stands out in the equipment itself, no matter what is calculated. */
export interface EquipmentFindings extends Pick<GridWarnings, "isConverted"> {
  /** What cannot be right. */
  readonly wrong: Findings;
  /** Unlikely values. */
  readonly values: Findings;
  /** The same for limits, which only matter for the loading. */
  readonly harmless: Findings;
  /** Everything in service. */
  readonly lines: readonly Line[];
  readonly transformers: readonly Transformer[];
  readonly threeWindings: readonly ThreeWindingTransformer[];
}

export function checkEquipment(network: Network): EquipmentFindings {
  const [wrong, values, harmless] = [new Findings(), new Findings(), new Findings()];
  const lines = [...network.lines].filter((line) => line.inService);
  const transformers = [...network.transformers].filter((transformer) => transformer.inService);
  // Grids converted from per unit have lines of 1 km that carry the values of the whole line. The ratings of their
  // transformers are only limits that the other values do not have to fit, and one load can stand for a whole region.
  const isConverted =
    lines.every((line) => line.lengthKm === 1) && (lines.length >= 3 || network.transformerModel === "pi");

  // Limits only matter for the loading. If all short-circuit voltages are tiny, they are shares and not percentages.
  const rated = transformers.filter((transformer) => hasLimit(transformer));
  const areShares = rated.length > 0 && rated.every(({ vkPercent }) => Math.abs(vkPercent) < 1);
  const minor = ["maxIKa", "heat", "df", ...(areShares ? ["vkPercent"] : [])];
  /** Collects warnings about one piece of equipment. */
  const warnAbout = (kind: string, label: string) => (rule: string, text: string): void =>
    (minor.includes(rule) ? harmless : values).add(`${kind} ${rule}`, label, text);

  const { frequencyHz } = network;
  if (![16.7, 25, 50, 60, 400].some((usual) => Math.abs(frequencyHz / usual - 1) < 0.01)) {
    values.add("frequencyHz", "The network", `frequencyHz is ${frequencyHz}, where 50 or 60 is normal.`);
  }
  for (const bus of network.buses) {
    const hint = `It is in kV, so ${bus.vnKv} V is ${converted(bus.vnKv, 0.001)}.`;
    if (bus.vnKv > 1500) wrong.add("vnKv", describe(network, "Bus", bus), `vnKv is ${bus.vnKv}. ${hint}`);
  }
  checkHeldVoltages(network, wrong);

  for (const line of lines) {
    const label = describe(network, "Line", line);
    const [from, to] = [network.buses.get(line.fromBus).vnKv, network.buses.get(line.toBus).vnKv];
    if (Math.max(from, to) > 1.1 * Math.min(from, to)) {
      const ends = `${busName(network, line.fromBus)} (${from} kV) and ${busName(network, line.toBus)} (${to} kV)`;
      wrong.add("ends", label, `it joins ${ends}. That takes a transformer, or one of them has the wrong vnKv.`);
    } else {
      checkLine(line, from, frequencyHz, !isConverted && !isImpedance(line), warnAbout("Line", label));
    }
  }

  const [first, ...others] = isConverted ? [] : linesWithTotalOhms(lines);
  if (first !== undefined) {
    const names = shortList([first, ...others].map((line) => describe(network, "Line", line)));
    const perKmValue = converted(first.rOhmPerKm, 1 / first.lengthKm);
    const hint = `They belong to one km, so ${first.rOhmPerKm} ohm over ${first.lengthKm} km is ${perKmValue}.`;
    values.add("total ohms", names, `rOhmPerKm and xOhmPerKm grow with the length, like values of the whole line. ${hint}`);
  }

  for (const transformer of transformers) {
    const label = describe(network, "Transformer", transformer);
    const mismatch = voltageMismatch(network, transformer);
    if (mismatch !== undefined) wrong.add("rated voltage", label, mismatch);
    else checkTransformer(network, transformer, warnAbout("Transformer", label));
  }
  const threeWindings = [...network.threeWindingTransformers].filter((transformer) => transformer.inService);
  for (const transformer of threeWindings) {
    const kind = "Three-winding transformer";
    const label = describe(network, kind, transformer);
    const [voltages, impedances] = [voltageMismatch(network, transformer), impedanceMismatch(transformer)];
    if (voltages !== undefined) wrong.add("rated voltage", label, voltages);
    else if (impedances !== undefined) wrong.add("impedances", label, impedances);
    else checkTransformer(network, transformer, warnAbout(kind, label));
  }

  for (const item of network.switches) {
    const problem = switchProblem(network, item);
    if (problem !== undefined) wrong.add("switch", describe(network, "Switch", item), problem);
  }
  return { wrong, values, harmless, isConverted, lines, transformers, threeWindings };
}

/** Refuses a grid that cannot be right, and returns warnings about unlikely values, with the probable mistake. */
export function checkGrid(network: Network): GridWarnings {
  const { wrong, values, harmless, isConverted, lines, transformers, threeWindings } = checkEquipment(network);
  const power = new Findings();
  const problems = wrong.messages;
  if (problems.length > 0) throw new NetworkError(problems);
  const supply = findSupply(network);
  checkLoops(network, supply, lines, transformers, threeWindings, power);
  checkPower(network, supply, lines, transformers, threeWindings, power);
  checkSupply(network, supply, harmless);
  checkUnusedBands(network, harmless);
  return { causes: [...power.messages, ...values.messages], isConverted, others: harmless.messages };
}

function checkHeldVoltages(network: Network, wrong: Findings): void {
  const check = (label: () => string, bus: BusId, field: string, value: number): void => {
    if (value >= 0.5 && value <= 1.5) return;
    const inKv = value / network.buses.get(bus).vnKv;
    let hint = "";
    if (inKv > 0.5 && inKv < 1.5) hint = `, so ${value} kV is ${short(inKv)}`;
    else if (value > 50 && value < 150) hint = `, so ${value}% is ${converted(value, 0.01)}`;
    wrong.add(field, label(), `${field} is ${value}. It is a share of the bus voltage${hint}.`);
  };
  for (const [kind, items] of [["External grid", network.externalGrids], ["Generator", network.generators]] as const) {
    for (const item of items) if (item.inService) check(() => describe(network, kind, item), item.bus, "vmPu", item.vmPu);
  }
  for (const { list, item, bus } of automaticTaps(network)) {
    const label = (): string => describe(network, KIND_OF[list], item);
    check(label, bus, "vmLowerPu", item.vmLowerPu!);
    check(label, bus, "vmUpperPu", item.vmUpperPu!);
  }
}
