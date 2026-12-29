import type { LineTypeName, ThreeWindingTransformerTypeName, TransformerTypeName } from "./standard-types.ts";

declare const kind: unique symbol;

/** Identifies one piece of equipment. A line id cannot be passed where a bus id is expected. */
export type Id<Kind extends string> = number & { readonly [kind]: Kind };
export type BusId = Id<"bus">;
export type ExternalGridId = Id<"externalGrid">;
export type LineId = Id<"line">;
export type TransformerId = Id<"transformer">;
export type ThreeWindingTransformerId = Id<"threeWindingTransformer">;
export type LoadId = Id<"load">;
export type MotorId = Id<"motor">;
export type StaticGeneratorId = Id<"staticGenerator">;
export type GeneratorId = Id<"generator">;
export type ShuntId = Id<"shunt">;
export type SwitchId = Id<"switch">;

/** A bus, by its name or by the id that addBus returned. */
export type BusRef = BusId | string;
export type LineRef = LineId | string;
export type TransformerRef = TransformerId | string;
export type ThreeWindingTransformerRef = ThreeWindingTransformerId | string;

export interface NamedInput {
  /** Refers to this item later. Two items of the same kind cannot share a name. */
  name?: string | undefined;
}

export interface CommonInput extends NamedInput {
  /** Default true. */
  inService?: boolean | undefined;
}

/** A point where equipment connects, such as a busbar, a substation or a house connection. */
export interface BusInput extends CommonInput {
  /** Nominal voltage in kV, phase to phase, such as 20 or 0.4. */
  vnKv: number;
}

/** A connection to the wider grid. It holds the voltage and supplies whatever power is missing. Every grid needs one. */
export interface ExternalGridInput extends CommonInput {
  bus: BusRef;
  /** Voltage to hold, in per unit of the bus nominal voltage. Default 1. */
  vmPu?: number | undefined;
  /** Voltage angle in degrees. Default 0. */
  vaDegree?: number | undefined;
  /** Highest short-circuit power in MVA, for the highest short-circuit currents. The operator of that grid knows it. */
  sScMaxMva?: number | undefined;
  /** Lowest short-circuit power in MVA, for the lowest short-circuit currents. */
  sScMinMva?: number | undefined;
  /** Resistance of the wider grid divided by its reactance, for the highest short-circuit currents. Default 0.1. */
  rxMax?: number | undefined;
  /** The same for the lowest short-circuit currents. Default: rxMax. */
  rxMin?: number | undefined;
}

/**
 * An overhead line or cable between two buses of the same voltage. Needs a stdType, or rOhmPerKm, xOhmPerKm and cNfPerKm.
 */
export interface LineInput extends CommonInput {
  fromBus: BusRef;
  toBus: BusRef;
  lengthKm: number;
  /** Name of a standard type, such as "NA2XS2Y 1x150 RM/25 12/20 kV". It fills in the values below. */
  stdType?: LineTypeName | undefined;
  /** Resistance per km, not of the whole line. */
  rOhmPerKm?: number | undefined;
  /** Reactance per km. */
  xOhmPerKm?: number | undefined;
  /** Capacitance per km. 0 leaves it out. */
  cNfPerKm?: number | undefined;
  /** Leakage to earth per km. Default 0. */
  gUsPerKm?: number | undefined;
  /** Highest current of one circuit in kA, so 0.319 for 319 A. Without it there is no loading result. */
  maxIKa?: number | undefined;
  /** Derating factor applied to maxIKa. Default 1. */
  df?: number | undefined;
  /** Number of identical circuits in parallel. Default 1. */
  parallel?: number | undefined;
  /** Conductor temperature in degrees Celsius at the end of a short circuit, for the lowest currents. Default 80. */
  endtempDegree?: number | undefined;
}

/** A transformer with two windings. Needs a stdType, or snMva, vnHvKv, vnLvKv, vkPercent and vkrPercent. */
export interface TransformerInput extends CommonInput {
  hvBus: BusRef;
  lvBus: BusRef;
  /** Name of a standard type, such as "0.4 MVA 20/0.4 kV". It fills in the nameplate values below. */
  stdType?: TransformerTypeName | undefined;
  /** Rated power of one unit in MVA, so 0.4 for 400 kVA. */
  snMva?: number | undefined;
  /** Rated voltage on the high-voltage side. It can differ a little from the nominal voltage of the bus. */
  vnHvKv?: number | undefined;
  /** Rated voltage on the low-voltage side. */
  vnLvKv?: number | undefined;
  /** Short-circuit voltage in percent, usually 4 to 20. */
  vkPercent?: number | undefined;
  /** Resistive part of the short-circuit voltage in percent. */
  vkrPercent?: number | undefined;
  /** Iron losses of one unit in kW. Default 0. */
  pfeKw?: number | undefined;
  /** No-load current in percent of the rated current. Default 0. */
  i0Percent?: number | undefined;
  /** How far the low-voltage side lags behind the high-voltage side, such as 150 for Dyn5. Default 0. */
  shiftDegree?: number | undefined;
  /** Which side has the tap changer. */
  tapSide?: "hv" | "lv" | undefined;
  /** Present tap position. Default: tapNeutral. */
  tapPos?: number | undefined;
  /** Tap position at which the rated voltages apply. Default 0. */
  tapNeutral?: number | undefined;
  tapMin?: number | undefined;
  tapMax?: number | undefined;
  /** Voltage added per tap, in percent of the rated voltage. */
  tapStepPercent?: number | undefined;
  /** With "Ratio", the angle at which that voltage is added. With "Ideal", the phase shift per tap. Default 0. */
  tapStepDegree?: number | undefined;
  /** "Ratio" changes the voltage. "Ideal" only shifts the phase. Default "Ratio". */
  tapChangerType?: "Ratio" | "Ideal" | undefined;
  /** Derating factor applied to snMva. Default 1. */
  df?: number | undefined;
  /** Number of identical units in parallel. Default 1. */
  parallel?: number | undefined;
  /** Whether it changes taps under load. Only for short circuits, and only if it belongs to a generator. Default false. */
  oltc?: boolean | undefined;
  /** Without oltc: how far its taps are off tapNeutral for good, in percent of the voltage. Default 0. */
  ptPercent?: number | undefined;
}

/**
 * A transformer with three windings. Needs a stdType, or the rated power and voltage of each winding and the
 * short-circuit voltages between them.
 */
export interface ThreeWindingTransformerInput extends CommonInput {
  hvBus: BusRef;
  mvBus: BusRef;
  lvBus: BusRef;
  /** Name of a standard type, such as "63/25/38 MVA 110/20/10 kV". It fills in the nameplate values below. */
  stdType?: ThreeWindingTransformerTypeName | undefined;
  /** Rated power of each winding in MVA. */
  snHvMva?: number | undefined;
  snMvMva?: number | undefined;
  snLvMva?: number | undefined;
  /** Rated voltage of each winding. */
  vnHvKv?: number | undefined;
  vnMvKv?: number | undefined;
  vnLvKv?: number | undefined;
  /** Short-circuit voltage between high and medium voltage, in percent on the smaller of their two ratings. */
  vkHvPercent?: number | undefined;
  /** The same between medium and low voltage. */
  vkMvPercent?: number | undefined;
  /** The same between high and low voltage. */
  vkLvPercent?: number | undefined;
  /** Resistive part of vkHvPercent. */
  vkrHvPercent?: number | undefined;
  vkrMvPercent?: number | undefined;
  vkrLvPercent?: number | undefined;
  /** Iron losses in kW. Default 0. */
  pfeKw?: number | undefined;
  /** No-load current in percent of the rated current of the high-voltage winding. Default 0. */
  i0Percent?: number | undefined;
  /** How far the medium-voltage side lags behind the high-voltage side. Default 0. */
  shiftMvDegree?: number | undefined;
  /** How far the low-voltage side lags behind the high-voltage side. Default 0. */
  shiftLvDegree?: number | undefined;
  /** Which winding has the tap changer. */
  tapSide?: "hv" | "mv" | "lv" | undefined;
  /** Present tap position. Default: tapNeutral. */
  tapPos?: number | undefined;
  /** Tap position at which the rated voltages apply. Default 0. */
  tapNeutral?: number | undefined;
  tapMin?: number | undefined;
  tapMax?: number | undefined;
  /** Voltage added per tap, in percent of the rated voltage. */
  tapStepPercent?: number | undefined;
  /** With "Ratio", the angle at which that voltage is added. With "Ideal", the phase shift per tap. Default 0. */
  tapStepDegree?: number | undefined;
  /** "Ratio" changes the voltage. "Ideal" only shifts the phase. Default "Ratio". */
  tapChangerType?: "Ratio" | "Ideal" | undefined;
  /** Whether the taps are behind the impedance of their winding, at the point where all three meet. Default false. */
  tapAtStarPoint?: boolean | undefined;
}

/** Constant power drawn from the grid. */
export interface LoadInput extends CommonInput {
  bus: BusRef;
  /** Active power drawn in MW, so 0.05 for 50 kW. */
  pMw: number;
  /** Reactive power drawn. Default 0. */
  qMvar?: number | undefined;
  /** Multiplies both powers. Default 1. */
  scaling?: number | undefined;
}

/** A motor. It draws constant power like a load, and also feeds a short circuit nearby. */
export interface MotorInput extends CommonInput {
  bus: BusRef;
  /** Rated mechanical power in MW, so 0.2 for 200 kW. */
  pnMechMw: number;
  /** Power factor at present. */
  cosPhi: number;
  /** Efficiency at present, in percent. Default 100. */
  efficiencyPercent?: number | undefined;
  /** Mechanical power at present, in percent of pnMechMw. Default 100. */
  loadingPercent?: number | undefined;
  /** Multiplies the power it draws. Default 1. */
  scaling?: number | undefined;
  /** Rated power factor, for short circuits. Default: cosPhi. */
  cosPhiN?: number | undefined;
  /** Rated efficiency in percent, for short circuits. Default: efficiencyPercent. */
  efficiencyNPercent?: number | undefined;
  /** Rated voltage. Default: the nominal voltage of the bus. */
  vnKv?: number | undefined;
  /** Starting current divided by the rated current, usually 4 to 8. The highest short-circuit currents need it. */
  lrcPu?: number | undefined;
  /** Resistance divided by the reactance while it starts. Default: 0.42 up to 1 kV, and 0.1 above. */
  rx?: number | undefined;
}

/** Constant power fed into the grid, without voltage control. Suits solar and wind. */
export interface StaticGeneratorInput extends CommonInput {
  bus: BusRef;
  /** Active power fed in, as a positive number in MW. */
  pMw: number;
  /** Reactive power fed in. Default 0. */
  qMvar?: number | undefined;
  /** Multiplies both powers. Default 1. */
  scaling?: number | undefined;
  /** Rated power in MVA, for the highest short-circuit currents. Default: the power it feeds in. */
  snMva?: number | undefined;
  /** Its short-circuit current divided by the rated current. Default 1.2, as usual for inverters. */
  k?: number | undefined;
  /**
   * "current_source" for anything behind an inverter. "async" and "async_doubly_fed" are wind turbines and others that
   * feed the grid without one, so the highest short-circuit currents cannot be calculated. Default "current_source".
   */
  generatorType?: "current_source" | "async" | "async_doubly_fed" | undefined;
}

/** A generator that holds the voltage at its bus by adjusting its reactive power. */
export interface GeneratorInput extends CommonInput {
  bus: BusRef;
  /** Active power fed in, as a positive number in MW. */
  pMw: number;
  /** Voltage to hold, in per unit. Default 1. */
  vmPu?: number | undefined;
  /** Lowest reactive power it can feed in. Below 0 it draws some. */
  minQMvar?: number | undefined;
  /** Highest reactive power it can feed in. */
  maxQMvar?: number | undefined;
  /** Whether it supplies whatever power is missing, like an external grid. Then pMw does not count. Default false. */
  slack?: boolean | undefined;
  /** Multiplies the active power. Default 1. */
  scaling?: number | undefined;
  /** Rated power in MVA. Short circuits need it, and xdssPu. */
  snMva?: number | undefined;
  /** Rated voltage. Default: the nominal voltage of the bus. */
  vnKv?: number | undefined;
  /** Subtransient reactance in per unit of the ratings, so 0.2 for 20%. */
  xdssPu?: number | undefined;
  /** Subtransient resistance. Default: the usual share of the reactance. */
  rdssOhm?: number | undefined;
  /** Rated power factor. Default 0.8. */
  cosPhi?: number | undefined;
  /** How far the generator runs above its rated voltage for good, in percent. Default 0. */
  pgPercent?: number | undefined;
  /** Name of the transformer that connects only this generator to the grid, if it has one of its own. */
  powerStationTrafo?: TransformerRef | undefined;
  /**
   * Only for an inverter that holds the voltage: its short-circuit current divided by the rated current. It does not need
   * xdssPu then. 0 if it feeds no short circuit.
   */
  k?: number | undefined;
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

/**
 * A switch between a bus and one of these: toBus, line, transformer or threeWindingTransformer. Lines and transformers
 * are connected without a switch too.
 */
export interface SwitchInput extends NamedInput {
  bus: BusRef;
  /** Name of another bus. A closed switch joins them. */
  toBus?: BusRef | undefined;
  /** Name of a line that ends at bus. If the switch is open, the line still has voltage from its other end. */
  line?: LineRef | undefined;
  /** Name of a transformer that ends at bus. */
  transformer?: TransformerRef | undefined;
  /** Name of a transformer with three windings, one of them at bus. */
  threeWindingTransformer?: ThreeWindingTransformerRef | undefined;
  /** Default true. */
  closed?: boolean | undefined;
}

/** A whole grid as plain data that can be stored as JSON. Equipment refers to buses by name. */
export interface GridInput {
  name?: string | undefined;
  /** Default 50. North America uses 60. */
  frequencyHz?: number | undefined;
  /** Circuit used for transformers. Default "t". */
  transformerModel?: "t" | "pi" | undefined;
  buses: BusInput[];
  externalGrids: ExternalGridInput[];
  lines?: LineInput[] | undefined;
  transformers?: TransformerInput[] | undefined;
  threeWindingTransformers?: ThreeWindingTransformerInput[] | undefined;
  loads?: LoadInput[] | undefined;
  motors?: MotorInput[] | undefined;
  staticGenerators?: StaticGeneratorInput[] | undefined;
  generators?: GeneratorInput[] | undefined;
  shunts?: ShuntInput[] | undefined;
  switches?: SwitchInput[] | undefined;
}

export type Common = { readonly name: string | undefined; readonly inService: boolean };
export type Bus = Common & { readonly id: BusId; readonly vnKv: number };
export type ExternalGrid = Common & {
  readonly id: ExternalGridId;
  readonly bus: BusId;
  readonly vmPu: number;
  readonly vaDegree: number;
  readonly sScMaxMva: number | undefined;
  readonly sScMinMva: number | undefined;
  readonly rxMax: number | undefined;
  readonly rxMin: number | undefined;
};
export type Line = Common & {
  readonly id: LineId;
  readonly fromBus: BusId;
  readonly toBus: BusId;
  readonly lengthKm: number;
  readonly stdType: LineTypeName | undefined;
  readonly rOhmPerKm: number;
  readonly xOhmPerKm: number;
  readonly cNfPerKm: number;
  readonly gUsPerKm: number;
  readonly maxIKa: number | undefined;
  readonly df: number;
  readonly parallel: number;
  readonly endtempDegree: number | undefined;
};
export type Transformer = Common & {
  readonly id: TransformerId;
  readonly hvBus: BusId;
  readonly lvBus: BusId;
  readonly stdType: TransformerTypeName | undefined;
  readonly snMva: number;
  readonly vnHvKv: number;
  readonly vnLvKv: number;
  readonly vkPercent: number;
  readonly vkrPercent: number;
  readonly pfeKw: number;
  readonly i0Percent: number;
  readonly shiftDegree: number;
  readonly tapSide: "hv" | "lv" | undefined;
  readonly tapPos: number;
  readonly tapNeutral: number;
  readonly tapMin: number | undefined;
  readonly tapMax: number | undefined;
  readonly tapStepPercent: number;
  readonly tapStepDegree: number;
  readonly tapChangerType: "Ratio" | "Ideal";
  readonly df: number;
  readonly parallel: number;
  readonly oltc: boolean | undefined;
  readonly ptPercent: number | undefined;
};
export type ThreeWindingTransformer = Common & {
  readonly id: ThreeWindingTransformerId;
  readonly hvBus: BusId;
  readonly mvBus: BusId;
  readonly lvBus: BusId;
  readonly stdType: ThreeWindingTransformerTypeName | undefined;
  readonly snHvMva: number;
  readonly snMvMva: number;
  readonly snLvMva: number;
  readonly vnHvKv: number;
  readonly vnMvKv: number;
  readonly vnLvKv: number;
  readonly vkHvPercent: number;
  readonly vkMvPercent: number;
  readonly vkLvPercent: number;
  readonly vkrHvPercent: number;
  readonly vkrMvPercent: number;
  readonly vkrLvPercent: number;
  readonly pfeKw: number;
  readonly i0Percent: number;
  readonly shiftMvDegree: number;
  readonly shiftLvDegree: number;
  readonly tapSide: "hv" | "mv" | "lv" | undefined;
  readonly tapPos: number;
  readonly tapNeutral: number;
  readonly tapMin: number | undefined;
  readonly tapMax: number | undefined;
  readonly tapStepPercent: number;
  readonly tapStepDegree: number;
  readonly tapChangerType: "Ratio" | "Ideal";
  readonly tapAtStarPoint: boolean;
};
export type FixedPower = Common & {
  readonly bus: BusId;
  readonly pMw: number;
  readonly qMvar: number;
  readonly scaling: number;
};
export type Load = FixedPower & { readonly id: LoadId };
export type Motor = Common & {
  readonly id: MotorId;
  readonly bus: BusId;
  readonly pnMechMw: number;
  readonly cosPhi: number;
  readonly efficiencyPercent: number;
  readonly loadingPercent: number;
  readonly scaling: number;
  readonly cosPhiN: number | undefined;
  readonly efficiencyNPercent: number | undefined;
  readonly vnKv: number | undefined;
  readonly lrcPu: number | undefined;
  readonly rx: number | undefined;
};
export type StaticGenerator = FixedPower & {
  readonly id: StaticGeneratorId;
  readonly snMva: number | undefined;
  readonly k: number | undefined;
  readonly generatorType: "current_source" | "async" | "async_doubly_fed";
};
export type Generator = Common & {
  readonly id: GeneratorId;
  readonly bus: BusId;
  readonly pMw: number;
  readonly vmPu: number;
  readonly minQMvar: number | undefined;
  readonly maxQMvar: number | undefined;
  readonly slack: boolean;
  readonly scaling: number;
  readonly snMva: number | undefined;
  readonly vnKv: number | undefined;
  readonly xdssPu: number | undefined;
  readonly rdssOhm: number | undefined;
  readonly cosPhi: number | undefined;
  readonly pgPercent: number | undefined;
  readonly powerStationTrafo: TransformerId | undefined;
  readonly k: number | undefined;
};
export type Shunt = Common & {
  readonly id: ShuntId;
  readonly bus: BusId;
  readonly qMvar: number;
  readonly pMw: number;
  readonly vnKv: number | undefined;
  readonly step: number;
};
export type Switch = {
  readonly id: SwitchId;
  readonly name: string | undefined;
  readonly bus: BusId;
  /** Exactly one of these four is given. */
  readonly toBus: BusId | undefined;
  readonly line: LineId | undefined;
  readonly transformer: TransformerId | undefined;
  readonly threeWindingTransformer: ThreeWindingTransformerId | undefined;
  readonly closed: boolean;
};
