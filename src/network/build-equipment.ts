import { averageMw } from "./average-power.ts";
import type { Checker } from "./checker.ts";
import type {
  Battery, BatteryId, BatteryInput, Bus, BusId, BusInput, Common, CommonInput, EarthingTransformer,
  EarthingTransformerId, EarthingTransformerInput, ExternalGrid, ExternalGridId, ExternalGridInput, FixedPower,
  Generator, GeneratorId, GeneratorInput, Line, LineId, LineInput, Load, LoadId, LoadInput, Motor, MotorId, MotorInput,
  NamedInput, Phase, QCurvePoint, Shunt, ShuntId, ShuntInput, StaticGenerator, StaticGeneratorId, StaticGeneratorInput,
  Switch, SwitchId, SwitchInput, ThreeWindingTransformer, ThreeWindingTransformerId, ThreeWindingTransformerInput,
  Transformer, TransformerId, TransformerInput,
} from "./equipment.ts";
import { readHours } from "./hours.ts";
import { listed, quoted } from "./names.ts";
import type { Network } from "./network.ts";
import { lineTypes, threeWindingTransformerTypes, transformerTypes } from "./standard-types.ts";
import { notAtBus } from "./switch-place.ts";
import { isEarthed, readVectorGroup, type VectorGroup } from "./vector-group.ts";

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
    ...ifGiven(check.positive, input, "sScMaxMva", "sScMinMva", "x0xMax", "x0xMin"),
    ...ifGiven(check.notNegative, input, "rxMax", "rxMin", "r0x0Max", "r0x0Min", "ik1MaxKa", "ik1MinKa"),
  };
  for (const [ratio, current] of [["x0xMax", "ik1MaxKa"], ["x0xMin", "ik1MinKa"]] as const) {
    if (grid[ratio] !== undefined && grid[current] !== undefined) check.fail(`${ratio} and ${current} say the same, so give only one.`);
  }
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
    ...ifGiven(check.positive, input, "maxIKa", "neutralPercent"),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
    ...ifGiven(check.number, input, "endtempDegree", "r0OhmPerKm", "x0OhmPerKm", "c0NfPerKm"),
  };
  if (given.neutralPercent !== undefined && given.r0OhmPerKm !== undefined) {
    check.fail("neutralPercent and r0OhmPerKm say the same, so give only one.");
  }
  if (line.fromBus === line.toBus) check.fail("fromBus and toBus are the same bus.");
  if (line.rOhmPerKm === 0 && line.xOhmPerKm === 0) check.fail("rOhmPerKm and xOhmPerKm cannot both be 0.");
  if (line.r0OhmPerKm === 0 && line.x0OhmPerKm === 0) check.fail("r0OhmPerKm and x0OhmPerKm cannot both be 0.");
  return line;
}

export function buildTransformer(id: number, given: TransformerInput, check: Checker): Transformer {
  const input = check.withStandardType(given, transformerTypes);
  const group = vectorGroupIn(given, input, given.shiftDegree !== undefined, 2, check);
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
    shiftDegree: check.number("shiftDegree", given.shiftDegree ?? group?.shiftDegree[1] ?? input.shiftDegree ?? 0),
    ...tapChanger(input, ["hv", "lv"], check),
    df: check.positive("df", input.df ?? 1),
    parallel: check.positive("parallel", input.parallel ?? 1),
    oltc: input.oltc === undefined ? undefined : check.flag("oltc", input.oltc),
    ...ifGiven(check.number, input, "ptPercent", "vk0Percent"),
    vectorGroup: group?.name,
    ...ifGiven(check.positive, input, "mag0Percent"),
    ...ifGiven(check.notNegative, input, "vkr0Percent", "mag0Rx", "rnHvOhm", "xnHvOhm", "rnLvOhm", "xnLvOhm"),
    ...ifGiven(check.share, input, "si0HvPartial"),
  };
  const { hvBus, lvBus, vkPercent, vkrPercent } = transformer;
  checkResistivePart(transformer, "vk0Percent", "vkr0Percent", check);
  checkStarPoints(transformer, group, ["Hv", "Lv"], check);
  if (hvBus === lvBus) check.fail("hvBus and lvBus are the same bus.");
  if (vkPercent === 0) check.fail("vkPercent cannot be 0.");
  if (transformer.vk0Percent === 0) check.fail("vk0Percent cannot be 0.");
  if (Math.abs(vkrPercent) > Math.abs(vkPercent)) {
    check.fail(`vkrPercent (${vkrPercent}) cannot be larger than vkPercent (${vkPercent}).`);
  }
  return transformer;
}

export function buildThreeWindingTransformer(
  id: number, given: ThreeWindingTransformerInput, check: Checker,
): ThreeWindingTransformer {
  const input = check.withStandardType(given, threeWindingTransformerTypes);
  const hasShift = given.shiftMvDegree !== undefined || given.shiftLvDegree !== undefined;
  const group = vectorGroupIn(given, input, hasShift, 3, check);
  const [, shiftMv, shiftLv] = group?.shiftDegree ?? [];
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
    shiftMvDegree: check.number("shiftMvDegree", given.shiftMvDegree ?? shiftMv ?? input.shiftMvDegree ?? 0),
    shiftLvDegree: check.number("shiftLvDegree", given.shiftLvDegree ?? shiftLv ?? input.shiftLvDegree ?? 0),
    ...tapChanger(input, ["hv", "mv", "lv"], check),
    tapAtStarPoint: check.flag("tapAtStarPoint", input.tapAtStarPoint ?? false),
    vectorGroup: group?.name,
    ...ifGiven(check.positive, input, "vk0HvPercent", "vk0MvPercent", "vk0LvPercent", "mag0Percent"),
    ...ifGiven(check.notNegative, input, "vkr0HvPercent", "vkr0MvPercent", "vkr0LvPercent", "mag0Rx"),
    ...ifGiven(check.notNegative, input, "rnHvOhm", "xnHvOhm", "rnMvOhm", "xnMvOhm", "rnLvOhm", "xnLvOhm"),
  };
  for (const side of ["Hv", "Mv", "Lv"] as const) {
    checkResistivePart(transformer, `vk0${side}Percent`, `vkr0${side}Percent`, check);
  }
  checkStarPoints(transformer, group, ["Hv", "Mv", "Lv"], check);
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

/**
 * The connection of the windings, if it is given. The number in the name of a standard type goes away if the phase shift is
 * given on its own, because another connection such as Dyn11 has the same letters.
 */
function vectorGroupIn(
  given: { vectorGroup?: string | undefined }, { vectorGroup }: { vectorGroup?: string | undefined }, hasShift: boolean,
  count: 2 | 3, check: Checker,
): (VectorGroup & { readonly name: string }) | undefined {
  if (vectorGroup === undefined) return undefined;
  const name = check.text("vectorGroup", given.vectorGroup === undefined && hasShift ? vectorGroup.replace(/\d+/g, "") : vectorGroup);
  const group = readVectorGroup(String(name), count);
  if (group !== undefined) return { ...group, name };
  const windings = count === 2 ? 'both windings are connected, such as "Dyn5"' : 'all three windings are connected, such as "YNyn0d5"';
  check.fail(`vectorGroup must say how ${windings}, got ${quoted(name)}.`);
  return undefined;
}

function checkResistivePart<Field extends string>(
  item: { readonly [field in Field]: number | undefined }, vkField: Field, vkrField: Field, check: Checker,
): void {
  const { [vkField]: vk, [vkrField]: vkr } = item;
  if (vk === undefined || vkr === undefined || vkr <= Math.abs(vk)) return;
  check.fail(`${vkrField} (${vkr}) cannot be larger than ${vkField} (${vk}).`);
}

/** Refuses an impedance at a star point that does not exist, because it would be ignored. */
function checkStarPoints(
  item: Transformer | ThreeWindingTransformer, group: VectorGroup | undefined, sides: ReadonlyArray<"Hv" | "Mv" | "Lv">,
  check: Checker,
): void {
  if (group === undefined) return;
  sides.forEach((side, i) => {
    if (isEarthed(group.windings[i])) return;
    for (const field of [`rn${side}Ohm`, `xn${side}Ohm`]) {
      if (((item as Record<string, unknown>)[field] ?? 0) === 0) continue;
      const where = { Hv: "high", Mv: "medium", Lv: "low" }[side];
      check.fail(`${field} has no effect, because vectorGroup ${quoted(item.vectorGroup)} has no earthed star point at ${where} voltage. That takes an N.`);
    }
  });
}

type TapField =
  | "tapPos" | "tapNeutral" | "tapMin" | "tapMax" | "tapStepPercent" | "tapStepDegree" | "tapChangerType" | "vmLowerPu"
  | "vmUpperPu";

function tapChanger<Side extends string>(
  input: Pick<TransformerInput, TapField> & { tapSide?: Side | undefined; controlSide?: Side | undefined },
  sides: readonly Side[], check: Checker,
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
    controlSide: input.controlSide === undefined ? undefined : check.oneOf("controlSide", input.controlSide, sides),
    ...ifGiven(check.positive, input, "vmLowerPu", "vmUpperPu"),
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
  checkControl(tap, check);
  return tap;
}

/** Taps that move by themselves need a band for the voltage, a range to move in, and steps that change the voltage. */
function checkControl(
  tap: Pick<Transformer, "tapMin" | "tapMax" | "tapStepPercent" | "tapStepDegree" | "tapChangerType" | "vmLowerPu" | "vmUpperPu"> &
    { tapSide: string | undefined; controlSide: string | undefined },
  check: Checker,
): void {
  const { controlSide, vmLowerPu, vmUpperPu, tapStepPercent, tapStepDegree } = tap;
  if (vmLowerPu !== undefined && vmUpperPu !== undefined && vmLowerPu >= vmUpperPu) {
    check.fail(`vmLowerPu (${vmLowerPu}) has to be below vmUpperPu (${vmUpperPu}).`);
  }
  if (controlSide === undefined) return;
  if (tap.tapChangerType === "Ideal") {
    check.fail('controlSide needs taps that change the voltage. With tapChangerType "Ideal", they only shift the phase.');
    return;
  }
  const missing: string[] = (["vmLowerPu", "vmUpperPu", "tapSide", "tapMin", "tapMax"] as const).filter((field) => tap[field] === undefined);
  if (tapStepPercent === 0) missing.push("tapStepPercent");
  if (missing.length > 0) check.fail(`controlSide also needs ${listed(missing)}.`);
  if (Math.abs(Math.cos((tapStepDegree * Math.PI) / 180)) < 0.1) {
    check.fail(`controlSide needs taps that change the voltage. With tapStepDegree ${tapStepDegree}, they mostly turn it.`);
  }
}

/** Each phase has two usual names. Some people write the letters as capitals. */
const PHASES: Readonly<Record<string, Phase | "unknown">> = {
  l1: "L1", l2: "L2", l3: "L3", a: "L1", b: "L2", c: "L3", unknown: "unknown",
};

function phaseIn({ phase }: Pick<LoadInput, "phase">, check: Checker, others: readonly string[] = []): FixedPower["phase"] {
  if (phase === undefined) return undefined;
  const found = typeof phase === "string" && Object.hasOwn(PHASES, phase.toLowerCase()) ? PHASES[phase.toLowerCase()] : undefined;
  return found ?? check.oneOf<string>("phase", phase, ["L1", "L2", "L3", "unknown", ...others]) as Phase | "unknown";
}

const profileIn = ({ profile }: { profile?: string | undefined }, check: Checker): string | undefined =>
  profile === undefined ? undefined : check.text("profile", profile);

function fixedPower(input: LoadInput | StaticGeneratorInput, check: Checker): FixedPower {
  const { mwhPerYear } = ifGiven(check.notNegative, input, "mwhPerYear");
  if (input.profile !== undefined && input.pMw === undefined && mwhPerYear === undefined) {
    check.fail("A profile needs it or mwhPerYear for its size. If its values are in kW or kWh, pMw can be 1.");
  }
  return {
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    pMw: check.number("pMw", input.pMw ?? (mwhPerYear === undefined ? undefined : averageMw(mwhPerYear))),
    qMvar: check.number("qMvar", input.qMvar ?? 0),
    scaling: check.number("scaling", input.scaling ?? 1),
    phase: phaseIn(input, check),
    profile: profileIn(input, check),
    mwhPerYear,
  };
}

export const buildLoad = (id: number, input: LoadInput, check: Checker): Load => ({
  id: id as LoadId,
  ...fixedPower(input, check),
  constZPPercent: check.number("constZPPercent", input.constZPPercent ?? 0),
  constIPPercent: check.number("constIPPercent", input.constIPPercent ?? 0),
  constZQPercent: check.number("constZQPercent", input.constZQPercent ?? 0),
  constIQPercent: check.number("constIQPercent", input.constIQPercent ?? 0),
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

/** Fields of static generators that only some types have. */
const ONLY_FOR = {
  lrcPu: ["async"], maxIkKa: ["async_doubly_fed"], kappa: ["async_doubly_fed"], rx: ["async", "async_doubly_fed"],
} as const;

export function buildStaticGenerator(id: number, input: StaticGeneratorInput, check: Checker): StaticGenerator {
  const generator: StaticGenerator = {
    id: id as StaticGeneratorId,
    ...fixedPower(input, check),
    ...ifGiven(check.positive, input, "snMva", "lrcPu", "maxIkKa"),
    ...ifGiven(check.notNegative, input, "maxFeedInPercent", "k", "rx"),
    ...ifGiven(check.peakFactor, input, "kappa"),
    qCurve: input.qCurve === undefined ? undefined : curveIn(input.qCurve, check),
    generatorType: check.oneOf(
      "generatorType", input.generatorType ?? "current_source", ["current_source", "async", "async_doubly_fed"],
    ),
  };
  for (const [field, types] of Object.entries(ONLY_FOR) as Array<[keyof typeof ONLY_FOR, readonly string[]]>) {
    if (generator[field] === undefined || types.includes(generator.generatorType)) continue;
    check.fail(`${field} has no effect without generatorType ${types.map(quoted).join(" or ")}.`);
  }
  return generator;
}

/** Refuses points that no inverter follows. Most of them come from another unit or the opposite sign. */
function curveIn(curve: NonNullable<StaticGeneratorInput["qCurve"]>, check: Checker): StaticGenerator["qCurve"] {
  if (curve === "Q(V)" || curve === "cosPhi(P)") return curve;
  const isPoint = (point: unknown): point is QCurvePoint => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
  if (!Array.isArray(curve) || curve.length < 2 || !curve.every(isPoint)) {
    const points = "at least two points such as [[0.93, 0.44], [0.97, 0], [1.03, 0], [1.07, -0.44]]";
    check.fail(`qCurve must be "Q(V)", "cosPhi(P)" or ${points}, got ${quoted(curve)}.`);
    return undefined;
  }
  const points = curve.map(([vmPu, share]): QCurvePoint => [vmPu, share]);
  const wrongVoltage = points.find(([vmPu]) => vmPu < 0 || vmPu > 2);
  const wrongShare = points.find(([, share]) => Math.abs(share) > 1);
  const place = points.findIndex(([vmPu], i) => i > 0 && vmPu <= points[i - 1][0]);
  if (wrongVoltage) check.fail(`qCurve has a voltage of ${wrongVoltage[0]}, but its voltages are in per unit, such as 0.93 for 93%.`);
  else if (wrongShare) check.fail(`qCurve has a reactive power of ${wrongShare[1]}, but that is a share of snMva, such as 0.44 for 44%.`);
  else if (place > 0) check.fail(`The voltages in qCurve have to rise, but ${points[place][0]} comes after ${points[place - 1][0]}.`);
  else if (points.some(([, share], i) => i > 0 && share > points[i - 1][1])) {
    check.fail("The reactive power in qCurve must not rise with the voltage. Above 0, the inverter feeds it in, which raises the voltage.");
  }
  return points;
}

export function buildGenerator(id: number, input: GeneratorInput, check: Checker): Generator {
  const { powerStationTrafo } = input;
  const generator: Generator = {
    id: id as GeneratorId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    pMw: check.number("pMw", input.pMw),
    vmPu: check.positive("vmPu", input.vmPu ?? 1),
    ...ifGiven(check.number, input, "minQMvar", "maxQMvar"),
    slack: check.flag("slack", input.slack ?? false),
    scaling: check.number("scaling", input.scaling ?? 1),
    profile: profileIn(input, check),
    ...ifGiven(check.positive, input, "snMva", "vnKv", "xdssPu"),
    ...ifGiven(check.notNegative, input, "rdssOhm", "k"),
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

export function buildEarthingTransformer(id: number, input: EarthingTransformerInput, check: Checker): EarthingTransformer {
  const item: EarthingTransformer = {
    id: id as EarthingTransformerId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    x0Ohm: check.notNegative("x0Ohm", input.x0Ohm ?? 0),
    r0Ohm: check.notNegative("r0Ohm", input.r0Ohm ?? 0),
    rnOhm: check.notNegative("rnOhm", input.rnOhm ?? 0),
    xnOhm: check.notNegative("xnOhm", input.xnOhm ?? 0),
  };
  if (item.x0Ohm + item.r0Ohm + item.rnOhm + item.xnOhm === 0) {
    check.fail("x0Ohm is missing, its reactance per phase for currents to earth. Its nameplate has it.");
  }
  return item;
}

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

export function buildBattery(id: number, input: BatteryInput, check: Checker): Battery {
  const battery: Battery = {
    id: id as BatteryId,
    ...common(input, check),
    bus: check.bus("bus", input.bus),
    capacityMwh: check.positive("capacityMwh", input.capacityMwh),
    ...ifGiven(check.positive, input, "snMva", "efficiencyPercent"),
    charging: input.charging === undefined ? undefined : check.text("charging", input.charging),
    profile: profileIn(input, check),
    phase: input.phase === "all" ? "all" : phaseIn({ phase: input.phase }, check, ["all"]),
    ...ifGiven(check.number, input, "pMw"),
    qMvar: check.number("qMvar", input.qMvar ?? 0),
    ...ifGiven(check.notNegative, input, "k"),
  };
  const { charging, efficiencyPercent = 0 } = battery;
  if (efficiencyPercent > 100) check.fail(`efficiencyPercent must be at most 100, got ${efficiencyPercent}.`);
  if (typeof charging === "string" && !["own solar", "solar peak"].includes(charging) && readHours(charging) === undefined) {
    check.fail(`charging must be "own solar", "solar peak" or hours such as "00:00-05:00", got ${quoted(charging)}.`);
  }
  return battery;
}
