import { type Network, runUnknownPhases, type UnknownPhasesOptions, type UnknownPhasesResult } from "powerlib";
import { LONGEST_MS } from "./tool.ts";

/** How much of the time is for drawing unknown phases. The rest is for the one draw that gets calculated in full. */
export const MS_FOR_DRAWS = 0.6 * LONGEST_MS;
/** In a large grid, even the fewest draws that say something can take longer. But from here on, too little would be left for the rest. */
const MOST_MS_FOR_DRAWS = 0.8 * LONGEST_MS;

/** There is no time for the draws of a grid. */
export class OutOfTime extends Error {}

/** A grid that the usual calculations can use. If nobody knows some phases, it has those of one draw. */
export interface GridWithPhases {
  readonly network: Network;
  /** What unknown phases can lead to. Undefined if all are known. */
  readonly drawn: UnknownPhasesResult | undefined;
}

const phasesIn = ({ loads, staticGenerators, batteries }: Network) =>
  [...loads, ...staticGenerators, ...batteries].flatMap(({ inService, phase }) =>
    inService && phase !== undefined && phase !== "all" ? [phase] : []);
/** Whether anything is on a single phase, be it a known one or not. */
export const hasPhases = (network: Network): boolean => phasesIn(network).length > 0;

/**
 * Returns a function that draws the unknown phases of one grid after the other. If there is no time for all of them, every
 * grid gets fewer draws. If not even that helps, it throws OutOfTime.
 */
export function phaseDrawer(options: UnknownPhasesOptions, grids = 1): (network: Network) => UnknownPhasesResult | undefined {
  const start = performance.now();
  const stopIfLate = (now: number): void => {
    if (now > start + MOST_MS_FOR_DRAWS) throw new OutOfTime();
  };
  let left = grids;
  let draws: number | undefined;
  let longestSoFar = 0;
  return (network) => {
    const shares = left--;
    if (!phasesIn(network).includes("unknown")) return undefined;
    const before = performance.now();
    // The others are as large, so they take about as long.
    stopIfLate(before + longestSoFar);
    const longestMs = Math.max(1, start + MS_FOR_DRAWS - before) / shares;
    const drawn = runUnknownPhases(network, { ...options, draws, longestMs, onDraw: () => stopIfLate(performance.now()) });
    longestSoFar = Math.max(longestSoFar, performance.now() - before);
    draws = drawn.draws.length;
    return drawn;
  };
}

/** Gives all variants equally many draws, and takes the same one of them for the usual calculations. */
export function inSameDraw<Variant extends GridWithPhases>(variants: readonly Variant[]): Variant[] {
  const fewest = Math.min(...variants.map(({ drawn }) => drawn?.draws.length ?? Infinity));
  const all = variants.map((variant) => ({ ...variant, drawn: variant.drawn?.firstDraws(fewest) }));
  const first = all.find(({ drawn }) => drawn?.evenly.converged)?.drawn;
  const number = first === undefined ? 0 : first.draws.indexOf(first.typical);
  return all.map((variant) => {
    const { drawn } = variant;
    if (drawn === undefined) return variant;
    // Without a solution for an even spread, nothing was drawn.
    return { ...variant, network: (drawn.evenly.converged ? drawn.draws[number] : drawn.evenly).network };
  });
}
