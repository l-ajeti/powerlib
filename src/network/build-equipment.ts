import type {
  Bus, BusId, BusInput, BusRef, Common, CommonInput, ExternalGrid, ExternalGridId, ExternalGridInput, FixedPower,
  Generator, GeneratorId, GeneratorInput, Line, LineId, LineInput, Load, LoadId, LoadInput, Shunt, ShuntId, ShuntInput,
  StaticGenerator, StaticGeneratorId, StaticGeneratorInput, Transformer, TransformerId, TransformerInput,
} from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import { closestNames } from "./names.ts";
import type { EquipmentTable } from "./table.ts";

/** Checks one field at a time and names the equipment and field when something is wrong. */
export interface Checker {
  bus(field: string, ref: BusRef): BusId;
  text(field: string, value: string): string;
  flag(field: string, value: boolean): boolean;
  oneOf<T extends string>(field: string, value: T, options: readonly T[]): T;
  number(field: string, value: number): number;
  positive(field: string, value: number): number;
  notNegative(field: string, value: number): number;
  fail(message: string): never;
}

export function checker(label: string, buses: EquipmentTable<Bus, BusInput>): Checker {
  const fail = (message: string): never => {
    throw new NetworkError(`${label}: ${message}`);
  };
  const rule =
    <T>(wording: string, passes: (value: T) => boolean) =>
    (field: string, value: T): T => {
      if (value === undefined) fail(`${field} is missing.`);
      return passes(value) ? value : fail(`${field} must be ${wording}, got ${show(value)}.`);
    };
  const number = (wording: string, passes: (value: number) => boolean) =>
    rule<number>(wording, (value) => Number.isFinite(value) && passes(value));
  return {
    fail,
    bus: (field, ref) => {
      if (ref === undefined) fail(`${field} is missing.`);
      if (buses.has(ref)) return buses.get(ref).id;
      const hint = typeof ref === "string" ? closestNames(ref, buses) : "";
      return fail(`${field} must be an existing bus, got ${show(ref)}.${hint}`);
    },
    text: rule("some text", (value) => typeof value === "string" && value !== ""),
    flag: rule("true or false", (value) => typeof value === "boolean"),
    oneOf: (field, value, options) =>
      rule<typeof value>(options.map(show).join(" or "), (choice) => options.includes(choice))(field, value),
    number: number("a number", () => true),
    positive: number("greater than 0", (value) => value > 0),
    notNegative: number("0 or more", (value) => value >= 0),
  };
}

const show = (value: unknown): string => (typeof value === "string" ? `"${value}"` : String(value));

const common = (input: CommonInput, check: Checker): Common => ({
  name: input.name === undefined ? undefined : check.text("name", input.name),
  inService: check.flag("inService", input.inService ?? true),
});

export const buildBus = (id: number, input: BusInput, check: Checker): Bus => ({
  id: id as BusId,
  ...common(input, check),
  vnKv: check.positive("vnKv", input.vnKv),
});

export const buildExternalGrid = (id: number, input: ExternalGridInput, check: Checker): ExternalGrid => ({
  id: id as ExternalGridId,
  ...common(input, check),
  bus: check.bus("bus", input.bus),
  vmPu: check.positive("vmPu", input.vmPu ?? 1),
  vaDegree: check.number("vaDegree", input.vaDegree ?? 0),
});

export function buildLine(id: number, input: LineInput, check: Checker): Line {
  const fromBus = check.bus("fromBus", input.fromBus);
  const toBus = check.bus("toBus", input.toBus);
  if (fromBus === toBus) check.fail("fromBus and toBus are the same bus.");
  if (input.rOhmPerKm === 0 && input.xOhmPerKm === 0) check.fail("rOhmPerKm and xOhmPerKm cannot both be 0.");
  return {
    id: id as LineId,
    ...common(input, check),
    fromBus,
    toBus,
    lengthKm: check.positive("lengthKm", input.lengthKm),
    rOhmPerKm: check.number("rOhmPerKm", input.rOhmPerKm),
    xOhmPerKm: check.number("xOhmPerKm", input.xOhmPerKm),
    cNfPerKm: check.number("cNfPerKm", input.cNfPerKm),
    gUsPerKm: check.number("gUsPerKm", input.gUsPerKm ?? 0),
    maxIKa: input.maxIKa === undefined ? undefined : check.positive("maxIKa", input.maxIKa),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
  };
}

export function buildTransformer(id: number, input: TransformerInput, check: Checker): Transformer {
  const hvBus = check.bus("hvBus", input.hvBus);
  const lvBus = check.bus("lvBus", input.lvBus);
  if (hvBus === lvBus) check.fail("hvBus and lvBus are the same bus.");

  const vkPercent = check.number("vkPercent", input.vkPercent);
  const vkrPercent = check.number("vkrPercent", input.vkrPercent);
  if (vkPercent === 0) check.fail("vkPercent cannot be 0.");
  if (Math.abs(vkrPercent) > Math.abs(vkPercent)) {
    check.fail(`vkrPercent (${vkrPercent}) cannot be larger than vkPercent (${vkPercent}).`);
  }
  return {
    id: id as TransformerId,
    ...common(input, check),
    hvBus,
    lvBus,
    snMva: check.positive("snMva", input.snMva),
    vnHvKv: check.positive("vnHvKv", input.vnHvKv),
    vnLvKv: check.positive("vnLvKv", input.vnLvKv),
    vkPercent,
    vkrPercent,
    pfeKw: check.notNegative("pfeKw", input.pfeKw ?? 0),
    i0Percent: check.number("i0Percent", input.i0Percent ?? 0),
    shiftDegree: check.number("shiftDegree", input.shiftDegree ?? 0),
    ...tapChanger(input, check),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
  };
}

function tapChanger(input: TransformerInput, check: Checker) {
  const { tapSide, tapMin, tapMax } = input;
  const tapNeutral = check.number("tapNeutral", input.tapNeutral ?? 0);
  const tapPos = check.number("tapPos", input.tapPos ?? tapNeutral);
  const tapStepPercent = check.number("tapStepPercent", input.tapStepPercent ?? 0);
  const tapStepDegree = check.number("tapStepDegree", input.tapStepDegree ?? 0);
  const tapChangerType = check.oneOf("tapChangerType", input.tapChangerType ?? "Ratio", ["Ratio", "Ideal"]);
  if (tapMin !== undefined && tapPos < check.number("tapMin", tapMin)) {
    check.fail(`tapPos (${tapPos}) is below tapMin (${tapMin}).`);
  }
  if (tapMax !== undefined && tapPos > check.number("tapMax", tapMax)) {
    check.fail(`tapPos (${tapPos}) is above tapMax (${tapMax}).`);
  }
  const ideal = tapChangerType === "Ideal";
  if (ideal && tapStepPercent !== 0) {
    check.fail('an "Ideal" tap changer only shifts the phase, so it needs tapStepDegree instead of tapStepPercent.');
  }
  if (tapPos !== tapNeutral && (tapSide === undefined || (ideal ? tapStepDegree : tapStepPercent) === 0)) {
    const step = ideal ? "tapStepDegree" : "tapStepPercent";
    check.fail(`tapPos (${tapPos}) has no effect without tapSide and ${step}.`);
  }
  return {
    tapSide: tapSide === undefined ? undefined : check.oneOf("tapSide", tapSide, ["hv", "lv"]),
    tapPos, tapNeutral, tapMin, tapMax, tapStepPercent, tapStepDegree, tapChangerType,
  };
}

const fixedPower = (input: LoadInput | StaticGeneratorInput, check: Checker): FixedPower => ({
  ...common(input, check),
  bus: check.bus("bus", input.bus),
  pMw: check.number("pMw", input.pMw),
  qMvar: check.number("qMvar", input.qMvar ?? 0),
  scaling: check.number("scaling", input.scaling ?? 1),
});

export const buildLoad = (id: number, input: LoadInput, check: Checker): Load => ({
  id: id as LoadId,
  ...fixedPower(input, check),
});

export const buildStaticGenerator = (id: number, input: StaticGeneratorInput, check: Checker): StaticGenerator => ({
  id: id as StaticGeneratorId,
  ...fixedPower(input, check),
});

export function buildGenerator(id: number, input: GeneratorInput, check: Checker): Generator {
  const { minQMvar, maxQMvar } = input;
  if (minQMvar !== undefined && maxQMvar !== undefined && minQMvar > maxQMvar) {
    check.fail(`minQMvar (${minQMvar}) is above maxQMvar (${maxQMvar}).`);
  }
  return {
    id: id as GeneratorId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    pMw: check.number("pMw", input.pMw),
    vmPu: check.positive("vmPu", input.vmPu ?? 1),
    minQMvar: minQMvar === undefined ? undefined : check.number("minQMvar", minQMvar),
    maxQMvar: maxQMvar === undefined ? undefined : check.number("maxQMvar", maxQMvar),
    scaling: check.number("scaling", input.scaling ?? 1),
  };
}

export const buildShunt = (id: number, input: ShuntInput, check: Checker): Shunt => ({
  id: id as ShuntId,
  ...common(input, check),
  bus: check.bus("bus", input.bus),
  qMvar: check.number("qMvar", input.qMvar),
  pMw: check.number("pMw", input.pMw ?? 0),
  vnKv: input.vnKv === undefined ? undefined : check.positive("vnKv", input.vnKv),
  step: check.notNegative("step", input.step ?? 1),
});
