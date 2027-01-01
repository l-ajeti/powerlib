import { hasPhases, PHASES } from "../model/phases.ts";
import type { BusId, LineId, ThreeWindingTransformerId, TransformerId } from "../network/equipment.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import type { Calendar } from "../profiles/calendar.ts";
import type {
  BusOverTime, Energy, Extreme, HighestPower, LoadedOverTime, Period, TimeSeriesLimits,
} from "./time-series-types.ts";

export const ENERGIES = [
  "loadsMwh", "unsuppliedMwh", "staticGeneratorsMwh", "generatorsMwh", "fromExternalGridsMwh", "toExternalGridsMwh",
  "shuntsMwh", "lossesMwh", "toBatteriesMwh", "fromBatteriesMwh", "heldBackMwh",
] as const satisfies ReadonlyArray<keyof Energy>;

/** What a value can be for: all phases alike, one of them, or the neutral. Arrays have the number of one of these. */
export const CONDUCTORS = [undefined, ...PHASES, "neutral"] as const;
export const ALL_ALIKE = 0;
export const FIRST_PHASE = 1;

/** What the results need to know about one moment. The next one overwrites it. */
export interface MomentValues {
  /** Voltage of each bus in per unit: that of its lowest phase, and that of its highest one. NaN without supply. */
  readonly lowestPu: Float64Array;
  readonly highestPu: Float64Array;
  /** The number of that phase among the CONDUCTORS. */
  readonly lowestOn: Uint8Array;
  readonly highestOn: Uint8Array;
  /** How uneven the phases of each bus are. Empty if nothing is on a single phase. */
  readonly unbalancePercent: Float64Array;
  /** Lines, then transformers, then those with three windings. NaN where the limit is unknown. */
  readonly loadingPercent: Float64Array;
  /** The number of the conductor with that loading. */
  readonly busiestOn: Uint8Array;
  readonly lossesMw: Float64Array;
  /** The power behind each of the ENERGIES. */
  readonly powerMw: Float64Array;
}

export function emptyMoment(network: Network): MomentValues {
  const { buses, lines, transformers, threeWindingTransformers } = network;
  const loaded = lines.size + transformers.size + threeWindingTransformers.size;
  const isPerPhase = hasPhases(network);
  const lowestPu = new Float64Array(buses.size);
  return {
    lowestPu, highestPu: isPerPhase ? new Float64Array(buses.size) : lowestPu,
    lowestOn: new Uint8Array(buses.size), highestOn: new Uint8Array(buses.size),
    unbalancePercent: new Float64Array(isPerPhase ? buses.size : 0),
    loadingPercent: new Float64Array(loaded), busiestOn: new Uint8Array(loaded), lossesMw: new Float64Array(loaded),
    powerMw: new Float64Array(ENERGIES.length),
  };
}

/**
 * Two moments with the same power can differ by this share, because each one starts from the one before. Then the first
 * one counts as the peak.
 */
const SAME = 1e-7;
export const isAbove = (value: number, highest: number): boolean => value > highest * (1 + SAME);
export const isBelow = (value: number, lowest: number): boolean => value < lowest * (1 - SAME);

/** Whether each line, transformer and transformer with three windings is in service and has a real limit. */
export function limitedIn({ buses, lines, transformers, threeWindingTransformers }: Network): Uint8Array {
  return Uint8Array.from([
    ...Array.from(lines, (line) => line.inService && hasLimit(line, buses.get(line.fromBus).vnKv)),
    ...Array.from([...transformers, ...threeWindingTransformers], (item) => item.inService && hasLimit(item)),
  ], Number);
}

/** The highest or lowest value of one or all items, and when and where it came up. */
class Peak {
  value: number;
  step = -1;
  /** The item, and the number of the conductor. */
  index = -1;
  on = ALL_ALIKE;
  constructor(start: number) {
    this.value = start;
  }
}

/** The same for each of many items. */
class Peaks {
  readonly value: Float64Array;
  readonly step: Int32Array;
  readonly on: Uint8Array;
  constructor(size: number, start: number) {
    this.value = new Float64Array(size).fill(start);
    this.step = new Int32Array(size).fill(-1);
    this.on = new Uint8Array(size);
  }
  set(index: number, value: number, step: number, on: number): void {
    this.value[index] = value;
    this.step[index] = step;
    this.on[index] = on;
  }
  at(index: number): Pick<Peak, "value" | "step" | "on"> {
    return { value: this.value[index], step: this.step[index], on: this.on[index] };
  }
}

class PeriodSums {
  hours = 0;
  hoursOverloaded = 0;
  hoursBelow = 0;
  hoursAbove = 0;
  hoursUnbalanced = 0;
  readonly loading = new Peak(-Infinity);
  readonly lowest = new Peak(Infinity);
  readonly highest = new Peak(-Infinity);
  readonly unbalance = new Peak(-Infinity);
  readonly energy = new Float64Array(ENERGIES.length);
  readonly power = ENERGIES.map(() => new Peak(0));
}

/** Collects peaks, hours and energy from one moment after the other. */
export class Collector {
  readonly #network: Network;
  readonly #limits: TimeSeriesLimits;
  readonly #calendar: Calendar;
  readonly #all = new PeriodSums();
  readonly #months = new Map<string, PeriodSums>();
  /** Whether each line or transformer has a real limit. */
  readonly #isLimited: Uint8Array;
  // For each bus:
  readonly #lowest: Peaks;
  readonly #highest: Peaks;
  readonly #unbalance: Peaks;
  readonly #hoursBelow: Float64Array;
  readonly #hoursAbove: Float64Array;
  readonly #hoursUnbalanced: Float64Array;
  // For each line and transformer:
  readonly #loading: Peaks;
  readonly #hoursOverloaded: Float64Array;
  readonly #losses: Float64Array;

  constructor(network: Network, limits: TimeSeriesLimits, calendar: Calendar) {
    this.#network = network;
    this.#limits = limits;
    this.#calendar = calendar;
    const { buses } = network;
    this.#isLimited = limitedIn(network);
    const [ofBuses, ofLoaded] = [buses.size, this.#isLimited.length].map((size) => () => new Float64Array(size));
    this.#lowest = new Peaks(buses.size, Infinity);
    this.#highest = new Peaks(buses.size, -Infinity);
    this.#unbalance = new Peaks(buses.size, -Infinity);
    this.#hoursBelow = ofBuses();
    this.#hoursAbove = ofBuses();
    this.#hoursUnbalanced = ofBuses();
    this.#loading = new Peaks(this.#isLimited.length, -Infinity);
    this.#hoursOverloaded = ofLoaded();
    this.#losses = ofLoaded();
  }

  /** The moment stands for this many hours. */
  add(step: number, hours: number, moment: MomentValues): void {
    const { lowestPu, highestPu, lowestOn, highestOn, unbalancePercent, loadingPercent, busiestOn, lossesMw, powerMw } = moment;
    const { loadingPercent: highestLoading, vmLowerPu, vmUpperPu, unbalancePercent: mostUneven } = this.#limits;
    const [lowest, highest, loading, unbalance] = [new Peak(Infinity), new Peak(-Infinity), new Peak(-Infinity), new Peak(-Infinity)];
    // Comparing with NaN is always false, so buses without supply and lines without a limit take no part.
    for (let bus = 0; bus < lowestPu.length; bus++) {
      const low = lowestPu[bus];
      const high = highestPu[bus];
      if (isBelow(low, this.#lowest.value[bus])) this.#lowest.set(bus, low, step, lowestOn[bus]);
      if (isAbove(high, this.#highest.value[bus])) this.#highest.set(bus, high, step, highestOn[bus]);
      if (low < vmLowerPu) this.#hoursBelow[bus] += hours;
      if (high > vmUpperPu) this.#hoursAbove[bus] += hours;
      if (low < lowest.value) [lowest.value, lowest.index] = [low, bus];
      if (high > highest.value) [highest.value, highest.index] = [high, bus];
    }
    for (let bus = 0; bus < unbalancePercent.length; bus++) {
      const percent = unbalancePercent[bus];
      if (isAbove(percent, this.#unbalance.value[bus])) this.#unbalance.set(bus, percent, step, ALL_ALIKE);
      if (percent > mostUneven) this.#hoursUnbalanced[bus] += hours;
      if (percent > unbalance.value) [unbalance.value, unbalance.index] = [percent, bus];
    }
    for (let i = 0; i < loadingPercent.length; i++) {
      const percent = loadingPercent[i];
      this.#losses[i] += lossesMw[i] * hours;
      if (isAbove(percent, this.#loading.value[i])) this.#loading.set(i, percent, step, busiestOn[i]);
      if (percent > highestLoading) this.#hoursOverloaded[i] += hours;
      if (percent > loading.value && this.#isLimited[i] === 1) [loading.value, loading.index] = [percent, i];
    }
    for (const [peak, conductors] of [[lowest, lowestOn], [highest, highestOn], [loading, busiestOn]] as const) {
      if (peak.index >= 0) peak.on = conductors[peak.index];
    }
    for (const sums of [this.#all, this.#monthOf(step)]) {
      if (sums === undefined) continue;
      sums.hours += hours;
      if (loading.value > highestLoading) sums.hoursOverloaded += hours;
      if (lowest.value < vmLowerPu) sums.hoursBelow += hours;
      if (highest.value > vmUpperPu) sums.hoursAbove += hours;
      if (unbalance.value > mostUneven) sums.hoursUnbalanced += hours;
      if (isAbove(loading.value, sums.loading.value)) Object.assign(sums.loading, loading, { step });
      if (isBelow(lowest.value, sums.lowest.value)) Object.assign(sums.lowest, lowest, { step });
      if (isAbove(highest.value, sums.highest.value)) Object.assign(sums.highest, highest, { step });
      if (isAbove(unbalance.value, sums.unbalance.value)) Object.assign(sums.unbalance, unbalance, { step });
      for (let i = 0; i < powerMw.length; i++) {
        sums.energy[i] += powerMw[i] * hours;
        if (isAbove(powerMw[i], sums.power[i].value)) Object.assign(sums.power[i], { value: powerMw[i], step });
      }
    }
  }

  get all(): Period {
    return this.#periodOf(this.#all);
  }

  get months(): Array<Period & { month: string }> {
    return Array.from(this.#months, ([month, sums]) => ({ month, ...this.#periodOf(sums) }));
  }

  get buses(): BusOverTime[] {
    return Array.from(this.#network.buses, ({ id, name }) => ({
      id, name, lowest: this.#extreme(this.#lowest.at(id)), highest: this.#extreme(this.#highest.at(id)),
      hoursBelow: this.#hoursBelow[id], hoursAbove: this.#hoursAbove[id],
      highestUnbalance: this.#extreme(this.#unbalance.at(id)), hoursUnbalanced: this.#hoursUnbalanced[id],
    }));
  }

  get lines(): Array<LoadedOverTime<LineId>> {
    return Array.from(this.#network.lines, (line) => this.#loadedAt(line, 0));
  }

  get transformers(): Array<LoadedOverTime<TransformerId>> {
    return Array.from(this.#network.transformers, (item) => this.#loadedAt(item, this.#network.lines.size));
  }

  get threeWindingTransformers(): Array<LoadedOverTime<ThreeWindingTransformerId>> {
    const { lines, transformers, threeWindingTransformers } = this.#network;
    return Array.from(threeWindingTransformers, (item) => this.#loadedAt(item, lines.size + transformers.size));
  }

  #monthOf(step: number): PeriodSums | undefined {
    const month = this.#calendar.monthAt(step);
    if (month === undefined) return undefined;
    if (!this.#months.has(month)) this.#months.set(month, new PeriodSums());
    return this.#months.get(month);
  }

  #extreme({ value, step, on }: Pick<Peak, "value" | "step" | "on">): Extreme | undefined {
    const phase = CONDUCTORS[on];
    return step < 0 ? undefined : { value, time: this.#calendar.timeAt(step), step, ...(phase && { phase }) };
  }

  #loadedAt<Id extends number>({ id, name }: { id: Id; name: string | undefined }, first: number): LoadedOverTime<Id> {
    const i = first + id;
    const highest = this.#extreme(this.#loading.at(i));
    return { id, name, highest, hoursOverloaded: this.#hoursOverloaded[i], lossesMwh: this.#losses[i] };
  }

  #periodOf({ loading, lowest, highest, unbalance, energy, power, ...hours }: PeriodSums): Period {
    const { lines, transformers, batteries, staticGenerators } = this.#network;
    const atBus = (peak: Peak): Period["lowestVoltage"] => {
      const extreme = this.#extreme(peak);
      return extreme && { ...extreme, id: peak.index as BusId };
    };
    const top = this.#extreme(loading);
    const [list, first] = loading.index < lines.size
      ? ["lines", 0] as const
      : loading.index < lines.size + transformers.size
        ? ["transformers", lines.size] as const
        : ["threeWindingTransformers", lines.size + transformers.size] as const;
    const hasLimits = [...staticGenerators].some(({ maxFeedInPercent }) => maxFeedInPercent !== undefined);
    const energies = [...ENERGIES.entries()].filter(([, name]) => {
      return name === "heldBackMwh" ? hasLimits : batteries.size > 0 || !name.includes("Batteries");
    });
    return {
      ...hours, highestLoading: top && { ...top, list, id: loading.index - first },
      lowestVoltage: atBus(lowest), highestVoltage: atBus(highest), highestUnbalance: atBus(unbalance),
      energy: Object.fromEntries(energies.map(([i, name]) => [name, energy[i]])) as Record<(typeof ENERGIES)[number], number>,
      highestPower: Object.fromEntries(energies.map(([i, name]) => [name.slice(0, -1), this.#extreme(power[i])])) as HighestPower,
    };
  }
}
