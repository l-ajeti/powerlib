import type { Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { lineTypes } from "../network/standard-types.ts";
import { converted, short } from "./findings.ts";

export type Warn = (rule: string, text: string) => void;

const SPEED_OF_LIGHT_KM_PER_S = 299_792;

/**
 * Whether the limit of a line or transformer is a real one. pandapower writes 99,999 kA where none is known, and grids
 * converted from MATPOWER write exactly 9,900 MVA, or 99.999 or 9,999 for transformers.
 */
export function hasLimit(item: Line, kv: number): boolean;
export function hasLimit(item: Transformer | ThreeWindingTransformer): boolean;
export function hasLimit(item: Line | Transformer | ThreeWindingTransformer, kv = 0): boolean {
  if ("snMva" in item) return !isPlaceholder(item.snMva);
  if ("snHvMva" in item) return ![item.snHvMva, item.snMvMva, item.snLvMva].some(isPlaceholder);
  return item.maxIKa !== undefined && item.maxIKa < 90_000 && !isPlaceholder(Math.sqrt(3) * kv * item.maxIKa);
}
const isPlaceholder = (mva: number): boolean => mva === 99.999 || mva === 9999 || Math.abs(mva / 9900 - 1) < 0.001;

/** Whether a line only stands for an impedance, so that nothing about it is per km. */
export const isImpedance = ({ lengthKm, cNfPerKm, maxIKa }: Line): boolean =>
  lengthKm === 1 && cNfPerKm === 0 && maxIKa === undefined;

/** No line carries more than 10 kA. */
export const isLimitInAmps = (line: Line, kv: number): boolean => (line.maxIKa ?? 0) > 10 && hasLimit(line, kv);

/** Warns about values that no real line has. Without perKm they stand for the whole line, so only the limit is checked. */
export function checkLine(line: Line, kv: number, frequencyHz: number, perKm: boolean, warn: Warn): void {
  const { rOhmPerKm: r, xOhmPerKm: x, cNfPerKm: c, lengthKm, maxIKa } = line;
  checkFactor("df", line.df, warn);
  if (isLimitInAmps(line, kv)) {
    warn("maxIKa", `maxIKa is ${maxIKa}. It is in kA, so ${maxIKa} A is ${converted(maxIKa!, 0.001)}.`);
  }
  if (!perKm) return;

  // Unloaded, the voltage rises along a line. At 0.3 it would be 40% higher at the far end, and at 1 the line resonates.
  const rise = x * lengthKm * Math.PI * frequencyHz * c * 1e-9 * lengthKm;
  if (lengthKm > (kv <= 1 ? 5 : kv <= 60 ? 100 : 1500) || (rise > 0.3 && lengthKm > 50)) {
    const hint = `It is in km, so ${lengthKm} m is ${converted(lengthKm, 0.001)}.`;
    warn("lengthKm", `lengthKm is ${lengthKm}, too long for ${kv} kV. ${hint}`);
  }
  checkType(line, kv, frequencyHz, warn);

  // The higher the voltage, the thicker the conductors.
  const [highestR, normalR] = kv <= 1 ? [20, "0.03 to 5"] : kv <= 150 ? [5, "0.03 to 1"] : [0.15, "0.01 to 0.1"];
  const oddR = checkImpedance("rOhmPerKm", r, 0.005, highestR, normalR, lengthKm, warn);
  const oddX = checkImpedance("xOhmPerKm", x, 0.01, 0.75, "0.05 to 0.5", lengthKm, warn);
  if (oddR || oddX) return;
  if (checkSpeed(x, c, lengthKm, frequencyHz, warn)) return;

  // The heat per metre at the highest current ties maxIKa to the resistance.
  const heat = (maxIKa ?? 0) ** 2 * r * 1000;
  if (maxIKa === undefined || maxIKa > 10 || r <= 0) return;
  if (heat < 0.3 || heat > (kv <= 60 ? 100 : kv <= 150 ? 250 : 500)) {
    const problem = `that current would heat the line with ${short(heat)} W per metre, where 10 to 80 is normal`;
    warn("heat", `maxIKa ${maxIKa} does not fit rOhmPerKm ${r}: ${problem}. maxIKa is in kA, and rOhmPerKm is per km.`);
  }
}

/**
 * The lines whose impedance grows with their length, if that is at least half of them.
 *
 * Values per km do not depend on the length, so these are values of the whole line. On a short cable they look normal
 * by themselves, and only comparing lines gives them away.
 */
export function linesWithTotalOhms(lines: readonly Line[]): Line[] {
  const byR = (a: { r: number }, b: { r: number }): number => a.r - b.r;
  const known = lines
    .filter((line) => line.rOhmPerKm > 0 && line.xOhmPerKm > 0)
    .map((line) => ({ line, r: line.rOhmPerKm / line.lengthKm, x: line.xOhmPerKm / line.lengthKm }));
  // Comparing all of them with each other takes long in a large grid, and a few hundred show the pattern as well. Sorted
  // like this, only a few of those come into question for each line.
  const sample = known.filter((_, i) => i % Math.ceil(known.length / 500) === 0).sort(byR);
  const isSuspect = new Set<Line>();
  let first = 0;
  for (const { line, r, x } of [...known].sort(byR)) {
    while (first < sample.length && r / sample[first].r >= 1.02) first++;
    for (let i = first; i < sample.length && r / sample[i].r > 0.98; i++) {
      const longer = line.lengthKm / sample[i].line.lengthKm;
      if ((longer > 0.8 && longer < 1.25) || Math.abs(x / sample[i].x - 1) >= 0.02) continue;
      isSuspect.add(line);
      break;
    }
  }
  return isSuspect.size >= known.length / 2 ? lines.filter((line) => isSuspect.has(line)) : [];
}

function checkType({ stdType, xOhmPerKm }: Line, kv: number, frequencyHz: number, warn: Warn): void {
  if (stdType === undefined) return;
  const type = lineTypes[stdType];
  if (kv > 1.25 * type.vnKv) {
    warn("stdType voltage", `stdType "${stdType}" is made for ${type.vnKv} kV, but the line has ${kv} kV.`);
  }
  if (frequencyHz > 55 && xOhmPerKm === type.xOhmPerKm) {
    const atThisFrequency = converted(type.xOhmPerKm, frequencyHz / 50);
    warn("stdType frequency", `stdType "${stdType}" is for 50 Hz. At ${frequencyHz} Hz, xOhmPerKm is ${atThisFrequency}.`);
  }
}

function checkImpedance(
  field: string, value: number, low: number, high: number, normal: string, lengthKm: number, warn: Warn,
): boolean {
  if (value === 0 || (value >= low && value <= high)) return false;
  const hint =
    value > high
      ? `${value} ohm over ${lengthKm} km is ${converted(value, 1 / lengthKm)}`
      : `${value} ohm per m is ${converted(value, 1000)}`;
  warn(field, `${field} is ${value}, where ${normal} is normal. It is in ohm per km, so ${hint}.`);
  return true;
}

/** Waves travel along a real line at 0.3 to 1 times the speed of light. That ties the capacitance to the reactance. */
function checkSpeed(x: number, c: number, lengthKm: number, frequencyHz: number, warn: Warn): boolean {
  if (x <= 0 || c <= 0) return false;
  const speed = 1 / Math.sqrt((x / (2 * Math.PI * frequencyHz)) * c * 1e-9) / SPEED_OF_LIGHT_KM_PER_S;
  if (speed >= 0.15 && speed <= 1.2) return false;
  const guess = [
    { factor: 1000, given: `${c} uF per km` },
    { factor: 0.001, given: `${c} pF per km` },
    { factor: 1 / lengthKm, given: `${c} nF over ${lengthKm} km` },
  ].find(({ factor }) => speed / Math.sqrt(factor) > 0.25 && speed / Math.sqrt(factor) < 1.05);
  const hint = guess === undefined ? "" : `, so ${guess.given} is ${converted(c, guess.factor)}`;
  const problem = `waves would travel along the line at ${short(speed)} times the speed of light`;
  warn("cNfPerKm", `cNfPerKm ${c} does not fit xOhmPerKm ${x}: ${problem}. cNfPerKm is in nF per km${hint}.`);
  return true;
}

/** Nobody derates or scales equipment by such a large factor. */
export const isPercentage = (factor: number): boolean => factor > 5;

export function checkFactor(field: "df" | "scaling", value: number, warn: Warn): void {
  if (isPercentage(value)) warn(field, `${field} is ${value}. It is a factor, so ${value}% is ${converted(value, 0.01)}.`);
}

/** The opposite mistake: a share such as 0.95 in a field that takes percent. */
export const isShare = (percent: number): boolean => percent > 0 && percent <= 1;

export function checkPercent(field: string, value: number, warn: Warn): void {
  if (isShare(value)) warn(field, `${field} is ${value}. It is in percent, so a share of ${value} is ${converted(value, 100)}.`);
}
