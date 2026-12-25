import type {
  BusId, ExternalGridId, GeneratorId, LineId, ShuntId, TransformerId,
} from "../network/equipment.ts";

interface Identity<Id> {
  readonly id: Id;
  readonly name: string | undefined;
}

export interface BusResult extends Identity<BusId> {
  /** False when no external grid can reach this bus. Its voltage is then 0. */
  readonly energised: boolean;
  /** Voltage in per unit of the nominal voltage. */
  readonly vmPu: number;
  readonly vaDegree: number;
  /** Power drawn at this bus: loads and shunts minus generation. */
  readonly pMw: number;
  readonly qMvar: number;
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
  readonly iFromKa: number;
  readonly iToKa: number;
  /** Highest current as a share of the limit. Undefined when the line has no maxIKa. */
  readonly loadingPercent: number | undefined;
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
  readonly iHvKa: number;
  readonly iLvKa: number;
  /** Highest current as a share of the rated current. */
  readonly loadingPercent: number;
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
}

/** Power drawn by a shunt at the actual voltage. */
export interface ShuntResult extends Identity<ShuntId> {
  readonly pMw: number;
  readonly qMvar: number;
}

/** Active power across the whole network. Generation equals load, shunts and losses together. */
export interface Totals {
  readonly generationMw: number;
  readonly loadMw: number;
  readonly shuntMw: number;
  readonly lossesMw: number;
}

export interface ConvergedPowerFlow {
  readonly converged: true;
  readonly iterations: number;
  /** Largest power error left at any bus. */
  readonly maxMismatchMva: number;
  readonly buses: readonly BusResult[];
  readonly lines: readonly LineResult[];
  readonly transformers: readonly TransformerResult[];
  readonly externalGrids: readonly ExternalGridResult[];
  readonly generators: readonly GeneratorResult[];
  readonly shunts: readonly ShuntResult[];
  readonly totals: Totals;
  /** Results of one item, by id or by name. */
  bus(ref: BusId | string): BusResult;
  line(ref: LineId | string): LineResult;
  transformer(ref: TransformerId | string): TransformerResult;
  externalGrid(ref: ExternalGridId | string): ExternalGridResult;
  generator(ref: GeneratorId | string): GeneratorResult;
  shunt(ref: ShuntId | string): ShuntResult;
}

export interface FailedPowerFlow {
  readonly converged: false;
  readonly code: "max-iterations" | "diverged" | "singular";
  /** What went wrong, in a sentence. */
  readonly reason: string;
  readonly iterations: number;
  readonly maxMismatchMva: number;
}

export type PowerFlowResult = ConvergedPowerFlow | FailedPowerFlow;
