import type { Checker } from "./checker.ts";
import type {
  Bus, BusId, BusInput, Common, CommonInput, ExternalGrid, ExternalGridId, ExternalGridInput, FixedPower, Generator,
  GeneratorId, GeneratorInput, Line, LineId, LineInput, Load, LoadId, LoadInput, Motor, MotorId, MotorInput, NamedInput,
  Shunt, ShuntId, ShuntInput, StaticGenerator, StaticGeneratorId, StaticGeneratorInput, Switch, SwitchId, SwitchInput,
  ThreeWindingTransformer, ThreeWindingTransformerId, ThreeWindingTransformerInput, Transformer, TransformerId,
  TransformerInput,
} from "./equipment.ts";
import type { Network } from "./network.ts";
import { lineTypes, threeWindingTransformerTypes, transformerTypes } from "./standard-types.ts";
import { notAtBus } from "./switch-place.ts";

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

/** Applies one of the rules of a checker to the fields that are given, and leaves the others undefined. */
const ifGiven = <Input, Field extends keyof Input & string>(
  rule: (field: string, value: number | undefined) => number, input: Input, ...fields: readonly Field[]
) =>
  Object.fromEntries(
    fields.map((field) => [field, input[field] === undefined ? undefined : rule(field, input[field] as number)]),
  ) as Record<Field, number | undefined>;

export function buildExternalGrid(id: number, input: ExternalGridInput, check: Checker): ExternalGrid {
  const grid: ExternalGrid = {
    id: id as ExternalGridId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    vmPu: check.positive("vmPu", input.vmPu ?? 1),
    vaDegree: check.number("vaDegree", input.vaDegree ?? 0),
    ...ifGiven(check.positive, input, "sScMaxMva", "sScMinMva"),
    ...ifGiven(check.notNegative, input, "rxMax", "rxMin"),
  };
  const { sScMaxMva = Infinity, sScMinMva = 0 } = grid;
  if (sScMinMva > sScMaxMva) check.fail(`sScMinMva (${sScMinMva}) is above sScMaxMva (${sScMaxMva}).`);
  return grid;
}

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
    ...ifGiven(check.positive, input, "maxIKa"),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
    ...ifGiven(check.number, input, "endtempDegree"),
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
    ...tapChanger(input, ["hv", "lv"], check),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
    oltc: input.oltc === undefined ? undefined : check.flag("oltc", input.oltc),
    ...ifGiven(check.number, input, "ptPercent"),
  };
  const { hvBus, lvBus, vkPercent, vkrPercent } = transformer;
  if (hvBus === lvBus) check.fail("hvBus and lvBus are the same bus.");
  if (vkPercent === 0) check.fail("vkPercent cannot be 0.");
  if (Math.abs(vkrPercent) > Math.abs(vkPercent)) {
    check.fail(`vkrPercent (${vkrPercent}) cannot be larger than vkPercent (${vkPercent}).`);
  }
  return transformer;
}

export function buildThreeWindingTransformer(
  id: number, given: ThreeWindingTransformerInput, check: Checker,
): ThreeWindingTransformer {
  const input = check.withStandardType(given, threeWindingTransformerTypes);
  const positive = <Field extends keyof ThreeWindingTransformerInput>(field: Field): number =>
    check.positive(field, input[field] as number | undefined);
  const transformer: ThreeWindingTransformer = {
    id: id as ThreeWindingTransformerId,
    ...common(input, check),
    hvBus: check.bus("hvBus", input.hvBus),
    mvBus: check.bus("mvBus", input.mvBus),
    lvBus: check.bus("lvBus", input.lvBus),
    stdType: input.stdType,
    snHvMva: positive("snHvMva"),
    snMvMva: positive("snMvMva"),
    snLvMva: positive("snLvMva"),
    vnHvKv: positive("vnHvKv"),
    vnMvKv: positive("vnMvKv"),
    vnLvKv: positive("vnLvKv"),
    vkHvPercent: positive("vkHvPercent"),
    vkMvPercent: positive("vkMvPercent"),
    vkLvPercent: positive("vkLvPercent"),
    vkrHvPercent: check.number("vkrHvPercent", input.vkrHvPercent),
    vkrMvPercent: check.number("vkrMvPercent", input.vkrMvPercent),
    vkrLvPercent: check.number("vkrLvPercent", input.vkrLvPercent),
    pfeKw: check.notNegative("pfeKw", input.pfeKw ?? 0),
    i0Percent: check.number("i0Percent", input.i0Percent ?? 0),
    shiftMvDegree: check.number("shiftMvDegree", input.shiftMvDegree ?? 0),
    shiftLvDegree: check.number("shiftLvDegree", input.shiftLvDegree ?? 0),
    ...tapChanger(input, ["hv", "mv", "lv"], check),
    tapAtStarPoint: check.flag("tapAtStarPoint", input.tapAtStarPoint ?? false),
  };
  const buses = ["hvBus", "mvBus", "lvBus"] as const;
  for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
    if (transformer[buses[a]] === transformer[buses[b]]) check.fail(`${buses[a]} and ${buses[b]} are the same bus.`);
  }
  for (const [vk, vkr] of [["vkHvPercent", "vkrHvPercent"], ["vkMvPercent", "vkrMvPercent"], ["vkLvPercent", "vkrLvPercent"]] as const) {
    if (Math.abs(transformer[vkr]) > transformer[vk]) {
      check.fail(`${vkr} (${transformer[vkr]}) cannot be larger than ${vk} (${transformer[vk]}).`);
    }
  }
  return transformer;
}

type TapField =
  | "tapPos" | "tapNeutral" | "tapMin" | "tapMax" | "tapStepPercent" | "tapStepDegree" | "tapChangerType";

function tapChanger<Side extends string>(
  input: Pick<TransformerInput, TapField> & { tapSide?: Side | undefined }, sides: readonly Side[], check: Checker,
) {
  const optional = (field: "tapMin" | "tapMax"): number | undefined =>
    input[field] === undefined ? undefined : check.number(field, input[field]);
  const tapNeutral = check.number("tapNeutral", input.tapNeutral ?? 0);
  const tap = {
    tapSide: input.tapSide === undefined ? undefined : check.oneOf("tapSide", input.tapSide, sides),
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

export const buildMotor = (id: number, input: MotorInput, check: Checker): Motor => ({
  id: id as MotorId,
  ...common(input, check),
  bus: check.bus("bus", input.bus),
  pnMechMw: check.positive("pnMechMw", input.pnMechMw),
  cosPhi: check.powerFactor("cosPhi", input.cosPhi),
  efficiencyPercent: check.positive("efficiencyPercent", input.efficiencyPercent ?? 100),
  loadingPercent: check.notNegative("loadingPercent", input.loadingPercent ?? 100),
  scaling: check.number("scaling", input.scaling ?? 1),
  ...ifGiven(check.powerFactor, input, "cosPhiN"),
  ...ifGiven(check.positive, input, "efficiencyNPercent", "vnKv", "lrcPu"),
  ...ifGiven(check.notNegative, input, "rx"),
});

export const buildStaticGenerator = (id: number, input: StaticGeneratorInput, check: Checker): StaticGenerator => ({
  id: id as StaticGeneratorId,
  ...fixedPower(input, check),
  ...ifGiven(check.positive, input, "snMva"),
  ...ifGiven(check.notNegative, input, "k"),
});

export function buildGenerator(id: number, input: GeneratorInput, check: Checker): Generator {
  const { powerStationTrafo } = input;
  const generator: Generator = {
    id: id as GeneratorId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    pMw: check.number("pMw", input.pMw),
    vmPu: check.positive("vmPu", input.vmPu ?? 1),
    ...ifGiven(check.number, input, "minQMvar", "maxQMvar"),
    scaling: check.number("scaling", input.scaling ?? 1),
    ...ifGiven(check.positive, input, "snMva", "vnKv", "xdssPu"),
    ...ifGiven(check.notNegative, input, "rdssOhm"),
    ...ifGiven(check.powerFactor, input, "cosPhi"),
    ...ifGiven(check.number, input, "pgPercent"),
    powerStationTrafo:
      powerStationTrafo === undefined ? undefined : check.transformer("powerStationTrafo", powerStationTrafo),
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
    threeWindingTransformer:
      input.threeWindingTransformer === undefined
        ? undefined
        : check.threeWindingTransformer("threeWindingTransformer", input.threeWindingTransformer),
    closed: check.flag("closed", input.closed ?? true),
  };
  const { bus, toBus, line, transformer, threeWindingTransformer } = item;
  const others = [toBus, line, transformer, threeWindingTransformer].filter((other) => other !== undefined);
  if (others.length !== 1) {
    const which = "toBus, line, transformer and threeWindingTransformer";
    check.fail(`it needs ${others.length === 0 ? "" : "only "}one of ${which}.`);
  } else if (bus === toBus) {
    check.fail("bus and toBus are the same bus.");
  } else if (toBus === undefined && bus >= 0 && others[0] >= 0) {
    const problem = notAtBus(network, item);
    if (problem !== undefined) check.fail(problem);
  }
  return item;
}
