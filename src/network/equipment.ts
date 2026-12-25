declare const kind: unique symbol;

/** Identifies one piece of equipment. A line id cannot be passed where a bus id is expected. */
export type Id<Kind extends string> = number & { readonly [kind]: Kind };
export type BusId = Id<"bus">;
export type ExternalGridId = Id<"externalGrid">;
export type LineId = Id<"line">;
export type TransformerId = Id<"transformer">;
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

/** A transformer with two windings, described by its nameplate. */
export interface TransformerInput extends CommonInput {
  hvBus: BusRef;
  lvBus: BusRef;
  /** Rated power of one unit. */
  snMva: number;
  /** Rated voltage on the high-voltage side. It can differ from the nominal voltage of the bus. */
  vnHvKv: number;
  /** Rated voltage on the low-voltage side. */
  vnLvKv: number;
  /** Short-circuit voltage in percent. */
  vkPercent: number;
  /** Resistive part of the short-circuit voltage in percent. */
  vkrPercent: number;
  /** Iron losses of one unit. Default 0. */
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

export type Common = { readonly name: string | undefined; readonly inService: boolean };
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
export type Transformer = Common & {
  readonly id: TransformerId;
  readonly hvBus: BusId;
  readonly lvBus: BusId;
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
};
export type FixedPower = Common & {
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
