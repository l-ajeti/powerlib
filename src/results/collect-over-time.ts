import type { BusId, LineId, ThreeWindingTransformerId, TransformerId } from "../network/equipment.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import type { Calendar } from "../profiles/calendar.ts";
import type {
  BusOverTime, Energy, Extreme, HighestPower, LoadedOverTime, Period, TimeSeriesLimits,
} from "./time-series-types.ts";

export const ENERGIES = [
  "loadsMwh", "unsuppliedMwh", "staticGeneratorsMwh", "generatorsMwh", "fromExternalGridsMwh", "toExternalGridsMwh",
  "shuntsMwh", "lossesMwh",
] as const satisfies ReadonlyArray<keyof Energy>;

/** What the results need to know about one moment. The next one overwrites it. */
export interface MomentValues {
  /** Voltage of each bus in per unit. NaN without supply. */
  readonly vmPu: Float64Array;
  /** Lines, then transformers, then those with three windings. NaN where the limit is unknown. */
  readonly loadingPercent: Float64Array;
  readonly lossesMw: Float64Array;
  /** The power behind each of the ENERGIES. */
  readonly powerMw: Float64Array;
}

export function emptyMoment({ buses, lines, transformers, threeWindingTransformers }: Network): MomentValues {
  const loaded = lines.size + transformers.size + threeWindingTransformers.size;
  return {
    vmPu: new Float64Array(buses.size), loadingPercent: new Float64Array(loaded), lossesMw: new Float64Array(loaded),
    powerMw: new Float64Array(ENERGIES.length),
  };
}

/**
 * Two moments with the same power can differ by this share, because each one starts from the one before. Then the first
 * one counts as the peak.
 */
const SAME = 1e-7;
const isAbove = (value: number, highest: number): boolean => value > highest * (1 + SAME);
const isBelow = (value: number, lowest: number): boolean => value < lowest * (1 - SAME);

/** Finds the highest or lowest value, and where and when it came up. */
class Peak {
  value: number;
  step = -1;
  place = -1;
  constructor(start: number) {
    this.value = start;
  }
}

class PeriodSums {
  hours = 0;
  hoursOverloaded = 0;
  hoursBelow = 0;
  hoursAbove = 0;
  readonly loading = new Peak(-Infinity);
  readonly lowest = new Peak(Infinity);
  readonly highest = new Peak(-Infinity);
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
  readonly #lowest: Float64Array;
  readonly #lowestAt: Int32Array;
  readonly #highest: Float64Array;
  readonly #highestAt: Int32Array;
  readonly #hoursBelow: Float64Array;
  readonly #hoursAbove: Float64Array;
  // For each line and transformer:
  readonly #loading: Float64Array;
  readonly #loadingAt: Int32Array;
  readonly #hoursOverloaded: Float64Array;
  readonly #losses: Float64Array;

  constructor(network: Network, limits: TimeSeriesLimits, calendar: Calendar) {
    this.#network = network;
    this.#limits = limits;
    this.#calendar = calendar;
    const { buses, lines, transformers, threeWindingTransformers } = network;
    this.#isLimited = Uint8Array.from([
      ...Array.from(lines, (line) => line.inService && hasLimit(line, buses.get(line.fromBus).vnKv)),
      ...Array.from([...transformers, ...threeWindingTransformers], (item) => item.inService && hasLimit(item)),
    ], Number);
    const [ofBuses, ofLoaded] = [buses.size, this.#isLimited.length].map((size) => () => new Float64Array(size));
    this.#lowest = ofBuses().fill(Infinity);
    this.#lowestAt = new Int32Array(buses.size).fill(-1);
    this.#highest = ofBuses().fill(-Infinity);
    this.#highestAt = new Int32Array(buses.size).fill(-1);
    this.#hoursBelow = ofBuses();
    this.#hoursAbove = ofBuses();
    this.#loading = ofLoaded().fill(-Infinity);
    this.#loadingAt = new Int32Array(this.#isLimited.length).fill(-1);
    this.#hoursOverloaded = ofLoaded();
    this.#losses = ofLoaded();
  }

  /** The moment stands for this many hours. */
  add(step: number, hours: number, { vmPu, loadingPercent, lossesMw, powerMw }: MomentValues): void {
    const { loadingPercent: highestLoading, vmLowerPu, vmUpperPu } = this.#limits;
    const [lowest, highest, loading] = [new Peak(Infinity), new Peak(-Infinity), new Peak(-Infinity)];
    // Comparing with NaN is always false, so buses without supply and lines without a limit take no part.
    for (let bus = 0; bus < vmPu.length; bus++) {
      const vm = vmPu[bus];
      if (isBelow(vm, this.#lowest[bus])) [this.#lowest[bus], this.#lowestAt[bus]] = [vm, step];
      if (isAbove(vm, this.#highest[bus])) [this.#highest[bus], this.#highestAt[bus]] = [vm, step];
      if (vm < vmLowerPu) this.#hoursBelow[bus] += hours;
      if (vm > vmUpperPu) this.#hoursAbove[bus] += hours;
      if (vm < lowest.value) [lowest.value, lowest.place] = [vm, bus];
      if (vm > highest.value) [highest.value, highest.place] = [vm, bus];
    }
    for (let i = 0; i < loadingPercent.length; i++) {
      const percent = loadingPercent[i];
      this.#losses[i] += lossesMw[i] * hours;
      if (isAbove(percent, this.#loading[i])) [this.#loading[i], this.#loadingAt[i]] = [percent, step];
      if (percent > highestLoading) this.#hoursOverloaded[i] += hours;
      if (percent > loading.value && this.#isLimited[i] === 1) [loading.value, loading.place] = [percent, i];
    }
    for (const sums of [this.#all, this.#monthOf(step)]) {
      if (sums === undefined) continue;
      sums.hours += hours;
      if (loading.value > highestLoading) sums.hoursOverloaded += hours;
      if (lowest.value < vmLowerPu) sums.hoursBelow += hours;
      if (highest.value > vmUpperPu) sums.hoursAbove += hours;
      if (isAbove(loading.value, sums.loading.value)) Object.assign(sums.loading, loading, { step });
      if (isBelow(lowest.value, sums.lowest.value)) Object.assign(sums.lowest, lowest, { step });
      if (isAbove(highest.value, sums.highest.value)) Object.assign(sums.highest, highest, { step });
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
      id, name, lowest: this.#extreme(this.#lowest[id], this.#lowestAt[id]),
      highest: this.#extreme(this.#highest[id], this.#highestAt[id]),
      hoursBelow: this.#hoursBelow[id], hoursAbove: this.#hoursAbove[id],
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

  #extreme(value: number, step: number): Extreme | undefined {
    return step < 0 ? undefined : { value, time: this.#calendar.timeAt(step), step };
  }

  #loadedAt<Id extends number>({ id, name }: { id: Id; name: string | undefined }, first: number): LoadedOverTime<Id> {
    const i = first + id;
    const highest = this.#extreme(this.#loading[i], this.#loadingAt[i]);
    return { id, name, highest, hoursOverloaded: this.#hoursOverloaded[i], lossesMwh: this.#losses[i] };
  }

  #periodOf({ hours, hoursOverloaded, hoursBelow, hoursAbove, loading, lowest, highest, energy, power }: PeriodSums): Period {
    const { lines, transformers } = this.#network;
    const voltage = ({ value, step, place }: Peak): Period["lowestVoltage"] => {
      const extreme = this.#extreme(value, step);
      return extreme && { ...extreme, id: place as BusId };
    };
    const top = this.#extreme(loading.value, loading.step);
    const [list, first] = loading.place < lines.size
      ? ["lines", 0] as const
      : loading.place < lines.size + transformers.size
        ? ["transformers", lines.size] as const
        : ["threeWindingTransformers", lines.size + transformers.size] as const;
    return {
      hours, hoursOverloaded, hoursBelow, hoursAbove,
      highestLoading: top && { ...top, list, id: loading.place - first },
      lowestVoltage: voltage(lowest), highestVoltage: voltage(highest),
      energy: Object.fromEntries(ENERGIES.map((name, i) => [name, energy[i]])) as Record<(typeof ENERGIES)[number], number>,
      highestPower: Object.fromEntries(
        ENERGIES.map((name, i) => [name.slice(0, -1), this.#extreme(power[i].value, power[i].step)]),
      ) as HighestPower,
    };
  }
}
