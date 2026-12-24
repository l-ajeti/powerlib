import type { Line } from "../network/equipment.ts";

/** Writes the pi circuit of a line, as the eight numbers described in Branches. */
export function writeLine(
  y: Float64Array,
  offset: number,
  line: Line,
  fromKv: number,
  toKv: number,
  frequencyHz: number,
  baseMva: number,
): void {
  const r = (line.rOhmPerKm * line.lengthKm) / line.parallel;
  const x = (line.xOhmPerKm * line.lengthKm) / line.parallel;
  const square = r * r + x * x;
  const g = r / square;
  const b = -x / square;
  const halfLength = (line.lengthKm * line.parallel) / 2;
  const earthG = line.gUsPerKm * 1e-6 * halfLength;
  const earthB = 2 * Math.PI * frequencyHz * line.cNfPerKm * 1e-9 * halfLength;

  // kV squared times siemens is MVA, so dividing by the base gives per unit.
  const ff = (fromKv * fromKv) / baseMva;
  const ft = (fromKv * toKv) / baseMva;
  const tt = (toKv * toKv) / baseMva;
  y[offset] = (g + earthG) * ff;
  y[offset + 1] = (b + earthB) * ff;
  y[offset + 2] = y[offset + 4] = -g * ft;
  y[offset + 3] = y[offset + 5] = -b * ft;
  y[offset + 6] = (g + earthG) * tt;
  y[offset + 7] = (b + earthB) * tt;
}
