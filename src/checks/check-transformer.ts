import { add, times } from "../linalg/complex.ts";
import { windingImpedances } from "../model/three-windings.ts";
import { tapEffect } from "../model/transformer.ts";
import { busName } from "../network/describe.ts";
import type { BusId, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import { readVectorGroup } from "../network/vector-group.ts";
import { checkFactor, type Warn } from "./check-line.ts";
import { converted, short } from "./findings.ts";

/** One winding of a transformer, and the names of the fields that describe it. */
interface Winding {
  readonly bus: BusId;
  readonly busField: string;
  readonly vnKv: number;
  readonly vnField: string;
  readonly snMva: number;
  readonly snField: string;
}

/** The windings from high to low voltage. */
export function windingsOf(item: Transformer | ThreeWindingTransformer): Winding[] {
  const winding = (side: "Hv" | "Mv" | "Lv", bus: BusId, vnKv: number, snMva: number, snField: string): Winding => {
    return { bus, busField: `${side.toLowerCase()}Bus`, vnKv, vnField: `vn${side}Kv`, snMva, snField };
  };
  if ("snMva" in item) {
    return [
      winding("Hv", item.hvBus, item.vnHvKv, item.snMva, "snMva"),
      winding("Lv", item.lvBus, item.vnLvKv, item.snMva, "snMva"),
    ];
  }
  return [
    winding("Hv", item.hvBus, item.vnHvKv, item.snHvMva, "snHvMva"),
    winding("Mv", item.mvBus, item.vnMvKv, item.snMvMva, "snMvMva"),
    winding("Lv", item.lvBus, item.vnLvKv, item.snLvMva, "snLvMva"),
  ];
}

/** The rated voltages have to be near the voltages of the buses, or something is connected the wrong way. */
export function voltageMismatch(network: Network, item: Transformer | ThreeWindingTransformer): string | undefined {
  const near = (a: number, b: number): boolean => Math.max(a, b) <= 1.5 * Math.min(a, b);
  const windings = windingsOf(item).map((winding) => ({ ...winding, busKv: network.buses.get(winding.bus).vnKv }));
  const wrong = windings.filter(({ vnKv, busKv }) => !near(vnKv, busKv));
  if (wrong.length === 0) return undefined;

  const [a, b] = wrong;
  if (wrong.length === 2 && near(a.vnKv, b.busKv) && near(b.vnKv, a.busKv)) {
    const swapped = a.vnKv > b.vnKv ? `${a.busField} and ${b.busField}` : `${a.vnField} and ${b.vnField}`;
    const rating = `it is rated ${windings.map(({ vnKv }) => vnKv).join("/")} kV`;
    return `${rating}, but ${a.busField} has ${a.busKv} kV and ${b.busField} has ${b.busKv} kV. ${swapped} look swapped.`;
  }
  const texts = wrong.map(({ vnField, vnKv, busField, bus, busKv }) => {
    const inVolts = near(vnKv, busKv * 1000) || near(vnKv * 1000, busKv);
    const hint = inVolts ? " One of them looks like V instead of kV." : "";
    return `${vnField} is ${vnKv}, but ${busField} ${busName(network, bus)} has ${busKv} kV.${hint}`;
  });
  return texts.join(" ");
}

const WHICH_PAIR =
  "vkHvPercent is for high and medium voltage, vkMvPercent for medium and low, vkLvPercent for high and low. " +
  "Nameplates often have another order.";

/** Says so if the impedances of the three windings cancel out, because then there is nothing to calculate with. */
export function impedanceMismatch(transformer: ThreeWindingTransformer): string | undefined {
  const [hv, mv, lv] = windingImpedances(transformer);
  const left = add(times(hv, mv), times(lv, add(hv, mv)));
  const largest = Math.max(...[hv, mv, lv].map((z) => Math.hypot(...z)));
  if (Math.hypot(...left) > 1e-9 * largest ** 2) return undefined;
  return `its short-circuit voltages cancel out, which no real transformer does. ${WHICH_PAIR}`;
}

/** Warns if the three short-circuit voltages do not fit together. A small negative share of one winding is normal. */
function checkPairs(transformer: ThreeWindingTransformer, warn: Warn): void {
  const { vkHvPercent, vkMvPercent, vkLvPercent } = transformer;
  const [hv, mv, lv] = windingImpedances(transformer).map(([, x]) => x);
  if (hv * mv + mv * lv + lv * hv <= 0) {
    const values = `vkHvPercent ${vkHvPercent}, vkMvPercent ${vkMvPercent} and vkLvPercent ${vkLvPercent}`;
    warn("pairs", `${values} cannot belong to one transformer. ${WHICH_PAIR}`);
  } else if (hv < -1e-6) {
    warn("pairs", `vkMvPercent is ${vkMvPercent}, which is unusually much next to the other two. ${WHICH_PAIR}`);
  }
}

const currentKa = ({ snMva, vnKv }: Winding): number => snMva / (Math.sqrt(3) * vnKv);

/** The current would be too high for any winding, and those for low voltage end far below 10 MVA. */
const isInKva = (winding: Winding): boolean => currentKa(winding) > 60 || (winding.vnKv < 1 && winding.snMva > 10);

/** The windings whose rating cannot be in MVA. With two windings, the one for low voltage carries more current. */
export const ratingsInKva = (item: Transformer | ThreeWindingTransformer): Winding[] =>
  hasLimit(item) ? windingsOf(item).slice("snMva" in item ? 1 : 0).filter(isInKva) : [];

/** Warns about nameplate values that no real transformer has. */
export function checkTransformer(network: Network, item: Transformer | ThreeWindingTransformer, warn: Warn): void {
  const { pfeKw, i0Percent } = item;
  const windings = windingsOf(item);
  if ("df" in item) checkFactor("df", item.df, warn);
  for (const winding of windings) checkRatedVoltage(network, winding, warn);

  // All other values refer to the rating, so they mean nothing if it is made up.
  if (hasLimit(item)) {
    const wrong = ratingsInKva(item);
    for (const winding of wrong) {
      const { snField, snMva, vnKv } = winding;
      const hint = `It is in MVA, so ${snMva} kVA is ${converted(snMva, 0.001)}.`;
      warn(snField, `${snField} is ${snMva}, which means ${short(currentKa(winding))} kA at ${vnKv} kV. ${hint}`);
    }
    if (wrong.length === 0) checkNoLoad(windings[0].snMva, pfeKw, i0Percent, warn);
    if ("snMva" in item) {
      checkShortCircuitVoltage("", item.snMva, item.vkPercent, item.vkrPercent, warn);
    } else {
      const { snHvMva, snMvMva, snLvMva } = item;
      checkShortCircuitVoltage("Hv", Math.min(snHvMva, snMvMva), item.vkHvPercent, item.vkrHvPercent, warn);
      checkShortCircuitVoltage("Mv", Math.min(snMvMva, snLvMva), item.vkMvPercent, item.vkrMvPercent, warn);
      checkShortCircuitVoltage("Lv", Math.min(snHvMva, snLvMva), item.vkLvPercent, item.vkrLvPercent, warn);
      checkPairs(item, warn);
    }
  }

  if ("shiftDegree" in item) {
    checkShift(item, "shiftDegree", item.shiftDegree, 1, warn);
  } else {
    checkShift(item, "shiftMvDegree", item.shiftMvDegree, 1, warn);
    checkShift(item, "shiftLvDegree", item.shiftLvDegree, 2, warn);
  }
  checkTaps(item, warn);
}

/** Vector groups have numbers from 0 to 11, for 30 degrees each. The winding is counted from the one for high voltage. */
function checkShift(
  item: Transformer | ThreeWindingTransformer, field: string, shift: number, winding: number, warn: Warn,
): void {
  const windings = windingsOf(item);
  const [vnKv, otherKv] = [windings[0].vnKv, windings[winding].vnKv];
  const changesVoltage = Math.max(vnKv, otherKv) > 1.2 * Math.min(vnKv, otherKv);
  if (changesVoltage && Number.isInteger(shift) && shift > 0 && shift < 12) {
    warn(field, `${field} is ${shift}. It is in degrees, so vector group number ${shift} is ${shift * 30}.`);
    return;
  }
  const { vectorGroup } = item;
  const named = vectorGroup && readVectorGroup(vectorGroup, windings.length as 2 | 3)?.shiftDegree[winding];
  if (typeof named === "number" && (shift - named) % 360 !== 0) {
    warn("vectorGroup", `${field} is ${shift}, but the number in vectorGroup "${vectorGroup}" stands for ${named}.`);
  }
}

function checkRatedVoltage(network: Network, { vnField, vnKv, bus }: Winding, warn: Warn): void {
  const busKv = network.buses.get(bus).vnKv;
  const off = Math.abs(vnKv / busKv - 1);
  if (off <= 0.15) return;
  const problem = `${short(off * 100)}% off the ${busKv} kV of its bus`;
  warn(vnField, `${vnField} is ${vnKv}, ${problem}. The voltage behind it shifts by as much.`);
}

function checkShortCircuitVoltage(
  side: "" | "Hv" | "Mv" | "Lv", snMva: number, vkPercent: number, vkrPercent: number, warn: Warn,
): void {
  const [vk, vkr] = [Math.abs(vkPercent), Math.abs(vkrPercent)];
  const [vkField, vkrField] = [`vk${side}Percent`, `vkr${side}Percent`];
  if (vk < 1 || vk > 60) {
    warn(vkField, `${vkField} is ${converted(vkPercent, 1)}, where 4 to 20 is normal. ${inPercent(vkPercent, 2, 30)}`);
  } else if (vkr > 0 && vkr < 0.1 && snMva < 100) {
    warn(vkrField, `${vkrField} is ${converted(vkrPercent, 1)}, where 0.2 to 2 is normal. ${inPercent(vkrPercent, 0.2, 2)}`);
  }
}

function checkNoLoad(snMva: number, pfeKw: number, i0Percent: number, warn: Warn): void {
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

function checkTaps(transformer: Transformer | ThreeWindingTransformer, warn: Warn): void {
  const { tapPos, tapNeutral, tapMin, tapMax, tapStepPercent } = transformer;
  const step = Math.abs(tapStepPercent);
  // With a single position, the step is not a real one. It only gives the right voltage, as in grids from files.
  const isFixed = tapMin !== undefined && tapMin === tapMax;
  if (!isFixed && step > 0 && (step < 0.1 || step > 15)) {
    const hint = inPercent(tapStepPercent, 0.5, 2.5);
    warn("tapStepPercent", `tapStepPercent is ${tapStepPercent}, where 0.5 to 2.5 is normal. ${hint}`);
  }
  if (!isFixed && tapMin !== undefined && tapMax !== undefined && (tapNeutral < tapMin || tapNeutral > tapMax)) {
    const hint = "It is usually the middle position.";
    warn("tapNeutral", `tapNeutral is ${tapNeutral}, not between tapMin ${tapMin} and tapMax ${tapMax}. ${hint}`);
  }
  const change = Math.abs(tapEffect(transformer).size - 1);
  if (change > 0.3) {
    const hint = `Check it against tapNeutral ${tapNeutral} and tapStepPercent ${tapStepPercent}.`;
    warn("tapPos", `tapPos ${tapPos} changes the voltage by ${short(change * 100)}%. ${hint}`);
  }
}

/** Suggests that the value is a share only if that would be normal. */
const inPercent = (value: number, low: number, high: number): string => {
  const percent = Math.abs(value) * 100;
  const isShare = percent >= low && percent <= high;
  if (!isShare) return "It is in percent.";
  return `It is in percent, so a share of ${converted(value, 1)} is ${converted(value, 100)}.`;
};
