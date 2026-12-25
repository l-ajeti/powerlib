import type { Transformer } from "../network/equipment.ts";

/** Where the magnetising branch sits: in the middle of the transformer, or split between its two ends. */
export type TransformerModel = "t" | "pi";

type Complex = readonly [real: number, imaginary: number];
const add = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
const times = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const scale = (a: Complex, factor: number): Complex => [a[0] * factor, a[1] * factor];
const inverse = ([real, imaginary]: Complex): Complex =>
  scale([real, -imaginary], 1 / (real * real + imaginary * imaginary));

/** The rated voltages at the present tap position, and how far the low-voltage side lags in radians. */
export function ratedVoltages(transformer: Transformer): { hvKv: number; lvKv: number; lag: number } {
  const { vnHvKv, vnLvKv, tapSide, tapStepPercent } = transformer;
  const steps = transformer.tapPos - transformer.tapNeutral;
  const stepAngle = (transformer.tapStepDegree * Math.PI) / 180;
  let size = 1;
  let turn = 0;
  if (transformer.tapChangerType === "Ideal") {
    turn = steps * stepAngle;
  } else {
    // Every step adds the same small voltage, at a fixed angle to the rated voltage.
    const added = (steps * tapStepPercent) / 100;
    const inPhase = 1 + added * Math.cos(stepAngle);
    const across = added * Math.sin(stepAngle);
    size = Math.hypot(inPhase, across);
    turn = Math.atan2(across, inPhase);
  }
  const lag = (transformer.shiftDegree * Math.PI) / 180;
  return tapSide === "lv"
    ? { hvKv: vnHvKv, lvKv: vnLvKv * size, lag: lag - turn }
    : { hvKv: vnHvKv * size, lvKv: vnLvKv, lag: lag + turn };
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
  // The nameplate gives everything in per unit of the transformer's own rating.
  const vk = transformer.vkPercent / 100;
  const r = transformer.vkrPercent / 100;
  const z: Complex = [r, Math.sign(vk) * Math.sqrt(vk * vk - r * r)];
  const i0 = transformer.i0Percent / 100;
  const g = transformer.pfeKw / 1000 / transformer.snMva;
  const magnetising: Complex = [g, -Math.sign(i0) * Math.sqrt(Math.max(0, i0 * i0 - g * g))];

  // Either way this becomes one branch between the terminals and an equal one to earth at each end.
  let between = inverse(z);
  let toEarth = scale(magnetising, 1 / 2);
  if (model === "t") {
    // With half of z on each side of the magnetising branch, that takes a star-delta conversion.
    const product = times(z, magnetising);
    between = inverse(add(z, scale(times(z, product), 1 / 4)));
    toEarth = scale(times(product, between), 1 / 2);
  }

  const { hvKv, lvKv, lag } = ratedVoltages(transformer);
  const units = (transformer.snMva * transformer.parallel) / baseMva;
  const hv = hvBusKv / hvKv;
  const lv = lvBusKv / lvKv;
  const own = add(between, toEarth);
  const across = scale(between, -units * hv * lv);
  y.set(scale(own, units * hv * hv), offset);
  y.set(times(across, [Math.cos(lag), Math.sin(lag)]), offset + 2);
  y.set(times(across, [Math.cos(lag), -Math.sin(lag)]), offset + 4);
  y.set(scale(own, units * lv * lv), offset + 6);
}
