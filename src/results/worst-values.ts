import type { BusId, LineId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { CONDUCTORS, emptyMoment, isAbove, isBelow, limitedIn, type MomentValues } from "./collect-over-time.ts";
import { readMoment } from "./measure-moment.ts";
import type { PowerFlowResult } from "./result-types.ts";
import type { LoadedOverTime, TimeSeriesResult } from "./time-series-types.ts";
import type { WorstValue, WorstValues } from "./unknown-phases-types.ts";

/** Each of the values that can be too low or too high. */
export const KINDS = [
  "lowestVoltage", "highestVoltage", "busiestLine", "busiestTransformer", "highestUnbalance",
] as const satisfies ReadonlyArray<keyof WorstValues>;
export type Kind = (typeof KINDS)[number];

export const NO_SOLUTION: WorstValues = {
  converged: false, lowestVoltage: undefined, highestVoltage: undefined, busiestLine: undefined, busiestTransformer: undefined,
  highestUnbalance: undefined,
};

/** Returns a function that finds what is worst in the whole grid at a moment. Over time, it also says when that is. */
export function worstFinder(network: Network): (moment: MomentValues, when?: { time: string; step: number }) => WorstValues {
  const [lines, pairs] = [network.lines.size, network.lines.size + network.transformers.size];
  const isLimited = limitedIn(network);
  return ({ lowestPu, highestPu, lowestOn, highestOn, loadingPercent, busiestOn, unbalancePercent }, when) => {
    const at = <Id extends number>(values: Float64Array, on: Uint8Array | undefined, index: number, first = 0) => {
      const phase = on && CONDUCTORS[on[index]];
      return index < 0 ? undefined : { value: values[index], id: (index - first) as Id, ...(phase && { phase }), ...when };
    };
    const loaded = (first: number, end: number): number => highest(loadingPercent, first, end, isLimited);
    const transformer = loaded(lines, loadingPercent.length);
    const [list, first] = transformer < pairs ? ["transformers", lines] as const : ["threeWindingTransformers", pairs] as const;
    const busiestTransformer = at(loadingPercent, busiestOn, transformer, first);
    return {
      converged: true,
      lowestVoltage: at<BusId>(lowestPu, lowestOn, lowest(lowestPu)),
      highestVoltage: at<BusId>(highestPu, highestOn, highest(highestPu)),
      busiestLine: at<LineId>(loadingPercent, busiestOn, loaded(0, lines)),
      busiestTransformer: busiestTransformer && { ...busiestTransformer, list },
      highestUnbalance: at<BusId>(unbalancePercent, undefined, highest(unbalancePercent)),
    };
  };
}

// Comparing with NaN is always false, so buses without supply and lines without a limit take no part.
function highest(values: Float64Array, first = 0, end = values.length, counts?: Uint8Array): number {
  let [index, most] = [-1, -Infinity];
  for (let i = first; i < end; i++) if (values[i] > most && counts?.[i] !== 0) [index, most] = [i, values[i]];
  return index;
}

function lowest(values: Float64Array): number {
  let [index, least] = [-1, Infinity];
  for (let i = 0; i < values.length; i++) if (values[i] < least) [index, least] = [i, values[i]];
  return index;
}

/** What is worst in a grid whose phases are all known, at one moment. */
export function worstNow(network: Network, result: PowerFlowResult): WorstValues {
  if (!result.converged) return NO_SOLUTION;
  const moment = emptyMoment(network);
  readMoment(result, moment);
  return worstFinder(network)(moment);
}

/** The same over time. */
export function worstOverTime(result: TimeSeriesResult): WorstValues {
  const { network, hoursWithoutSolution, lowestVoltage, highestVoltage, highestUnbalance } = result;
  if (hoursWithoutSolution > 0) return NO_SOLUTION;
  const isLimited = limitedIn(network);
  let number = 0;
  const loadingsIn = (items: ReadonlyArray<LoadedOverTime<number>>): WorstValue[] =>
    items.flatMap(({ id, highest }) => (isLimited[number++] && highest !== undefined ? [{ ...highest, id }] : []));
  const highestOf = <One extends WorstValue>(all: readonly One[]): One | undefined =>
    all.reduce<One | undefined>((most, one) => (most === undefined || one.value > most.value ? one : most), undefined);
  const busiestLine = highestOf(loadingsIn(result.lines)) as WorstValues["busiestLine"];
  const busiestTransformer = highestOf((["transformers", "threeWindingTransformers"] as const).flatMap((list) =>
    loadingsIn(result[list]).map((one) => ({ ...one, list }))));
  return { converged: true, lowestVoltage, highestVoltage, busiestLine, busiestTransformer, highestUnbalance };
}

/** Turns a value into one that is always higher the worse it is. A grid without a solution is the worst. */
export function badness(kind: Kind, { converged, [kind]: worst }: WorstValues): number {
  if (!converged) return Infinity;
  if (worst === undefined) return -Infinity;
  return kind === "lowestVoltage" ? -worst.value : worst.value;
}

/** The worse of two, each value on its own. If both are the same, the earlier moment counts, and otherwise the first one. */
export function worse(one: WorstValues, other: WorstValues): WorstValues {
  if (!one.converged) return one;
  if (!other.converged) return other;
  return { converged: true, ...Object.fromEntries(KINDS.map((kind) => [kind, isWorse(kind, other, one) ? other[kind] : one[kind]])) } as WorstValues;
}

function isWorse(kind: Kind, { [kind]: one }: WorstValues, { [kind]: other }: WorstValues): boolean {
  if (one === undefined || other === undefined) return other === undefined;
  const [isOver, isUnder] = kind === "lowestVoltage" ? [isBelow, isAbove] : [isAbove, isBelow];
  if (isOver(one.value, other.value)) return true;
  return !isUnder(one.value, other.value) && (one.step ?? 0) < (other.step ?? 0);
}
