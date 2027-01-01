import type { BusId, LineId, Phase } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { TimeSeriesLimits } from "./time-series-types.ts";

/** The lowest or highest value in the whole grid, and where it comes up. */
export interface WorstValue<Id extends number = number> {
  readonly value: number;
  readonly id: Id;
  /** Which phase has it, unless all of them do. In a line, it can also be the neutral. */
  readonly phase?: Phase | "neutral";
  /** Over time, when it comes up first. */
  readonly time?: string;
  readonly step?: number;
}

/** What is worst in the whole grid, at one moment or over the whole time. */
export interface WorstValues {
  /** False if there is no solution, at one moment at least. Everything else is undefined then. */
  readonly converged: boolean;
  /** Voltages in per unit. */
  readonly lowestVoltage: WorstValue<BusId> | undefined;
  readonly highestVoltage: WorstValue<BusId> | undefined;
  /** Loading in percent. Lines and transformers whose limit is unknown or only a placeholder do not count. */
  readonly busiestLine: WorstValue<LineId> | undefined;
  readonly busiestTransformer: (WorstValue & { readonly list: "transformers" | "threeWindingTransformers" }) | undefined;
  /** How uneven the phases are in percent, as in unbalancePercent of a bus. */
  readonly highestUnbalance: WorstValue<BusId> | undefined;
}

/** What happens if all unknown phases are like this. */
export interface Arrangement extends WorstValues {
  /** The grid with these phases, for runPowerFlow, runTimeSeries or anything else. */
  readonly network: Network;
}

/** What unknown phases can lead to. Equipment whose phase is known keeps it everywhere here. */
export interface UnknownPhasesResult {
  /** The grid as it was given. */
  readonly network: Network;
  readonly limits: TimeSeriesLimits;
  /**
   * The grid with phases by chance, again and again. Each phase only depends on the name of the equipment and on the number
   * of the draw. So two variants of a grid can be compared draw by draw.
   */
  readonly draws: readonly Arrangement[];
  /** The draw in the middle of all. */
  readonly typical: Arrangement;
  /** 95 of 100 draws are no worse than this. Each value is for itself, so they can come from different draws. */
  readonly in95Of100: WorstValues;
  /** The worst of all draws, also for each value on its own. */
  readonly worst: WorstValues;
  /** With the phases in turn: along each street, the next one always goes where there is the least so far. */
  readonly inTurn: Arrangement;
  /**
   * With all loads on the same phase, and all generation on the same one too, be it that of the loads or another. Each value
   * is the worst that this can lead to, and hardly anything else is worse.
   */
  readonly allOnOne: WorstValues;
  /** With everything spread evenly over all three phases. */
  readonly evenly: Arrangement;
  /** How many draws have a voltage below vmLowerPu, and above vmUpperPu. */
  readonly drawsBelow: number;
  readonly drawsAbove: number;
  /** How many have a line or transformer with more than loadingPercent. */
  readonly drawsOverloaded: number;
  /** How many have a bus with more than unbalancePercent. */
  readonly drawsUnbalanced: number;
  /** How many have no solution. None of the others counts them, but they are the worst draws of all. */
  readonly drawsWithoutSolution: number;
  /** As in the results of runPowerFlow or runTimeSeries, for the typical draw. */
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
  /** The same with only the first draws, at least one. That way, it compares with another grid that has fewer. */
  firstDraws(most: number): UnknownPhasesResult;
}
