import type { Checker } from "./checker.ts";
import type {
  Bus, BusId, BusInput, Common, CommonInput, ExternalGrid, ExternalGridId, ExternalGridInput, FixedPower, Generator,
  GeneratorId, GeneratorInput, Line, LineId, LineInput, Load, LoadId, LoadInput, NamedInput, Shunt, ShuntId, ShuntInput,
  StaticGenerator, StaticGeneratorId, StaticGeneratorInput, Switch, SwitchId, SwitchInput, Transformer, TransformerId,
  TransformerInput,
} from "./equipment.ts";
import type { Network } from "./network.ts";
import { lineTypes, transformerTypes } from "./standard-types.ts";
import { placeOf } from "./switch-place.ts";

const nameIn = ({ name }: NamedInput, check: Checker): string | undefined =>
  name === undefined ? undefined : check.text("name", name);

const common = (input: CommonInput, check: Checker): Common => ({
  name: nameIn(input, check),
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

export function buildLine(id: number, given: LineInput, check: Checker): Line {
  const input = check.withStandardType(given, lineTypes);
  const line: Line = {
    id: id as LineId,
    ...common(input, check),
    fromBus: check.bus("fromBus", input.fromBus),
    toBus: check.bus("toBus", input.toBus),
    lengthKm: check.positive("lengthKm", input.lengthKm),
    stdType: input.stdType,
    rOhmPerKm: check.number("rOhmPerKm", input.rOhmPerKm),
    xOhmPerKm: check.number("xOhmPerKm", input.xOhmPerKm),
    cNfPerKm: check.number("cNfPerKm", input.cNfPerKm),
    gUsPerKm: check.number("gUsPerKm", input.gUsPerKm ?? 0),
    maxIKa: input.maxIKa === undefined ? undefined : check.positive("maxIKa", input.maxIKa),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
  };
  if (line.fromBus === line.toBus) check.fail("fromBus and toBus are the same bus.");
  if (line.rOhmPerKm === 0 && line.xOhmPerKm === 0) check.fail("rOhmPerKm and xOhmPerKm cannot both be 0.");
  return line;
}

export function buildTransformer(id: number, given: TransformerInput, check: Checker): Transformer {
  const input = check.withStandardType(given, transformerTypes);
  const transformer: Transformer = {
    id: id as TransformerId,
    ...common(input, check),
    hvBus: check.bus("hvBus", input.hvBus),
    lvBus: check.bus("lvBus", input.lvBus),
    stdType: input.stdType,
    snMva: check.positive("snMva", input.snMva),
    vnHvKv: check.positive("vnHvKv", input.vnHvKv),
    vnLvKv: check.positive("vnLvKv", input.vnLvKv),
    vkPercent: check.number("vkPercent", input.vkPercent),
    vkrPercent: check.number("vkrPercent", input.vkrPercent),
    pfeKw: check.notNegative("pfeKw", input.pfeKw ?? 0),
    i0Percent: check.number("i0Percent", input.i0Percent ?? 0),
    shiftDegree: check.number("shiftDegree", input.shiftDegree ?? 0),
    ...tapChanger(input, check),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
  };
  const { hvBus, lvBus, vkPercent, vkrPercent } = transformer;
  if (hvBus === lvBus) check.fail("hvBus and lvBus are the same bus.");
  if (vkPercent === 0) check.fail("vkPercent cannot be 0.");
  if (Math.abs(vkrPercent) > Math.abs(vkPercent)) {
    check.fail(`vkrPercent (${vkrPercent}) cannot be larger than vkPercent (${vkPercent}).`);
  }
  return transformer;
}

function tapChanger(input: TransformerInput, check: Checker) {
  const optional = (field: "tapMin" | "tapMax"): number | undefined =>
    input[field] === undefined ? undefined : check.number(field, input[field]);
  const tapNeutral = check.number("tapNeutral", input.tapNeutral ?? 0);
  const tap = {
    tapSide: input.tapSide === undefined ? undefined : check.oneOf("tapSide", input.tapSide, ["hv", "lv"]),
    tapPos: check.number("tapPos", input.tapPos ?? tapNeutral),
    tapNeutral,
    tapMin: optional("tapMin"),
    tapMax: optional("tapMax"),
    tapStepPercent: check.number("tapStepPercent", input.tapStepPercent ?? 0),
    tapStepDegree: check.number("tapStepDegree", input.tapStepDegree ?? 0),
    tapChangerType: check.oneOf("tapChangerType", input.tapChangerType ?? "Ratio", ["Ratio", "Ideal"]),
  };
  const { tapPos, tapMin, tapMax } = tap;
  if (tapMin !== undefined && tapPos < tapMin) check.fail(`tapPos (${tapPos}) is below tapMin (${tapMin}).`);
  if (tapMax !== undefined && tapPos > tapMax) check.fail(`tapPos (${tapPos}) is above tapMax (${tapMax}).`);

  const ideal = tap.tapChangerType === "Ideal";
  if (ideal && tap.tapStepPercent !== 0) {
    check.fail('tapChangerType "Ideal" only shifts the phase, so it needs tapStepDegree instead of tapStepPercent.');
  }
  const step = ideal ? "tapStepDegree" : "tapStepPercent";
  if (tapPos !== tapNeutral && (tap.tapSide === undefined || tap[step] === 0)) {
    check.fail(`tapPos (${tapPos}) has no effect without tapSide and ${step}.`);
  }
  return tap;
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
  const optional = (field: "minQMvar" | "maxQMvar"): number | undefined =>
    input[field] === undefined ? undefined : check.number(field, input[field]);
  const generator: Generator = {
    id: id as GeneratorId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    pMw: check.number("pMw", input.pMw),
    vmPu: check.positive("vmPu", input.vmPu ?? 1),
    minQMvar: optional("minQMvar"),
    maxQMvar: optional("maxQMvar"),
    scaling: check.number("scaling", input.scaling ?? 1),
  };
  const { minQMvar, maxQMvar } = generator;
  if (minQMvar !== undefined && maxQMvar !== undefined && minQMvar > maxQMvar) {
    check.fail(`minQMvar (${minQMvar}) is above maxQMvar (${maxQMvar}).`);
  }
  return generator;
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

export function buildSwitch(id: number, input: SwitchInput, check: Checker, network: Network): Switch {
  const item: Switch = {
    id: id as SwitchId,
    name: nameIn(input, check),
    bus: check.bus("bus", input.bus),
    toBus: input.toBus === undefined ? undefined : check.bus("toBus", input.toBus),
    line: input.line === undefined ? undefined : check.line("line", input.line),
    transformer: input.transformer === undefined ? undefined : check.transformer("transformer", input.transformer),
    closed: check.flag("closed", input.closed ?? true),
  };
  const { bus, toBus, line, transformer } = item;
  const others = [toBus, line, transformer].filter((other) => other !== undefined);
  if (others.length !== 1) {
    check.fail(`it needs ${others.length === 0 ? "" : "only "}one of toBus, line and transformer.`);
  } else if (bus === toBus) {
    check.fail("bus and toBus are the same bus.");
  } else if (toBus === undefined && bus >= 0 && others[0] >= 0) {
    const place = placeOf(network, item);
    if (typeof place === "string") check.fail(place);
  }
  return item;
}
