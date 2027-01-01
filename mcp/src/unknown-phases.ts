import { type Network, runUnknownPhases, type UnknownPhasesOptions, type UnknownPhasesResult } from "powerlib";

/** A grid that the usual calculations can use. If nobody knows some phases, it has those of one draw. */
export interface GridWithPhases {
  readonly network: Network;
  /** What unknown phases can lead to. Undefined if all are known. */
  readonly drawn: UnknownPhasesResult | undefined;
}

/** Fewer homes can all need their full power at once. From here on, they are much like the built-in average. */
const MANY_HOMES = 20;
const CALCULATE_A_YEAR =
  "Before you answer, calculate a whole year too, unless the user named such a moment. Only a year shows whether the grid is " +
  'strong enough. Send your changes again with overTime {} and a profile for everything: "home" with mwhPerYear (3 is usual in ' +
  'Germany) for homes, "single car" for chargers, "solar" for roofs.';

/** At how many buses up to 1 kV something draws power. In a village, that is the number of homes. */
const homesIn = ({ buses, loads }: Network): number =>
  new Set([...loads].flatMap(({ bus, inService }) => (inService && buses.get(bus).vnKv <= 1 ? [bus] : []))).size;

/**
 * Says around an answer what one moment cannot show. In a village, everything at once is easily taken for the usual case, and
 * the transformer for too small. Where only the start of the answer said so, models answered without the year.
 */
export function aboutOneMoment(answer: string, networks: readonly Network[]): string {
  const moment = "This is one moment, in which every load and generator has its pMw at once.";
  const homes = Math.max(...networks.map(homesIn));
  if (homes < MANY_HOMES) return `${moment}\n\n${answer}`;
  return [`${moment} Homes and cars at ${homes} buses never have full power all at once.`, answer, CALCULATE_A_YEAR].join("\n\n");
}

const phasesIn = ({ loads, staticGenerators, batteries }: Network) =>
  [...loads, ...staticGenerators, ...batteries].flatMap(({ inService, phase }) =>
    inService && phase !== undefined && phase !== "all" ? [phase] : []);
/** Whether anything is on a single phase, be it a known one or not. */
export const hasPhases = (network: Network): boolean => phasesIn(network).length > 0;

/**
 * Returns a function that draws the unknown phases of one grid after the other. If there is no time for all of them, every
 * grid gets fewer draws.
 */
export function phaseDrawer(
  options: UnknownPhasesOptions, longestMs: number, grids = 1,
): (network: Network) => UnknownPhasesResult | undefined {
  const end = performance.now() + longestMs;
  let left = grids;
  let draws: number | undefined;
  return (network) => {
    const shares = left--;
    if (!phasesIn(network).includes("unknown")) return undefined;
    const drawn = runUnknownPhases(network, { ...options, draws, longestMs: Math.max(1, end - performance.now()) / shares });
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
