import { add, type Complex, inverse, scale, times } from "../linalg/complex.ts";
import type { Transformer } from "../network/equipment.ts";

/** Where the magnetising branch sits: in the middle of the transformer, or split between its two ends. */
export type TransformerModel = "t" | "pi";

type TapChanger = Pick<Transformer, "tapPos" | "tapNeutral" | "tapStepPercent" | "tapStepDegree" | "tapChangerType">;

/** What the tap changer does to the rated voltage of its side: it multiplies it by size and turns it, in radians. */
export function tapEffect(transformer: TapChanger): { size: number; turn: number } {
  const steps = transformer.tapPos - transformer.tapNeutral;
  const stepAngle = radians(transformer.tapStepDegree);
  if (transformer.tapChangerType === "Ideal") return { size: 1, turn: steps * stepAngle };
  // Every step adds the same small voltage, at a fixed angle to the rated voltage.
  const added = (steps * transformer.tapStepPercent) / 100;
  const inPhase = 1 + added * Math.cos(stepAngle);
  const across = added * Math.sin(stepAngle);
  return { size: Math.hypot(inPhase, across), turn: Math.atan2(across, inPhase) };
}

/** The rated voltages at the present tap position, and how far the low-voltage side lags in radians. */
export function ratedVoltages(transformer: Transformer): { hvKv: number; lvKv: number; lag: number } {
  const { vnHvKv, vnLvKv } = transformer;
  const { size, turn } = tapEffect(transformer);
  const lag = radians(transformer.shiftDegree);
  return transformer.tapSide === "lv"
    ? { hvKv: vnHvKv, lvKv: vnLvKv * size, lag: lag - turn }
    : { hvKv: vnHvKv * size, lvKv: vnLvKv, lag: lag + turn };
}

/** The circuit of one pair of windings, in per unit of a rated power and of the rated voltages. */
export interface Circuit {
  readonly mva: number;
  readonly z: Complex;
  readonly magnetising: Complex;
  readonly fromKv: number;
  readonly toKv: number;
  /** How far the to side lags behind, in radians. */
  readonly lag: number;
}

/** Iron losses and no-load current as an admittance to earth, in per unit of the rating. */
export function magnetisingBranch(pfeKw: number, i0Percent: number, mva: number): Complex {
  const i0 = i0Percent / 100;
  const g = pfeKw / 1000 / mva;
  return [g, -Math.sign(i0) * Math.sqrt(Math.max(0, i0 * i0 - g * g))];
}

/** Writes the circuit of a transformer, from the high- to the low-voltage side, as described in Branches. */
export function writeTransformer(
  y: Float64Array,
  offset: number,
  transformer: Transformer,
  hvBusKv: number,
  lvBusKv: number,
  model: TransformerModel,
  baseMva: number,
): void {
  const vk = transformer.vkPercent / 100;
  const r = transformer.vkrPercent / 100;
  const { hvKv, lvKv, lag } = ratedVoltages(transformer);
  const circuit: Circuit = {
    mva: transformer.snMva * transformer.parallel,
    z: [r, Math.sign(vk) * Math.sqrt(vk * vk - r * r)],
    magnetising: magnetisingBranch(transformer.pfeKw, transformer.i0Percent, transformer.snMva),
    fromKv: hvKv,
    toKv: lvKv,
    lag,
  };
  writeCircuit(y, offset, circuit, hvBusKv, lvBusKv, model, baseMva);
}

export function writeCircuit(
  y: Float64Array,
  offset: number,
  { mva, z, magnetising, fromKv, toKv, lag }: Circuit,
  fromBusKv: number,
  toBusKv: number,
  model: TransformerModel,
  baseMva: number,
): void {
  // Either way this becomes one branch between the terminals and an equal one to earth at each end.
  let between = inverse(z);
  let toEarth = scale(magnetising, 1 / 2);
  if (model === "t") {
    // With half of z on each side of the magnetising branch, that takes a star-delta conversion.
    const product = times(z, magnetising);
    between = inverse(add(z, scale(times(z, product), 1 / 4)));
    toEarth = scale(times(product, between), 1 / 2);
  }

  const units = mva / baseMva;
  const from = fromBusKv / fromKv;
  const to = toBusKv / toKv;
  const own = add(between, toEarth);
  const across = scale(between, -units * from * to);
  y.set(scale(own, units * from * from), offset);
  y.set(times(across, [Math.cos(lag), Math.sin(lag)]), offset + 2);
  y.set(times(across, [Math.cos(lag), -Math.sin(lag)]), offset + 4);
  y.set(scale(own, units * to * to), offset + 6);
}

export const radians = (degrees: number): number => (degrees * Math.PI) / 180;
