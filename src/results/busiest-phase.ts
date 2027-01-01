import { PHASES } from "../model/phases.ts";
import type { BusId, Phase } from "../network/equipment.ts";
import type { BusResult, ConvergedPowerFlow, Phases } from "./result-types.ts";

/** The voltage of one phase at a bus. Without a phase, all three have it. */
export interface VoltageAt {
  readonly id: BusId;
  readonly vmPu: number;
  readonly phase: Phase | undefined;
}

/** Phases that differ by less in per unit count as the same. */
export const SAME_PU = 1e-6;

/** The voltages that limits apply to: those of each phase, or the one that all of them have. */
export function voltagesAt({ id, vmPu, phases }: BusResult): readonly VoltageAt[] {
  const each = phases === undefined ? [] : PHASES.map((phase) => ({ id, vmPu: phases[phase].vmPu, phase }));
  return each.some((voltage) => Math.abs(voltage.vmPu - each[0].vmPu) > SAME_PU) ? each : [{ id, vmPu, phase: undefined }];
}

/** All of them at buses with supply, from the lowest to the highest. */
export const sortedVoltages = (buses: ConvergedPowerFlow["buses"]): VoltageAt[] =>
  buses.filter(({ energised }) => energised).flatMap(voltagesAt).sort((a, b) => a.vmPu - b.vmPu);

/** The highest of some value that goes by the voltage of each phase, such as how far it is from 1 pu. */
export const highestOver = ({ vmPu, phases }: BusResult, valueAt: (vmPu: number) => number): number =>
  phases === undefined ? valueAt(vmPu) : Math.max(...PHASES.map((phase) => valueAt(phases[phase].vmPu)));

/** " on L2", or nothing if all phases are the same. */
export const onPhase = (phase: Phase | undefined): string => (phase === undefined ? "" : ` on ${phase}`);

/** Less than this in percentage points does not make one phase busier than the others. */
export const SAME_PERCENT = 0.05;
/**
 * If everything is on one phase, the neutral carries as much. Only rounding could say which of them has more, so the phase
 * counts unless the neutral has more by this share.
 */
export const SAME_SHARE = 1e-6;

/** Where the loading of a line or transformer is highest. Undefined if it is the same everywhere. */
export function busiestOf(
  { loadingPercent, phases }: { loadingPercent: number | undefined; phases?: Phases<{ loadingPercent: number | undefined }> },
): Phase | "neutral" | undefined {
  if (phases === undefined || loadingPercent === undefined) return undefined;
  const loadings = PHASES.map((phase) => phases[phase].loadingPercent ?? 0);
  const busiest = loadings.findIndex((loading) => loading >= loadingPercent * (1 - SAME_SHARE));
  if (busiest < 0) return "neutral";
  return loadingPercent - Math.min(...loadings) < SAME_PERCENT ? undefined : PHASES[busiest];
}

/** The same in words: " on L2", " in the neutral", or nothing. */
export function busiestConductor(result: Parameters<typeof busiestOf>[0]): string {
  const busiest = busiestOf(result);
  return busiest === "neutral" ? " in the neutral" : onPhase(busiest);
}
