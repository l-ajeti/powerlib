import type { GridModel } from "../model/grid-model.ts";
import { type Sequences, SINE } from "../model/phases.ts";

/** A model in which each phase has nodes of its own. */
export type PhaseModel = GridModel & { readonly sequences: Sequences };
export const isPhaseModel = (model: GridModel): model is PhaseModel => model.sequences !== undefined;

/** The end of a branch: 0 for from, 1 for to. */
export type End = 0 | 1;

/**
 * Works out the currents of each phase from its voltages. It splits them into the three sets that Sequences explains,
 * because each set meets its own impedance in lines and transformers.
 */
export class PhaseFlows {
  /** Six numbers for each place: the real and imaginary part of the voltage of the third, the first and the second set. */
  readonly voltages: Float64Array;
  /** The same for the current that was added up last, in per unit. */
  readonly #sets = new Float64Array(6);
  /** That current on L1, L2 and L3, real and imaginary, and last the one that comes back through the neutral. */
  readonly currents = new Float64Array(8);
  readonly #model: PhaseModel;

  constructor(model: PhaseModel) {
    this.#model = model;
    this.voltages = new Float64Array(6 * model.sequences.usual.size);
  }

  /** Takes the voltage of each node in per unit, as the real and the imaginary part. */
  setVoltages(re: Float64Array, im: Float64Array): void {
    const { voltages } = this;
    for (let at = 0, a = 0; at < voltages.length; at += 6, a += 3) {
      const [sumRe, sumIm] = [re[a + 1] + re[a + 2], im[a + 1] + im[a + 2]];
      const [turnedRe, turnedIm] = [SINE * (im[a + 2] - im[a + 1]), SINE * (re[a + 1] - re[a + 2])];
      const [restRe, restIm] = [re[a] - sumRe / 2, im[a] - sumIm / 2];
      voltages[at] = (re[a] + sumRe) / 3;
      voltages[at + 1] = (im[a] + sumIm) / 3;
      voltages[at + 2] = (restRe + turnedRe) / 3;
      voltages[at + 3] = (restIm + turnedIm) / 3;
      voltages[at + 4] = (restRe - turnedRe) / 3;
      voltages[at + 5] = (restIm - turnedIm) / 3;
    }
  }

  /** Forgets the current so far. */
  clear(): void {
    this.#sets.fill(0);
  }

  /** Adds the current that flows into a branch at one end. Returns the active power that comes with it, in per unit of baseMva. */
  add(branch: number, end: End): number {
    const { branches, sequences: { zero } } = this.#model;
    const [own, other] = end === 0 ? [branches.from[branch], branches.to[branch]] : [branches.to[branch], branches.from[branch]];
    if (own < 0) return 0;
    // For each set, where its admittances are between the two voltages and this current.
    const [first, across, back] = end === 0 ? [8 * branch, 8 * branch + 2, 8 * branch + 4] : [8 * branch + 6, 8 * branch + 4, 8 * branch + 2];
    return this.#addSet(0, zero.branches.y, first, across, own, other)
      + this.#addSet(2, branches.y, first, across, own, other)
      + this.#addSet(4, branches.y, first, back, own, other);
  }

  #addSet(set: 0 | 2 | 4, y: Float64Array, first: number, across: number, own: number, other: number): number {
    const { voltages } = this;
    const [v, w] = [6 * own + set, 6 * other + set];
    const re = y[first] * voltages[v] - y[first + 1] * voltages[v + 1] + y[across] * voltages[w] - y[across + 1] * voltages[w + 1];
    const im = y[first] * voltages[v + 1] + y[first + 1] * voltages[v] + y[across] * voltages[w + 1] + y[across + 1] * voltages[w];
    this.#sets[set] += re;
    this.#sets[set + 1] += im;
    return voltages[v] * re + voltages[v + 1] * im;
  }

  /** Writes what has been added up into currents. */
  toPhases(): void {
    const [zeroRe, zeroIm, oneRe, oneIm, twoRe, twoIm] = this.#sets;
    const { currents } = this;
    const [sumRe, sumIm] = [oneRe + twoRe, oneIm + twoIm];
    const [turnedRe, turnedIm] = [SINE * (oneIm - twoIm), SINE * (twoRe - oneRe)];
    const [restRe, restIm] = [zeroRe - sumRe / 2, zeroIm - sumIm / 2];
    currents[0] = zeroRe + sumRe;
    currents[1] = zeroIm + sumIm;
    currents[2] = restRe + turnedRe;
    currents[3] = restIm + turnedIm;
    currents[4] = restRe - turnedRe;
    currents[5] = restIm - turnedIm;
    currents[6] = 3 * zeroRe;
    currents[7] = 3 * zeroIm;
  }
}
