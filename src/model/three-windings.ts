import { add, type Complex, inverse, scale, subtract, times } from "../linalg/complex.ts";
import type { ThreeWindingTransformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { magnetisingBranch, radians, tapEffect, type TransformerModel, writeCircuit } from "./transformer.ts";

/** Everything below is in this order. */
export const SIDES = ["hv", "mv", "lv"] as const;
/** The three pairs of windings. Each one counts as a branch, from its first to its second winding. */
export const PAIRS = [[0, 1], [0, 2], [1, 2]] as const;

/** Position of the first of the three branches, which follow after those of all lines and transformers. */
export const firstPairOf = ({ lines, transformers }: Network, { id }: ThreeWindingTransformer): number =>
  lines.size + transformers.size + PAIRS.length * id;

/** How far each winding lags behind the point where all three meet, in radians. */
export function windingLags(transformer: ThreeWindingTransformer): number[] {
  const { tapSide, shiftMvDegree, shiftLvDegree } = transformer;
  const { turn } = tapEffect(transformer);
  return [0, shiftMvDegree, shiftLvDegree].map((shift, i) => radians(shift) - (tapSide === SIDES[i] ? turn : 0));
}

/** The impedance of each winding up to the point where all three meet, in per unit of the high-voltage rating. */
export function windingImpedances(transformer: ThreeWindingTransformer): Complex[] {
  const { snHvMva, snMvMva, snLvMva } = transformer;
  const between = (vkPercent: number, vkrPercent: number, mva: number): Complex =>
    scale([vkrPercent, Math.sqrt(vkPercent * vkPercent - vkrPercent * vkrPercent)], snHvMva / mva / 100);
  const hvMv = between(transformer.vkHvPercent, transformer.vkrHvPercent, Math.min(snHvMva, snMvMva));
  const mvLv = between(transformer.vkMvPercent, transformer.vkrMvPercent, Math.min(snMvMva, snLvMva));
  const hvLv = between(transformer.vkLvPercent, transformer.vkrLvPercent, Math.min(snHvMva, snLvMva));
  // A current through two windings meets the sum of their impedances. One of the three is often a little negative.
  const own = (a: Complex, b: Complex, other: Complex): Complex => scale(subtract(add(a, b), other), 1 / 2);
  return [own(hvMv, hvLv, mvLv), own(hvMv, mvLv, hvLv), own(hvLv, mvLv, hvMv)];
}

/** Stands in for an impedance of 0. It is too small to change any result noticeably. */
const ALMOST_ZERO = 1e-7;

/** Writes one circuit for each pair of windings, as described in Branches. An open winding carries no current. */
export function writeThreeWindings(
  y: Float64Array,
  offset: number,
  transformer: ThreeWindingTransformer,
  busKv: readonly number[],
  isOpen: readonly boolean[],
  model: TransformerModel,
  baseMva: number,
): void {
  const { snHvMva, vnHvKv, vnMvKv, vnLvKv, pfeKw, i0Percent, tapSide, tapAtStarPoint } = transformer;
  const lags = windingLags(transformer);
  const arm = new Float64Array(8);
  const meeting = SIDES.length;
  let matrix = Array.from({ length: meeting + 1 }, () => Array.from({ length: meeting + 1 }, (): Complex => [0, 0]));
  windingImpedances(transformer).forEach((z, i) => {
    const size = tapSide === SIDES[i] ? tapEffect(transformer).size : 1;
    const circuit = {
      mva: snHvMva,
      z: Math.hypot(...z) < ALMOST_ZERO ? ([0, ALMOST_ZERO] as const) : z,
      // Iron losses and no-load current belong to the high-voltage winding, as in pandapower.
      magnetising: i === 0 ? magnetisingBranch(pfeKw, i0Percent, snHvMva) : ([0, 0] as const),
      // The impedance applies to the voltage at the bus. Taps at the star point leave that one as it is.
      fromKv: [vnHvKv, vnMvKv, vnLvKv][i] * (tapAtStarPoint ? 1 : size),
      toKv: vnHvKv / (tapAtStarPoint ? size : 1),
      lag: -lags[i],
    };
    writeCircuit(arm, 0, circuit, busKv[i], vnHvKv, model, baseMva);
    matrix[i][i] = [arm[0], arm[1]];
    matrix[i][meeting] = [arm[2], arm[3]];
    matrix[meeting][i] = [arm[4], arm[5]];
    matrix[meeting][meeting] = add(matrix[meeting][meeting], [arm[6], arm[7]]);
  });

  for (const node of [meeting, ...SIDES.keys()]) if (node === meeting || isOpen[node]) matrix = without(matrix, node);
  PAIRS.forEach(([a, b], k) => {
    const at = offset + 8 * k;
    // Each winding belongs to two pairs, and each of them gets half of what it draws by itself.
    y.set(scale(matrix[a][a], 1 / 2), at);
    y.set(matrix[a][b], at + 2);
    y.set(matrix[b][a], at + 4);
    y.set(scale(matrix[b][b], 1 / 2), at + 6);
  });
}

/** Eliminates a node that no current flows into from outside. */
function without(matrix: readonly Complex[][], node: number): Complex[][] {
  const pivot = inverse(matrix[node][node]);
  return matrix.map((row, i) =>
    row.map((value, j): Complex => {
      if (i === node || j === node) return [0, 0];
      return subtract(value, times(times(row[node], pivot), matrix[node][j]));
    }),
  );
}
