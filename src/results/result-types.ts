import type {
  BatteryId, BusId, ExternalGridId, GeneratorId, LineId, LoadId, ShuntId, StaticGeneratorId, ThreeWindingTransformerId,
  TransformerId,
} from "../network/equipment.ts";

interface Identity<Id> {
  readonly id: Id;
  readonly name: string | undefined;
}

/** A value for each phase. Results only have these if anything in service is on a single phase. */
export interface Phases<T> {
  readonly L1: T;
  readonly L2: T;
  readonly L3: T;
}

export interface BusResult extends Identity<BusId> {
  /** False when this bus is cut off from every external grid. Its voltage is then 0. */
  readonly energised: boolean;
  /**
   * Voltage in per unit of the nominal voltage. If the phases differ, this is the part that turns motors, which is close to
   * their mean (positive sequence). Limits apply to each phase, so compare those with phases.
   */
  readonly vmPu: number;
  readonly vaDegree: number;
  /** Power drawn at this bus: loads, shunts and batteries that charge, minus generation. */
  readonly pMw: number;
  readonly qMvar: number;
  /** The voltage of each phase against the neutral, in per unit of the nominal one, such as of 230 V in a grid with 400 V. */
  readonly phases?: Phases<{ readonly vmPu: number; readonly vaDegree: number }>;
  /**
   * How uneven the phases are: the part of the voltage that turns motors backwards, in percent of vmPu (negative by positive
   * sequence). Europe's standard for voltage quality, EN 50160, allows 2%.
   */
  readonly unbalancePercent?: number;
}

export interface LineResult extends Identity<LineId> {
  /** Power entering the line at each end. */
  readonly pFromMw: number;
  readonly qFromMvar: number;
  readonly pToMw: number;
  readonly qToMvar: number;
  /** Power lost in the line. */
  readonly plMw: number;
  readonly qlMvar: number;
  /** Current at each end. If the phases differ, that of the busiest one. */
  readonly iFromKa: number;
  readonly iToKa: number;
  /**
   * Highest current as a share of the limit, also in the neutral, which can carry less if it is thinner. Undefined when the line
   * has no maxIKa.
   */
  readonly loadingPercent: number | undefined;
  /** The same for each phase. */
  readonly phases?: Phases<
    Pick<LineResult, "pFromMw" | "qFromMvar" | "pToMw" | "qToMvar" | "iFromKa" | "iToKa" | "loadingPercent">
  >;
  /** Current in the neutral, where it is higher. It brings back what the phases do not balance. */
  readonly neutralKa?: number;
}

export interface TransformerResult extends Identity<TransformerId> {
  /** Power entering the transformer on each side. */
  readonly pHvMw: number;
  readonly qHvMvar: number;
  readonly pLvMw: number;
  readonly qLvMvar: number;
  /** Power lost in the transformer. */
  readonly plMw: number;
  readonly qlMvar: number;
  /** Current on each side. If the phases differ, that of the busiest one. */
  readonly iHvKa: number;
  readonly iLvKa: number;
  /** Highest current as a share of the rated current. */
  readonly loadingPercent: number;
  /** Tap position that all of this is for. Only one with a controlSide can have moved. */
  readonly tapPos: number;
  /** The same for each phase. L1 on one side does not feed L1 on the other, if the transformer turns the phases. */
  readonly phases?: Phases<
    Pick<TransformerResult, "pHvMw" | "qHvMvar" | "pLvMw" | "qLvMvar" | "iHvKa" | "iLvKa" | "loadingPercent">
  >;
}

export interface ThreeWindingTransformerResult extends Identity<ThreeWindingTransformerId> {
  /** Power entering the transformer on each side. */
  readonly pHvMw: number;
  readonly qHvMvar: number;
  readonly pMvMw: number;
  readonly qMvMvar: number;
  readonly pLvMw: number;
  readonly qLvMvar: number;
  /** Power lost in the transformer. */
  readonly plMw: number;
  readonly qlMvar: number;
  readonly iHvKa: number;
  readonly iMvKa: number;
  readonly iLvKa: number;
  /** Current in each winding as a share of its rated current. */
  readonly loadingHvPercent: number;
  readonly loadingMvPercent: number;
  readonly loadingLvPercent: number;
  /** The highest of the three. */
  readonly loadingPercent: number;
  /** Tap position that all of this is for. Only one with a controlSide can have moved. */
  readonly tapPos: number;
  /** The same for each phase. */
  readonly phases?: Phases<Pick<
    ThreeWindingTransformerResult,
    | "pHvMw" | "qHvMvar" | "pMvMw" | "qMvMvar" | "pLvMw" | "qLvMvar" | "iHvKa" | "iMvKa" | "iLvKa" | "loadingHvPercent"
    | "loadingMvPercent" | "loadingLvPercent" | "loadingPercent"
  >>;
}

/** Power supplied by the wider grid. Negative means export. */
export interface ExternalGridResult extends Identity<ExternalGridId> {
  readonly pMw: number;
  readonly qMvar: number;
}

/** Power fed in by a generator. */
export interface GeneratorResult extends Identity<GeneratorId> {
  readonly pMw: number;
  readonly qMvar: number;
  /** The limit that keeps the generator from holding its voltage, if one does. */
  readonly limitedBy: "minQMvar" | "maxQMvar" | undefined;
}

/** Power fed in by a static generator. With a qCurve, its reactive power goes by the actual voltage or by its power. */
export interface StaticGeneratorResult extends Identity<StaticGeneratorId> {
  readonly pMw: number;
  readonly qMvar: number;
  /** How much more it could feed in without its limit. Only with maxFeedInPercent. */
  readonly heldBackMw?: number;
}

/** Power drawn by a load at the actual voltage. */
export interface LoadResult extends Identity<LoadId> {
  readonly pMw: number;
  readonly qMvar: number;
}

/** Power drawn by a battery. Negative while it feeds in. */
export interface BatteryResult extends Identity<BatteryId> {
  readonly pMw: number;
  readonly qMvar: number;
}

/** Power drawn by a shunt at the actual voltage. */
export interface ShuntResult extends Identity<ShuntId> {
  readonly pMw: number;
  readonly qMvar: number;
}

/** Active power across the whole network. Generation equals load, batteries, shunts and losses together. */
export interface Totals {
  readonly generationMw: number;
  readonly loadMw: number;
  /** Load at buses without supply. It is not part of loadMw. */
  readonly unsuppliedLoadMw: number;
  /** What all batteries together draw. Negative if they feed in more than that. Only if the grid has any. */
  readonly batteriesMw?: number;
  readonly shuntMw: number;
  readonly lossesMw: number;
}

interface Checked {
  /** Values and results that are unlikely in a real grid, each with the equipment and the probable cause. */
  readonly warnings: readonly string[];
}

export interface ConvergedPowerFlow extends Checked {
  readonly converged: true;
  readonly iterations: number;
  /** Largest power error left at any bus. */
  readonly maxMismatchMva: number;
  readonly buses: readonly BusResult[];
  readonly lines: readonly LineResult[];
  readonly transformers: readonly TransformerResult[];
  readonly threeWindingTransformers: readonly ThreeWindingTransformerResult[];
  readonly externalGrids: readonly ExternalGridResult[];
  readonly generators: readonly GeneratorResult[];
  readonly staticGenerators: readonly StaticGeneratorResult[];
  readonly loads: readonly LoadResult[];
  readonly shunts: readonly ShuntResult[];
  /** Only if the grid has any. */
  readonly batteries?: readonly BatteryResult[];
  readonly totals: Totals;
  /**
   * Usual values that stand in for what the grid does not say about its neutral, and the equipment that they are for. Only if
   * anything in service is on a single phase.
   */
  readonly assumptions?: readonly string[];
  /** Results of one item, by id or by name. */
  bus(ref: BusId | string): BusResult;
  line(ref: LineId | string): LineResult;
  transformer(ref: TransformerId | string): TransformerResult;
  threeWindingTransformer(ref: ThreeWindingTransformerId | string): ThreeWindingTransformerResult;
  externalGrid(ref: ExternalGridId | string): ExternalGridResult;
  generator(ref: GeneratorId | string): GeneratorResult;
  staticGenerator(ref: StaticGeneratorId | string): StaticGeneratorResult;
  load(ref: LoadId | string): LoadResult;
  shunt(ref: ShuntId | string): ShuntResult;
  battery(ref: BatteryId | string): BatteryResult;
}

export interface FailedPowerFlow extends Checked {
  readonly converged: false;
  /** What went wrong, and the probable cause. */
  readonly reason: string;
  /** How much of all loads and generation the grid can carry. 0 if there is no solution even without them. */
  readonly carriesPercent: number;
  readonly iterations: number;
  readonly maxMismatchMva: number;
}

export type PowerFlowResult = ConvergedPowerFlow | FailedPowerFlow;

/** What a short circuit connects: all three lines, two of them, two of them and earth, or one line and earth. */
export type Fault = "3ph" | "2ph" | "2ph-earth" | "1ph";

/** The currents of a short circuit at one place. */
export interface ShortCircuitCurrents {
  /** Current right after the fault, without the part that fades (Ik''). With two lines to earth, that of the line with more. */
  readonly ikssKa: number;
  /** Highest value at any moment, which the current reaches in its first peak (ip). */
  readonly ipKa: number;
  /** Steady current that would heat equipment just as much during tkS seconds (Ith). */
  readonly ithKa: number;
  /** What flows into the earth. Only for "2ph-earth", because with "1ph" all of the current does. */
  readonly ikEarthKa: number | undefined;
  /** The nominal voltage times the current right after the fault, times the root of 3. Only for three phases. */
  readonly skssMva: number | undefined;
  /** Impedance between the fault and all sources together. */
  readonly rkOhm: number;
  readonly xkOhm: number;
  /** The same for currents that return through the earth (zero sequence). Only for faults to earth. Infinite without a way. */
  readonly rk0Ohm: number | undefined;
  readonly xk0Ohm: number | undefined;
  /**
   * Only for faults to earth: true if no star point is earthed here, or only through a coil that makes up for the
   * capacitance of the lines. One line to earth is no short circuit then, and the grid can often stay in service.
   */
  readonly isUnearthed: boolean | undefined;
}

export interface ShortCircuitBusResult extends Identity<BusId>, ShortCircuitCurrents {
  /** False when no source can feed a fault at this bus. All currents are then 0, and the impedance is infinite. */
  readonly energised: boolean;
}

/** A fault at the far end of a line that is open only there, so that it still has voltage. */
export interface ShortCircuitOpenEndResult extends Identity<LineId>, ShortCircuitCurrents {
  /** The bus that the line would lead to. */
  readonly bus: BusId;
}

export interface ShortCircuitResult extends Checked {
  readonly fault: Fault;
  readonly case: "max" | "min";
  readonly tkS: number;
  readonly lvTolPercent: 6 | 10;
  readonly buses: readonly ShortCircuitBusResult[];
  /** Result of one bus, by id or by name. */
  bus(ref: BusId | string): ShortCircuitBusResult;
  /** Lines with one open end. The lowest current of a grid can be there. The highest is at a bus, as lines lower it. */
  readonly openEnds: readonly ShortCircuitOpenEndResult[];
  /** What has to be known about the grid for faults to earth at some buses, and is not. The currents there are NaN. */
  readonly missing: readonly string[];
  /** Usual values that stand in for what the grid does not say, and the equipment that they are for. */
  readonly assumptions: readonly string[];
}

/** What an engine returns. The warnings are added afterwards. */
export type EngineResult = Omit<ConvergedPowerFlow, "warnings"> | Omit<FailedPowerFlow, "warnings">;
