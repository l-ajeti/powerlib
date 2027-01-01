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
export type EarthingTransformerId = Id<"earthingTransformer">;
export type BatteryId = Id<"battery">;

/** One of the three phases. In a cable, each of them has a conductor, and the neutral is the fourth. */
export type Phase = "L1" | "L2" | "L3";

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
  /** Voltage to hold, in per unit. Default 1. */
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
  /**
   * For faults to earth: reactance of the wider grid for currents that return through the earth (zero sequence), divided by
   * the usual one. This is for the highest currents.
   */
  x0xMax?: number | undefined;
  /** Resistance for such currents divided by their reactance. Default 0.1. */
  r0x0Max?: number | undefined;
  /** The same as x0xMax for the lowest currents. Default: x0xMax. */
  x0xMin?: number | undefined;
  /** The same as r0x0Max for the lowest currents. Default: r0x0Max. */
  r0x0Min?: number | undefined;
  /** In place of x0xMax: the highest current of a fault from one line to earth at this bus in kA. 0 if nothing is earthed. */
  ik1MaxKa?: number | undefined;
  /** In place of x0xMin: the lowest one. */
  ik1MinKa?: number | undefined;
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
  /**
   * Cross-section of the neutral in percent of that of a phase, so 53 for a cable with 3x95/50 mm². For equipment on a single
   * phase, and for faults to earth up to 1 kV. Default 100.
   */
  neutralPercent?: number | undefined;
  /** Conductor temperature in degrees Celsius at the end of a short circuit, for the lowest currents. Default 80. */
  endtempDegree?: number | undefined;
  /**
   * For faults to earth, in place of neutralPercent: resistance per km for currents that return through the earth (zero
   * sequence). Default up to 1 kV: 4 times rOhmPerKm.
   */
  r0OhmPerKm?: number | undefined;
  /** Reactance per km for such currents. Default up to 1 kV: 4 times xOhmPerKm. */
  x0OhmPerKm?: number | undefined;
  /** Capacitance between a conductor and earth per km. Default: cNfPerKm for cables, and half of it for overhead lines. */
  c0NfPerKm?: number | undefined;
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
  /**
   * Makes the taps move by themselves to keep the voltage on this side between vmLowerPu and vmUpperPu. Usually "lv", even
   * if the taps are on the other side.
   */
  controlSide?: "hv" | "lv" | undefined;
  vmLowerPu?: number | undefined;
  /** More than one tap step above vmLowerPu. */
  vmUpperPu?: number | undefined;
  /** Derating factor applied to snMva. Default 1. */
  df?: number | undefined;
  /** Number of identical units in parallel. Default 1. */
  parallel?: number | undefined;
  /** Whether it changes taps under load. Only for short circuits, and only if it belongs to a generator. Default false. */
  oltc?: boolean | undefined;
  /** Without oltc: how far its taps are off tapNeutral for good, in percent of the voltage. Default 0. */
  ptPercent?: number | undefined;
  /**
   * How the windings are connected, such as "Dyn5". Faults to earth need it. An N stands for an earthed star point, so leave
   * it out if that is not earthed. The number also sets shiftDegree, if that is not given.
   */
  vectorGroup?: string | undefined;
  /** Short-circuit voltage in percent for currents that return through the earth (zero sequence). Default: a little less than vkPercent. */
  vk0Percent?: number | undefined;
  /** Resistive part of vk0Percent. Default: the same share as vkrPercent has in vkPercent. */
  vkr0Percent?: number | undefined;
  /**
   * Magnetising impedance for such currents, in percent of vk0Percent. It only matters without a delta winding. The core
   * decides: 300 to 1000 is normal with three limbs, and 1000 to 10000 with five.
   */
  mag0Percent?: number | undefined;
  /** Resistance of mag0Percent divided by its reactance. Default 0. */
  mag0Rx?: number | undefined;
  /** Share of vk0Percent on the high-voltage side, from 0 to 1. Default 0.5, or 1 with a zigzag winding there. */
  si0HvPartial?: number | undefined;
  /** Resistance in ohm between the star point of the high-voltage side and earth. Default 0. */
  rnHvOhm?: number | undefined;
  /** Reactance between them, such as that of a coil. Default 0. */
  xnHvOhm?: number | undefined;
  /** The same on the low-voltage side. */
  rnLvOhm?: number | undefined;
  xnLvOhm?: number | undefined;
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
  /**
   * Makes the taps move by themselves to keep the voltage on this side between vmLowerPu and vmUpperPu. Usually "lv", even
   * if the taps are on the other side.
   */
  controlSide?: "hv" | "mv" | "lv" | undefined;
  vmLowerPu?: number | undefined;
  /** More than one tap step above vmLowerPu. */
  vmUpperPu?: number | undefined;
  /** Whether the taps are behind the impedance of their winding, at the point where all three meet. Default false. */
  tapAtStarPoint?: boolean | undefined;
  /**
   * How the windings are connected, from high to low voltage, such as "YNyn0d5". Faults to earth need it. An N stands for an
   * earthed star point. The numbers also set shiftMvDegree and shiftLvDegree, if those are not given.
   */
  vectorGroup?: string | undefined;
  /** vkHvPercent for currents that return through the earth (zero sequence). Default: a little less than vkHvPercent. */
  vk0HvPercent?: number | undefined;
  vk0MvPercent?: number | undefined;
  vk0LvPercent?: number | undefined;
  /** Resistive part of vk0HvPercent. Default: the same share as vkrHvPercent has in vkHvPercent. */
  vkr0HvPercent?: number | undefined;
  vkr0MvPercent?: number | undefined;
  vkr0LvPercent?: number | undefined;
  /** Magnetising impedance for such currents, in percent of vk0HvPercent. It only matters without a delta winding. */
  mag0Percent?: number | undefined;
  /** Resistance of mag0Percent divided by its reactance. Default 0. */
  mag0Rx?: number | undefined;
  /** Resistance in ohm between the star point of the high-voltage winding and earth. Default 0. */
  rnHvOhm?: number | undefined;
  /** Reactance between them, such as that of a coil. Default 0. */
  xnHvOhm?: number | undefined;
  rnMvOhm?: number | undefined;
  xnMvOhm?: number | undefined;
  rnLvOhm?: number | undefined;
  xnLvOhm?: number | undefined;
}

/** Power drawn from the grid, the same at any voltage unless its shares say otherwise. */
export interface LoadInput extends CommonInput {
  bus: BusRef;
  /** Active power drawn in MW, so 0.05 for 50 kW. Only optional with mwhPerYear. */
  pMw?: number | undefined;
  /** Reactive power drawn. Default 0. */
  qMvar?: number | undefined;
  /** Multiplies both powers. Default 1. */
  scaling?: number | undefined;
  /**
   * The phase that it is on, such as for a car that charges with up to 4.6 kW. pMw is still all that it draws. Default: the
   * power is spread evenly over all three. The letters a, b and c also work. If nobody knows the phase, "unknown" lets
   * runUnknownPhases draw it by chance many times.
   */
  phase?: "L1" | "L2" | "L3" | "a" | "b" | "c" | "unknown" | undefined;
  /** Name of the values that it follows in a time series, such as "home". They multiply both powers. */
  profile?: string | undefined;
  /**
   * Energy that it draws in a year. In a time series, it sets the size instead of pMw. For a single moment without pMw, the
   * power is the average of the year.
   */
  mwhPerYear?: number | undefined;
  /**
   * Share of pMw with a constant impedance in percent, such as 100 for a heater. It changes with the square of the voltage,
   * and pMw is what it draws at 1 pu. Default 0.
   */
  constZPPercent?: number | undefined;
  /** Share of pMw with a constant current in percent. It changes in proportion to the voltage. Default 0. */
  constIPPercent?: number | undefined;
  /** The same as constZPPercent for qMvar. Default 0. */
  constZQPercent?: number | undefined;
  /** The same as constIPPercent for qMvar. Default 0. */
  constIQPercent?: number | undefined;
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

/** A voltage in per unit, and the reactive power that an inverter feeds in there, as a share of its rated power. */
export type QCurvePoint = readonly [vmPu: number, share: number];

/** Power fed into the grid without holding the voltage. Suits solar and wind. */
export interface StaticGeneratorInput extends CommonInput {
  bus: BusRef;
  /** Active power fed in, as a positive number in MW. Only optional with mwhPerYear. */
  pMw?: number | undefined;
  /** Reactive power fed in. Default 0. */
  qMvar?: number | undefined;
  /**
   * Lets an inverter set its reactive power by itself, in place of qMvar. "Q(V)" goes by the voltage at its bus, and
   * "cosPhi(P)" by the power it feeds in, both as usual at low voltage in Germany. Or points of your own: a voltage in per
   * unit, and what it feeds in there as a share of snMva, such as [[0.92, 0.44], [0.98, 0], [1.02, 0], [1.08, -0.44]].
   */
  qCurve?: "Q(V)" | "cosPhi(P)" | readonly QCurvePoint[] | undefined;
  /** Multiplies both powers. Default 1. */
  scaling?: number | undefined;
  /** The phase that it is on, as for loads. At low voltage in Germany, solar can use a single one up to 4.6 kW. */
  phase?: "L1" | "L2" | "L3" | "a" | "b" | "c" | "unknown" | undefined;
  /** Name of the values that it follows in a time series, such as "solar south". They multiply both powers. */
  profile?: string | undefined;
  /**
   * Energy that it feeds in during a year. In a time series, it sets the size instead of pMw. For a single moment without
   * pMw, the power is the average of the year.
   */
  mwhPerYear?: number | undefined;
  /**
   * The most that may reach the grid from its bus, in percent of pMw, such as 60. What the loads and batteries there draw comes
   * first, and only the rest is held back. Several static generators at one bus share their limits. Default: no limit.
   */
  maxFeedInPercent?: number | undefined;
  /** Rated power in MVA, for qCurve and the highest short-circuit currents. Default: the power it feeds in. */
  snMva?: number | undefined;
  /** Its short-circuit current divided by the rated current. Default 1.2, as usual for inverters. */
  k?: number | undefined;
  /**
   * What feeds a short circuit: "current_source" for anything behind an inverter, "async" for an asynchronous generator
   * without one, and "async_doubly_fed" for one whose inverter only carries a part of the power, as in many wind turbines.
   * Default "current_source".
   */
  generatorType?: "current_source" | "async" | "async_doubly_fed" | undefined;
  /** For "async": its current with a locked rotor divided by the rated current, usually 4 to 8. */
  lrcPu?: number | undefined;
  /** For "async_doubly_fed": the highest value of its current at any moment of a short circuit, in kA. Its maker knows it. */
  maxIkKa?: number | undefined;
  /** For "async_doubly_fed": maxIkKa divided by the peaks of the current later on. Default 1.7. */
  kappa?: number | undefined;
  /** For both of them: resistance divided by the reactance in a short circuit. Default 0.1. */
  rx?: number | undefined;
}

/**
 * A battery, such as the one of a home. Over time, it covers what the loads at its bus need, and charging says how it fills up.
 * At a single moment, it only does what pMw says.
 */
export interface BatteryInput extends CommonInput {
  bus: BusRef;
  /** Energy that it can hold and give back, in MWh, so 0.01 for 10 kWh. */
  capacityMwh: number;
  /** Highest power in MVA, both while it charges and while it feeds in. Default: half of capacityMwh, so 5 kVA for 10 kWh. */
  snMva?: number | undefined;
  /** How much of the energy that goes in comes out again, in percent. Default 90. */
  efficiencyPercent?: number | undefined;
  /**
   * How it fills up in a time series. "own solar" takes what the static generators at its bus make beyond what the loads there
   * need, as soon as there is any. "solar peak" only takes the highest part of that, so that it gets full just in time. That
   * eases the grid, and is the best case, because it knows the weather of the day. Hours such as "00:00-05:00" fill it up from
   * the grid. At all other times, it covers what the loads need beyond the solar, and never feeds into the grid.
   * Default "own solar".
   */
  charging?: string | undefined;
  /**
   * Name of the values that it follows in a time series, in place of charging. They are positive while it charges, and negative
   * while it feeds in. They multiply pMw, or snMva without one.
   */
  profile?: string | undefined;
  /**
   * The phase that it is on, as for loads, or "all" if it uses all three. Default: that of the static generators at its bus, as if
   * they shared an inverter.
   */
  phase?: "L1" | "L2" | "L3" | "a" | "b" | "c" | "all" | "unknown" | undefined;
  /** Active power at a single moment in MW: positive while it charges, and negative while it feeds in. Default 0. */
  pMw?: number | undefined;
  /** Reactive power at a single moment, positive if it draws some. Default 0. */
  qMvar?: number | undefined;
  /** Its short-circuit current divided by the rated current. Default 1.2, as usual for inverters. */
  k?: number | undefined;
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
  /** Name of the values that it follows in a time series. They multiply pMw. */
  profile?: string | undefined;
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

/**
 * A transformer that only earths the grid at its bus, often through a coil or a resistor. It is for grids whose other
 * transformers have no star point there, and only matters for faults to earth.
 */
export interface EarthingTransformerInput extends CommonInput {
  bus: BusRef;
  /** Its own reactance in ohm per phase for currents to earth (zero sequence). Default 0. */
  x0Ohm?: number | undefined;
  /** Its own resistance for them. Default 0. */
  r0Ohm?: number | undefined;
  /** Resistance in ohm between its star point and earth. Default 0. */
  rnOhm?: number | undefined;
  /** Reactance between them, such as that of a coil. Default 0. */
  xnOhm?: number | undefined;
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
  earthingTransformers?: EarthingTransformerInput[] | undefined;
  batteries?: BatteryInput[] | undefined;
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
  readonly x0xMax: number | undefined;
  readonly r0x0Max: number | undefined;
  readonly x0xMin: number | undefined;
  readonly r0x0Min: number | undefined;
  readonly ik1MaxKa: number | undefined;
  readonly ik1MinKa: number | undefined;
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
  readonly neutralPercent: number | undefined;
  readonly endtempDegree: number | undefined;
  readonly r0OhmPerKm: number | undefined;
  readonly x0OhmPerKm: number | undefined;
  readonly c0NfPerKm: number | undefined;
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
  readonly controlSide: "hv" | "lv" | undefined;
  readonly vmLowerPu: number | undefined;
  readonly vmUpperPu: number | undefined;
  readonly df: number;
  readonly parallel: number;
  readonly oltc: boolean | undefined;
  readonly ptPercent: number | undefined;
  readonly vectorGroup: string | undefined;
  readonly vk0Percent: number | undefined;
  readonly vkr0Percent: number | undefined;
  readonly mag0Percent: number | undefined;
  readonly mag0Rx: number | undefined;
  readonly si0HvPartial: number | undefined;
  readonly rnHvOhm: number | undefined;
  readonly xnHvOhm: number | undefined;
  readonly rnLvOhm: number | undefined;
  readonly xnLvOhm: number | undefined;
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
  readonly controlSide: "hv" | "mv" | "lv" | undefined;
  readonly vmLowerPu: number | undefined;
  readonly vmUpperPu: number | undefined;
  readonly tapAtStarPoint: boolean;
  readonly vectorGroup: string | undefined;
  readonly vk0HvPercent: number | undefined;
  readonly vk0MvPercent: number | undefined;
  readonly vk0LvPercent: number | undefined;
  readonly vkr0HvPercent: number | undefined;
  readonly vkr0MvPercent: number | undefined;
  readonly vkr0LvPercent: number | undefined;
  readonly mag0Percent: number | undefined;
  readonly mag0Rx: number | undefined;
  readonly rnHvOhm: number | undefined;
  readonly xnHvOhm: number | undefined;
  readonly rnMvOhm: number | undefined;
  readonly xnMvOhm: number | undefined;
  readonly rnLvOhm: number | undefined;
  readonly xnLvOhm: number | undefined;
};
export type FixedPower = Common & {
  readonly bus: BusId;
  readonly pMw: number;
  readonly qMvar: number;
  readonly scaling: number;
  readonly phase: Phase | "unknown" | undefined;
  readonly profile: string | undefined;
  readonly mwhPerYear: number | undefined;
};
export type Load = FixedPower & {
  readonly id: LoadId;
  readonly constZPPercent: number;
  readonly constIPPercent: number;
  readonly constZQPercent: number;
  readonly constIQPercent: number;
};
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
  readonly maxFeedInPercent: number | undefined;
  readonly qCurve: "Q(V)" | "cosPhi(P)" | readonly QCurvePoint[] | undefined;
  readonly snMva: number | undefined;
  readonly k: number | undefined;
  readonly generatorType: "current_source" | "async" | "async_doubly_fed";
  readonly lrcPu: number | undefined;
  readonly maxIkKa: number | undefined;
  readonly kappa: number | undefined;
  readonly rx: number | undefined;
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
  readonly profile: string | undefined;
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
export type EarthingTransformer = Common & {
  readonly id: EarthingTransformerId;
  readonly bus: BusId;
  readonly x0Ohm: number;
  readonly r0Ohm: number;
  readonly rnOhm: number;
  readonly xnOhm: number;
};
export type Battery = Common & {
  readonly id: BatteryId;
  readonly bus: BusId;
  readonly capacityMwh: number;
  readonly snMva: number | undefined;
  readonly efficiencyPercent: number | undefined;
  readonly charging: string | undefined;
  readonly profile: string | undefined;
  readonly phase: Phase | "all" | "unknown" | undefined;
  readonly pMw: number | undefined;
  readonly qMvar: number;
  readonly k: number | undefined;
};
