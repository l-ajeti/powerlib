import { findSupply } from "../model/supply.ts";
import { describe } from "../network/describe.ts";
import type { Network } from "../network/network.ts";
import { onPhase, sortedVoltages, type VoltageAt } from "../results/busiest-phase.ts";
import type { EngineResult } from "../results/result-types.ts";
import { biggestStep } from "./biggest-step.ts";
import { MOST_UNEVEN } from "./check-phases.ts";
import { andOthers, Findings, short } from "./findings.ts";

type Solved = Extract<EngineResult, { converged: true }>;

const [LOWEST_PU, HIGHEST_PU, HIGHEST_PERCENT] = [0.8, 1.2, 500];

/** Warns about results that no real grid would show. They nearly always come from a mistake in the input. */
export function checkResult(network: Network, result: Solved): string[] {
  const warnings: string[] = [];
  /** The worst one comes first. */
  const checkVoltage = (voltages: readonly VoltageAt[], side: string, limit: number): void => {
    if (voltages.length === 0) return;
    const [first, ...others] = new Set(voltages.map(({ id }) => describe(network, "Bus", network.buses.get(id))));
    const { vmPu, phase } = voltages[0];
    const voltageOf = ({ phases, vmPu: same }: Solved["buses"][number]): number =>
      phases === undefined || phase === undefined ? same : phases[phase].vmPu;
    const step = biggestStep(network, findSupply(network), (bus) => voltageOf(result.buses[bus]));
    const where = step ? ` The largest voltage difference is ${short(step.pu)} pu, across ${step.label}.` : "";
    const voltage = `${short(vmPu)} pu${onPhase(phase)} is far ${side} what a real grid runs at.`;
    warnings.push(`${first}: ${voltage}${andOthers(`Also ${side} ${limit} pu:`, others)}${where}`);
  };
  const voltages = sortedVoltages(result.buses);
  checkVoltage(voltages.filter(({ vmPu }) => vmPu < LOWEST_PU), "below", LOWEST_PU);
  checkVoltage(voltages.filter(({ vmPu }) => vmPu > HIGHEST_PU).reverse(), "above", HIGHEST_PU);

  const loadings = [
    ...result.lines.map(({ id, loadingPercent = 0 }) => ({ kind: "Line", item: network.lines.get(id), loadingPercent })),
    ...result.transformers.map(({ id, loadingPercent }) => {
      return { kind: "Transformer", item: network.transformers.get(id), loadingPercent };
    }),
    ...result.threeWindingTransformers.map(({ id, loadingPercent }) => {
      return { kind: "Three-winding transformer", item: network.threeWindingTransformers.get(id), loadingPercent };
    }),
  ];
  const overloaded = loadings.filter((a) => a.loadingPercent > HIGHEST_PERCENT)
    .sort((a, b) => b.loadingPercent - a.loadingPercent);
  if (overloaded.length > 0) {
    const [first, ...others] = overloaded.map(({ kind, item }) => describe(network, kind, item));
    const hint = "Check its rating and the power that flows through it.";
    const more = andOthers(`Also above ${HIGHEST_PERCENT}%:`, others);
    warnings.push(`${first}: ${short(overloaded[0].loadingPercent)}% loaded. ${hint}${more}`);
  }
  return [...warnings, ...unevenPhases(network, result), ...generatorsBeyondLimits(network, result)];
}

/** Warns about phases that are more uneven than they may be. */
export function unevenPhases(network: Network, { buses }: Solved): string[] {
  const uneven = buses.filter(({ unbalancePercent = 0 }) => unbalancePercent > MOST_UNEVEN)
    .sort((a, b) => b.unbalancePercent! - a.unbalancePercent!);
  if (uneven.length === 0) return [];
  const [first, ...others] = uneven.map((bus) => describe(network, "Bus", bus));
  const limit = `Europe's standard for voltage quality (EN 50160) allows ${MOST_UNEVEN}%. Check if too much is on the same phase.`;
  const more = andOthers(`Also above ${MOST_UNEVEN}%:`, others);
  return [`${first}: its phases are ${short(uneven[0].unbalancePercent!)}% uneven. ${limit}${more}`];
}

/** Warns about generators that hold their voltage with more reactive power than they can supply. */
function generatorsBeyondLimits(network: Network, result: Solved): string[] {
  const beyond = new Findings();
  for (const { id, qMvar } of result.generators) {
    const generator = network.generators.get(id);
    const { inService, bus, vmPu, minQMvar = -Infinity, maxQMvar = Infinity } = generator;
    if (!inService || !result.buses[bus].energised) continue;
    const margin = Math.max(1e-6, 1e-3 * Math.abs(qMvar));
    const warn = (field: string, limit: number): void => {
      const hint = "With enforceReactiveLimits set to true, the generator stops at its limit and the voltage changes.";
      const text = `holding ${Number(vmPu.toFixed(5))} pu takes ${short(qMvar)} Mvar, but ${field} is ${limit}. ${hint}`;
      beyond.add(field, describe(network, "Generator", generator), text);
    };
    if (qMvar > maxQMvar + margin) warn("maxQMvar", maxQMvar);
    if (qMvar < minQMvar - margin) warn("minQMvar", minQMvar);
  }
  return beyond.messages;
}
