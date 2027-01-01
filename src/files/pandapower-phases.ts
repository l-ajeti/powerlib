import { PHASES } from "../model/phases.ts";
import { isLowVoltage } from "../model/short-circuit-case.ts";
import type { Phase } from "../network/equipment.ts";
import { numberIn, type Row } from "./pandapower-tables.ts";

/** A part of an asymmetric load or static generator. Without a phase, it is spread evenly over all three. */
interface Part {
  readonly phase?: Phase;
  readonly pMw: number;
  readonly qMvar: number;
  /** NaN if the file does not say it. */
  readonly snMva: number;
}

const LETTERS = ["a", "b", "c"];

/**
 * Splits a row of asymmetric_load or asymmetric_sgen into one part for each phase that has any power, and says what there is to
 * know about that. Everything in powerlib is either on a single phase, or spread evenly.
 */
export function splitByPhase(row: Row, what: string, vnKv: number, hasNeutral: boolean): { parts: readonly Part[]; note?: string } {
  const powers = LETTERS.map((letter, k) => {
    const [pMw, qMvar] = [numberIn(row[`p_${letter}_mw`]), numberIn(row[`q_${letter}_mvar`])];
    return { phase: PHASES[k], pMw, qMvar, size: Math.hypot(pMw, qMvar), ownRating: row[`sn_${letter}_mva`] };
  });
  const sumOf = (field: "pMw" | "qMvar" | "size"): number => powers.reduce((sum, power) => sum + power[field], 0);
  const evenly = [{ pMw: sumOf("pMw"), qMvar: sumOf("qMvar"), snMva: numberIn(row.sn_mva) }];
  if (powers.every(({ pMw, qMvar }) => pMw === powers[0].pMw && qMvar === powers[0].qMvar)) return { parts: evenly };
  const spread = "calculated with the power spread evenly over the three phases, because";
  if (row.type === "delta") return { parts: evenly, note: `${spread} it is connected between them (type "delta").` };
  if (!isLowVoltage(vnKv) && !hasNeutral) {
    const why = `grids with ${vnKv} kV usually have no neutral, and the file does not say otherwise (x0x_max of ext_grid).`;
    return { parts: evenly, note: `${spread} ${why}` };
  }
  const parts = powers.filter(({ size }) => size !== 0).map(({ phase, pMw, qMvar, size, ownRating }) =>
    ({ phase, pMw, qMvar, snMva: numberIn(ownRating, (numberIn(row.sn_mva) * size) / sumOf("size")) }));
  const note = `each phase is a ${what} of its own here, with L1, L2 or L3 at the end of its name.`;
  return parts.length === 1 ? { parts } : { parts, note };
}
