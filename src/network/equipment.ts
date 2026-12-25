import { NetworkError } from "./errors.ts";
import { closestNames } from "./names.ts";
import type { EquipmentTable } from "./table.ts";

declare const kind: unique symbol;

/** Identifies one piece of equipment. A line id cannot be passed where a bus id is expected. */
export type Id<Kind extends string> = number & { readonly [kind]: Kind };
export type BusId = Id<"bus">;
export type ExternalGridId = Id<"externalGrid">;
export type LineId = Id<"line">;
export type LoadId = Id<"load">;
export type StaticGeneratorId = Id<"staticGenerator">;
export type GeneratorId = Id<"generator">;
export type ShuntId = Id<"shunt">;

/** A bus, by its name or by the id that addBus returned. */
export type BusRef = BusId | string;

export interface CommonInput {
  /** Can be used in place of the id. No two items of the same kind can share a name. */
  name?: string | undefined;
  /** Default true. */
  inService?: boolean | undefined;
}

export interface BusInput extends CommonInput {
  /** Nominal voltage in kV, phase to phase. */
  vnKv: number;
}

/** A connection to the wider grid. It holds the voltage and supplies whatever power is missing. */
export interface ExternalGridInput extends CommonInput {
  bus: BusRef;
  /** Voltage to hold, in per unit of the bus nominal voltage. Default 1. */
  vmPu?: number | undefined;
  /** Voltage angle in degrees. Default 0. */
  vaDegree?: number | undefined;
}

export interface LineInput extends CommonInput {
  fromBus: BusRef;
  toBus: BusRef;
  lengthKm: number;
  /** Resistance of one circuit. */
  rOhmPerKm: number;
  /** Reactance of one circuit. */
  xOhmPerKm: number;
  /** Capacitance of one circuit. */
  cNfPerKm: number;
  /** Leakage to earth of one circuit. Default 0. */
  gUsPerKm?: number | undefined;
  /** Thermal limit of one circuit. Without it there is no loading result. */
  maxIKa?: number | undefined;
  /** Derating factor applied to maxIKa. Default 1. */
  df?: number | undefined;
  /** Number of identical circuits in parallel. Default 1. */
  parallel?: number | undefined;
}

/** Constant power drawn from the grid. */
export interface LoadInput extends CommonInput {
  bus: BusRef;
  /** Active power drawn. */
  pMw: number;
  /** Reactive power drawn. Default 0. */
  qMvar?: number | undefined;
  /** Multiplies both powers. Default 1. */
  scaling?: number | undefined;
}

/** Constant power fed into the grid, without voltage control. Suits solar and wind. */
export interface StaticGeneratorInput extends CommonInput {
  bus: BusRef;
  /** Active power fed in. */
  pMw: number;
  /** Reactive power fed in. Default 0. */
  qMvar?: number | undefined;
  /** Multiplies both powers. Default 1. */
  scaling?: number | undefined;
}

/** A generator that holds the voltage at its bus by adjusting its reactive power. */
export interface GeneratorInput extends CommonInput {
  bus: BusRef;
  /** Active power fed in. */
  pMw: number;
  /** Voltage to hold, in per unit. Default 1. */
  vmPu?: number | undefined;
  minQMvar?: number | undefined;
  maxQMvar?: number | undefined;
  /** Multiplies the active power. Default 1. */
  scaling?: number | undefined;
}

/** A capacitor bank, reactor or other constant impedance to earth. */
export interface ShuntInput extends CommonInput {
  bus: BusRef;
  /** Reactive power drawn at rated voltage, per step. Negative for capacitors. */
  qMvar: number;
  /** Active power drawn at rated voltage, per step. Default 0. */
  pMw?: number | undefined;
  /** Rated voltage. Default: the nominal voltage of the bus. */
  vnKv?: number | undefined;
  /** Number of steps switched in. Default 1. */
  step?: number | undefined;
}

type Common = { readonly name: string | undefined; readonly inService: boolean };
export type Bus = Common & { readonly id: BusId; readonly vnKv: number };
export type ExternalGrid = Common & {
  readonly id: ExternalGridId;
  readonly bus: BusId;
  readonly vmPu: number;
  readonly vaDegree: number;
};
export type Line = Common & {
  readonly id: LineId;
  readonly fromBus: BusId;
  readonly toBus: BusId;
  readonly lengthKm: number;
  readonly rOhmPerKm: number;
  readonly xOhmPerKm: number;
  readonly cNfPerKm: number;
  readonly gUsPerKm: number;
  readonly maxIKa: number | undefined;
  readonly df: number;
  readonly parallel: number;
};
type FixedPower = Common & {
  readonly bus: BusId;
  readonly pMw: number;
  readonly qMvar: number;
  readonly scaling: number;
};
export type Load = FixedPower & { readonly id: LoadId };
export type StaticGenerator = FixedPower & { readonly id: StaticGeneratorId };
export type Generator = Common & {
  readonly id: GeneratorId;
  readonly bus: BusId;
  readonly pMw: number;
  readonly vmPu: number;
  readonly minQMvar: number | undefined;
  readonly maxQMvar: number | undefined;
  readonly scaling: number;
};
export type Shunt = Common & {
  readonly id: ShuntId;
  readonly bus: BusId;
  readonly qMvar: number;
  readonly pMw: number;
  readonly vnKv: number | undefined;
  readonly step: number;
};

/** Checks one field at a time and names the equipment and field when something is wrong. */
export interface Checker {
  bus(field: string, ref: BusRef): BusId;
  text(field: string, value: string): string;
  flag(field: string, value: boolean): boolean;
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
