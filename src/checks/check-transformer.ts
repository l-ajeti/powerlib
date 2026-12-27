import { ratedVoltages } from "../model/transformer.ts";
import { busName } from "../network/describe.ts";
import type { BusId, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { checkFactor, hasLimit, type Warn } from "./check-line.ts";
import { converted, short } from "./findings.ts";

/** The rated voltages have to be near the voltages of the buses, or something is connected the wrong way. */
export function voltageMismatch(network: Network, transformer: Transformer): string | undefined {
  const { hvBus, lvBus, vnHvKv, vnLvKv } = transformer;
  const [hvKv, lvKv] = [network.buses.get(hvBus).vnKv, network.buses.get(lvBus).vnKv];
  const near = (a: number, b: number): boolean => Math.max(a, b) <= 1.5 * Math.min(a, b);
  if (near(vnHvKv, hvKv) && near(vnLvKv, lvKv)) return undefined;

  if (near(vnHvKv, lvKv) && near(vnLvKv, hvKv)) {
    const swapped = vnHvKv > vnLvKv ? "hvBus and lvBus" : "vnHvKv and vnLvKv";
    const rating = `it is rated ${vnHvKv}/${vnLvKv} kV, but hvBus has ${hvKv} kV and lvBus has ${lvKv} kV`;
    return `${rating}. ${swapped} look swapped.`;
  }
  const sides = [["vnHvKv", vnHvKv, "hvBus", hvBus, hvKv], ["vnLvKv", vnLvKv, "lvBus", lvBus, lvKv]] as const;
  const texts = sides.filter(([, rated, , , kv]) => !near(rated, kv)).map(([field, rated, side, bus, kv]) => {
    const inVolts = near(rated, kv * 1000) || near(rated * 1000, kv);
    const hint = inVolts ? " One of them looks like V instead of kV." : "";
    return `${field} is ${rated}, but ${side} ${busName(network, bus)} has ${kv} kV.${hint}`;
  });
  return texts.join(" ");
}

const lvCurrentKa = ({ snMva, vnLvKv }: Transformer): number => snMva / (Math.sqrt(3) * vnLvKv);

/** The current would be too high for any transformer, and low-voltage ones end far below 10 MVA. */
export const isRatingInKva = (transformer: Transformer): boolean =>
  hasLimit(transformer) && (lvCurrentKa(transformer) > 60 || (transformer.vnLvKv < 1 && transformer.snMva > 10));

/** Warns about nameplate values that no real transformer has. */
export function checkTransformer(network: Network, transformer: Transformer, warn: Warn): void {
  const { snMva, vnHvKv, vnLvKv, shiftDegree } = transformer;
  checkFactor("df", transformer.df, warn);
  checkRatedVoltage(network, "vnHvKv", vnHvKv, transformer.hvBus, warn);
  checkRatedVoltage(network, "vnLvKv", vnLvKv, transformer.lvBus, warn);

  // All other values refer to the rating, so they mean nothing if it is made up.
  if (hasLimit(transformer)) {
    if (isRatingInKva(transformer)) {
      const hint = `It is in MVA, so ${snMva} kVA is ${converted(snMva, 0.001)}.`;
      warn("snMva", `snMva is ${snMva}, which means ${short(lvCurrentKa(transformer))} kA at ${vnLvKv} kV. ${hint}`);
    } else {
      checkNoLoad(transformer, warn);
    }
    checkShortCircuitVoltage(transformer, warn);
  }

  const changesVoltage = Math.max(vnHvKv, vnLvKv) > 1.2 * Math.min(vnHvKv, vnLvKv);
  if (changesVoltage && Number.isInteger(shiftDegree) && shiftDegree > 0 && shiftDegree < 12) {
    const hint = `It is in degrees, so vector group number ${shiftDegree} is ${shiftDegree * 30}.`;
    warn("shiftDegree", `shiftDegree is ${shiftDegree}. ${hint}`);
  }
  checkTaps(transformer, warn);
}

function checkRatedVoltage(network: Network, field: string, rated: number, bus: BusId, warn: Warn): void {
  const { vnKv } = network.buses.get(bus);
  const off = Math.abs(rated / vnKv - 1);
  if (off <= 0.15) return;
  const problem = `${short(off * 100)}% off the ${vnKv} kV of its bus`;
  warn(field, `${field} is ${rated}, ${problem}. The voltage behind it shifts by as much.`);
}

function checkShortCircuitVoltage({ snMva, vkPercent, vkrPercent }: Transformer, warn: Warn): void {
  const [vk, vkr] = [Math.abs(vkPercent), Math.abs(vkrPercent)];
  if (vk < 1 || vk > 60) {
    warn("vkPercent", `vkPercent is ${vkPercent}, where 4 to 20 is normal. ${inPercent(vkPercent, 4, 20)}`);
  } else if (vkr > 0 && vkr < 0.1 && snMva < 100) {
    warn("vkrPercent", `vkrPercent is ${vkrPercent}, where 0.2 to 2 is normal. ${inPercent(vkrPercent, 0.2, 2)}`);
  }
}

function checkNoLoad({ snMva, pfeKw, i0Percent }: Transformer, warn: Warn): void {
  const share = (pfeKw / 1000 / snMva) * 100;
  if (share > 2) {
    const hint = `It is in kW, so ${pfeKw} W is ${converted(pfeKw, 0.001)}.`;
    warn("pfeKw", `pfeKw is ${pfeKw}, ${short(share)}% of the rated power. ${hint}`);
  } else if (share > 0 && share < 0.003) {
    const hint = `It is in kW, so ${pfeKw} MW is ${converted(pfeKw, 1000)}.`;
    warn("pfeKw", `pfeKw is ${pfeKw}, next to nothing for ${snMva} MVA. ${hint}`);
  } else if (Math.abs(i0Percent) > 10) {
    warn("i0Percent", `i0Percent is ${i0Percent}, where 0.05 to 3 is normal. ${inPercent(i0Percent, 0.05, 3)}`);
  } else if (i0Percent > 0 && i0Percent < 0.3 * share) {
    // The no-load current feeds the iron losses. Nameplates are not exact, so only a large gap counts.
    warn("i0Percent", `i0Percent is ${i0Percent}, but pfeKw alone needs ${short(share)}. ${inPercent(i0Percent, 0.05, 3)}`);
  }
}

function checkTaps(transformer: Transformer, warn: Warn): void {
  const { vnHvKv, vnLvKv, tapPos, tapNeutral, tapMin, tapMax, tapStepPercent } = transformer;
  const step = Math.abs(tapStepPercent);
  if (step > 0 && (step < 0.1 || step > 15)) {
    const hint = inPercent(tapStepPercent, 0.5, 2.5);
    warn("tapStepPercent", `tapStepPercent is ${tapStepPercent}, where 0.5 to 2.5 is normal. ${hint}`);
  }
  if (tapMin !== undefined && tapMax !== undefined && (tapNeutral < tapMin || tapNeutral > tapMax)) {
    const hint = "It is usually the middle position.";
    warn("tapNeutral", `tapNeutral is ${tapNeutral}, not between tapMin ${tapMin} and tapMax ${tapMax}. ${hint}`);
  }
  const { hvKv, lvKv } = ratedVoltages(transformer);
  const change = Math.abs((hvKv / vnHvKv) * (lvKv / vnLvKv) - 1);
  if (change > 0.3) {
    const hint = `Check it against tapNeutral ${tapNeutral} and tapStepPercent ${tapStepPercent}.`;
    warn("tapPos", `tapPos ${tapPos} changes the voltage by ${short(change * 100)}%. ${hint}`);
  }
}

/** Suggests that the value is a share only if that would be normal. */
const inPercent = (value: number, low: number, high: number): string => {
  const percent = Math.abs(value) * 100;
  const isShare = percent >= low && percent <= high;
  return isShare ? `It is in percent, so a share of ${value} is ${converted(value, 100)}.` : "It is in percent.";
};
