import type {
  BatteryId, BusId, LineId, Phase, StaticGeneratorId, ThreeWindingTransformerId, TransformerId,
} from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { PowerFlowResult } from "./result-types.ts";

/** Limits for counting hours. If anything is on a single phase, they apply to each phase, and to the neutral of each line. */
export interface TimeSeriesLimits {
  readonly loadingPercent: number;
  readonly vmLowerPu: number;
  readonly vmUpperPu: number;
  /** How uneven the phases may be, as in unbalancePercent of a bus. */
  readonly unbalancePercent: number;
}

/** A highest or lowest value, and when it came up first. */
export interface Extreme {
  readonly value: number;
  /** Start of the step, such as "2025-07-09 12:00". */
  readonly time: string;
  readonly step: number;
  /** Where it came up, if it is not the same on all three phases. The highest loading of a line can also be in its neutral. */
  readonly phase?: Phase | "neutral";
}

export interface BusOverTime {
  readonly id: BusId;
  readonly name: string | undefined;
  /** Voltages in per unit. Undefined for a bus that never has any. */
  readonly lowest: Extreme | undefined;
  readonly highest: Extreme | undefined;
  /** Hours with a voltage below vmLowerPu, and above vmUpperPu. */
  readonly hoursBelow: number;
  readonly hoursAbove: number;
  /** How uneven the phases get, in percent. Undefined if nothing is on a single phase. */
  readonly highestUnbalance: Extreme | undefined;
  /** Hours with more than unbalancePercent. */
  readonly hoursUnbalanced: number;
}

export interface LoadedOverTime<Id> {
  readonly id: Id;
  readonly name: string | undefined;
  /** Highest loading in percent. Undefined when nobody knows how much a line can carry. */
  readonly highest: Extreme | undefined;
  /** Hours with more than the limit. */
  readonly hoursOverloaded: number;
  readonly lossesMwh: number;
}

export interface BatteryOverTime {
  readonly id: BatteryId;
  readonly name: string | undefined;
  /** What it takes in, and what it gives back. Some of it gets lost in between. */
  readonly chargedMwh: number;
  readonly dischargedMwh: number;
  /** On how many days it gets full. Undefined if it follows values of its own, because nobody knows what it holds then. */
  readonly daysFull: number | undefined;
  /** Since when it is full at this time. Undefined if it is not full then, or if it follows values of its own. */
  fullSince(time: string | number): Pick<Extreme, "time" | "step"> | undefined;
  /** What it holds at this time in MWh. Undefined if it follows values of its own. */
  contentAt(time: string | number): number | undefined;
}

/** What the limit of a static generator, its maxFeedInPercent, holds back. */
export interface HeldBack {
  readonly id: StaticGeneratorId;
  readonly name: string | undefined;
  /** Energy that it loses, all that it could make without the limit, and the first as a share of the second. */
  readonly mwh: number;
  readonly couldMwh: number;
  readonly percent: number;
  /** For how long it is held back. */
  readonly hours: number;
  /**
   * What the limit is a share of: pMw, or what stands in for it if the energy or the values say how large it is. Undefined if
   * there is only the energy, and no values. Then, the limit holds nothing back.
   */
  readonly sizeMw: number | undefined;
  /**
   * The most that would reach the grid from its bus without the limit, in percent of that size. Several with a limit there count
   * together. Undefined without a size, or without supply.
   */
  readonly highestPercent: number | undefined;
}

/** What all limits together would hold back if each roof faced one way, and did not follow the mean of several. */
export interface HeldBackByDirection {
  /** The profile with that mean, such as "solar". */
  readonly insteadOf: string;
  /** If all of them faced the same way, for each way, such as "south" with the profile "solar south". */
  readonly directions: ReadonlyArray<{ readonly facing: string; readonly profile: string; readonly mwh: number; readonly percent: number }>;
  /**
   * If the same number of them faced each way. With more than 300 different homes with batteries, that would take too long. Then
   * this is undefined, and directions only has the sunniest one.
   */
  readonly evenly: { readonly mwh: number; readonly percent: number } | undefined;
}

/** What homes do with their own solar power. */
export interface OwnUse {
  /** How many homes this is about. */
  readonly homes: number;
  /** What their static generators make, and how much of that they use themselves, at once or from a battery. */
  readonly solarMwh: number;
  readonly usedMwh: number;
  readonly percent: number;
}

/** Energy in MWh. What generators, external grids and batteries feed in equals all the rest. */
export interface Energy {
  readonly loadsMwh: number;
  /** What loads at buses without supply would have drawn. It is not part of loadsMwh. */
  readonly unsuppliedMwh: number;
  readonly staticGeneratorsMwh: number;
  readonly generatorsMwh: number;
  readonly fromExternalGridsMwh: number;
  readonly toExternalGridsMwh: number;
  readonly shuntsMwh: number;
  readonly lossesMwh: number;
  /** What batteries take in, and what they give back. Only if the grid has any. */
  readonly toBatteriesMwh?: number;
  readonly fromBatteriesMwh?: number;
  /** What static generators could feed in beyond staticGeneratorsMwh, if they had no limits. Only if some of them have one. */
  readonly heldBackMwh?: number;
}

/** The highest power behind each energy in MW, such as highestPower.loadsMw. Undefined if there never is any. */
export type HighestPower = {
  readonly [Field in keyof Energy as Field extends `${infer Name}Mwh` ? `${Name}Mw` : never]: Extreme | undefined;
};

/** Steps one after the other for which some values are missing. */
export interface Gap {
  /** Start of the first step and of the last one. */
  readonly from: string;
  readonly to: string;
  /** Names of the values that are missing in some or all of them. */
  readonly names: readonly string[];
}

/** A month, or all of the time that was calculated. */
export interface Period {
  /** Hours with a result. */
  readonly hours: number;
  /** The highest loading of any line or transformer in percent. Those whose limit is only a placeholder do not count. */
  readonly highestLoading:
    | (Extreme & { readonly list: "lines" | "transformers" | "threeWindingTransformers"; readonly id: number })
    | undefined;
  /** Hours in which at least one of them has more than the limit. */
  readonly hoursOverloaded: number;
  readonly lowestVoltage: (Extreme & { readonly id: BusId }) | undefined;
  readonly highestVoltage: (Extreme & { readonly id: BusId }) | undefined;
  /** Hours in which at least one bus has a voltage below vmLowerPu, and above vmUpperPu. */
  readonly hoursBelow: number;
  readonly hoursAbove: number;
  /** How uneven the phases of any bus get, in percent. Undefined if nothing is on a single phase. */
  readonly highestUnbalance: (Extreme & { readonly id: BusId }) | undefined;
  /** Hours in which at least one bus has more than unbalancePercent. */
  readonly hoursUnbalanced: number;
  readonly energy: Energy;
  readonly highestPower: HighestPower;
}

export interface TimeSeriesResult extends Period {
  readonly network: Network;
  readonly limits: TimeSeriesLimits;
  /** Start of the first step and of the last one. */
  readonly from: string;
  readonly to: string;
  readonly stepMinutes: number;
  /** How many steps this time has, and how many of them were calculated. */
  readonly steps: number;
  readonly calculated: number;
  /** At the end, only one step in this many was calculated. It also stands for the ones after it. */
  readonly every: number;
  /** Hours for which some of the values are missing. They count nowhere else. */
  readonly hoursWithoutValues: number;
  /** When that is, and which values are missing then. */
  readonly gaps: readonly Gap[];
  readonly hoursWithoutSolution: number;
  /** The first step without a solution. */
  readonly firstFailure: { readonly step: number; readonly time: string; readonly reason: string } | undefined;
  readonly buses: readonly BusOverTime[];
  readonly lines: ReadonlyArray<LoadedOverTime<LineId>>;
  readonly transformers: ReadonlyArray<LoadedOverTime<TransformerId>>;
  readonly threeWindingTransformers: ReadonlyArray<LoadedOverTime<ThreeWindingTransformerId>>;
  /** Only if the grid has any. */
  readonly batteries?: readonly BatteryOverTime[];
  /** What limits on the feed-in hold back, for each static generator in service that has one. Only if there are any. */
  readonly heldBack?: readonly HeldBack[];
  /** Each month on its own, if the values have dates or cover a whole year. */
  readonly months: ReadonlyArray<Period & { readonly month: string }>;
  /** Values and results that are unlikely in a real grid, each with the equipment and the probable cause. */
  readonly warnings: readonly string[];
  /**
   * How the values were read, and what stays constant because there are none for it. If anything is on a single phase, also the
   * usual values that stand in for what the grid does not say about its neutral.
   */
  readonly assumptions: readonly string[];
  /** Results of one item, by id or by name. */
  bus(ref: BusId | string): BusOverTime;
  line(ref: LineId | string): LoadedOverTime<LineId>;
  transformer(ref: TransformerId | string): LoadedOverTime<TransformerId>;
  threeWindingTransformer(ref: ThreeWindingTransformerId | string): LoadedOverTime<ThreeWindingTransformerId>;
  battery(ref: BatteryId | string): BatteryOverTime;
  /**
   * How much of their solar power homes use themselves. A home is all that is at a bus with both a load and a static generator.
   * Default: all of them. Undefined if there is no solar power at a home.
   */
  ownUse(buses?: ReadonlyArray<BusId | string>): OwnUse | undefined;
  /**
   * What limits on the feed-in would hold back in total if each roof faced one way, where they follow "solar". That is the mean of
   * several directions. It hides that some roofs are above their limit while others are not. Undefined if none of those with a
   * limit follows it.
   */
  heldBackByDirection(): HeldBackByDirection | undefined;
  /** The grid as it was at one moment, with the power of everything and the positions of all taps. */
  networkAt(time: string | number): Network;
  /** All results of one moment, with the same options. */
  resultAt(time: string | number): PowerFlowResult;
}

/** One step of a time series. */
export interface Moment {
  readonly step: number;
  /** Such as "2025-07-09 12:00". */
  readonly time: string;
  /** Everything about this moment, without the checks. It has to be read before the next moment begins. */
  readonly result: PowerFlowResult;
}
