import { Factors } from "../linalg/factors.ts";
import { type GridModel, PQ, PV, SLACK } from "../model/grid-model.ts";
import { fedInAt, withoutLeap } from "../model/q-curve.ts";
import { PowerFlowEquations } from "./equations.ts";
import { HIGH_PU, highest } from "./find-solution.ts";
import { isDoubtful } from "./is-doubtful.ts";
import { makeStandard } from "./newton-raphson.ts";
import { correct, correctionsFor, halfOfWorst, hasLimits, type LimitedSolution } from "./reactive-limits.ts";

/** Old factors are good enough as long as each iteration leaves at most this share of the error. */
const GOOD_ITERATION = 0.2;
const MOST_ITERATIONS = 25;
/** How far the error may rise above its lowest value so far, as in solveNewtonRaphson. */
const LARGEST_RISE = 1000;
const MOST_ROUNDS = 40;
/** Solutions with a lower voltage, in per unit, are rare and more often wrong. */
const LOW_PU = 0.8;

/** What a little power changes at each node: the size of the voltage, and its real and imaginary part. */
export interface Moves {
  readonly vm: Float64Array;
  readonly re: Float64Array;
  readonly im: Float64Array;
}

/** Finds out how far each voltage would move if this much more power came in at each node, per unit. */
export type Respond = (p: ArrayLike<number>, q: ArrayLike<number>, moves: Moves) => void;

/**
 * Solves one grid again and again while its powers and admittances change a little, such as for every quarter hour of a
 * year. They change in place, in the model.
 *
 * It starts from the last solution, and only calculates new factors of the matrix when the old ones no longer do. That
 * takes a few more iterations, but each of them is far cheaper.
 */
export class RepeatedSolver {
  /** Voltage at each node, in per unit and radians. */
  readonly vm: Float64Array;
  readonly va: Float64Array;
  /** The same as a complex number. */
  readonly re: Float64Array;
  readonly im: Float64Array;
  /** Power flowing from each node into the branches and shunts, per unit. */
  readonly p: Float64Array;
  readonly q: Float64Array;
  /** 1 at nodes where the generators run at their upper reactive limit, -1 at their lower one, 0 at all others. */
  readonly limit: Int8Array;
  iterations = 0;
  /** Whether there is a solution to start from. */
  hasSolution = false;
  /** Whether it failed the last time because of very low voltages. From another start, it would only find the same ones again. */
  isLow = false;

  readonly #model: GridModel;
  readonly #tolerance: number;
  readonly #equations: PowerFlowEquations;
  readonly #factors: Factors;
  /** Whether there are factors of a matrix like the present one. */
  #isFactorised = false;
  /** Whether that has changed since the last solution. */
  #isRefactorised = false;
  /** 1 divided by the largest error accepted at each node. */
  readonly #perAllowed: Float64Array;
  readonly #mismatch: Float64Array;
  readonly #hasLimits: boolean;
  /** For each node whose generators can stop at a limit, where its row for reactive power is in the matrix. */
  readonly #limitedRows: ReadonlyArray<{ node: number; diagonal: number; others: Int32Array }>;
  /** The last solution, with the signs that belong to it. */
  readonly #last: { vm: Float64Array; va: Float64Array; limit: Int8Array; signs: Int8Array };

  constructor(model: GridModel, tolerance: number) {
    const { nodeCount, type, qMin, qMax, vmStart, vaStart } = model;
    this.#model = model;
    this.#tolerance = tolerance;
    this.#hasLimits = hasLimits(model);
    const canStop = (node: number): boolean => type[node] === PV && (qMin[node] > -Infinity || qMax[node] < Infinity);
    // The voltage at these nodes counts as unknown even while the generators hold it, so that the matrix keeps its form.
    this.#equations = new PowerFlowEquations({ ...model, type: type.map((kind, i) => (canStop(i) ? PQ : kind)) });
    const { jacobian, voltageIndex, rounding, mismatch } = this.#equations;
    this.#factors = new Factors(jacobian);
    this.#mismatch = new Float64Array(mismatch.length);
    this.#perAllowed = rounding.map((error) => 1 / Math.max(tolerance, error));
    this.#limitedRows = findRows(jacobian, [...type.keys()].filter(canStop).map((node) => ({ node, row: voltageIndex[node] })));
    this.vm = vmStart.slice();
    this.va = vaStart.slice();
    [this.re, this.im, this.p, this.q] = Array.from({ length: 4 }, () => new Float64Array(nodeCount));
    this.limit = new Int8Array(nodeCount);
    this.#last = {
      vm: this.vm.slice(), va: this.va.slice(), limit: new Int8Array(nodeCount), signs: new Int8Array(nodeCount).fill(1),
    };
  }

  /**
   * Finds the solution for the present powers and admittances. If that leads nowhere, or to one that a real grid may never
   * reach, it returns false and goes back to the last solution.
   */
  solve(): boolean {
    this.iterations = 0;
    this.#isRefactorised = false;
    const isSettled = this.#settle();
    this.isLow = isSettled && this.vm.some((value) => value < LOW_PU);
    if (isSettled && !this.isLow && this.#isUsable()) {
      this.#remember();
      return true;
    }
    const { vm, va, limit } = this.#last;
    this.vm.set(vm);
    this.va.set(va);
    this.limit.set(limit);
    this.#isFactorised = false;
    return false;
  }

  /** Goes on from a solution of the present model that was found in another way. */
  startFrom({ vm, va, limit, signs, iterations }: LimitedSolution): void {
    this.vm.set(vm);
    this.va.set(va);
    this.limit.set(limit);
    this.iterations = iterations;
    this.#evaluate();
    this.#isFactorised = false;
    this.#remember();
    this.#last.signs.set(signs);
  }

  /**
   * Returns a function that says how far each voltage would move if a little more power came in at some nodes, per unit. It
   * holds near the present solution, and only until the next one. Undefined if that cannot be worked out, such as where the
   * voltages are about to collapse.
   */
  linearise(): Respond | undefined {
    if (!this.#factorise()) return undefined;
    const { type } = this.#model;
    const { angleIndex, voltageIndex } = this.#equations;
    const { vm, re, im, limit } = this;
    const step = new Float64Array(this.#mismatch.length);
    return (p, q, moves) => {
      for (let i = 0; i < vm.length; i++) {
        if (angleIndex[i] >= 0) step[angleIndex[i]] = p[i];
        // A generator that holds its voltage takes in the reactive power.
        if (voltageIndex[i] >= 0) step[voltageIndex[i]] = type[i] === PV && limit[i] === 0 ? 0 : q[i];
      }
      this.#factors.solve(step);
      for (let i = 0; i < vm.length; i++) {
        const turn = angleIndex[i] < 0 ? 0 : step[angleIndex[i]];
        const growth = voltageIndex[i] < 0 ? 0 : step[voltageIndex[i]];
        moves.vm[i] = vm[i] * growth;
        moves.re[i] = re[i] * growth - im[i] * turn;
        moves.im[i] = im[i] * growth + re[i] * turn;
      }
    };
  }

  /** A copy of the present solution, in the form that other solvers return. */
  get solution(): LimitedSolution {
    const [vm, va, p, q, limit, signs] = [this.vm, this.va, this.p, this.q, this.limit, this.#last.signs].map((values) =>
      values.slice(),
    ) as [Float64Array, Float64Array, Float64Array, Float64Array, Int8Array, Int8Array];
    makeStandard(vm, va);
    const { angleIndex, voltageIndex } = this.#equations;
    let [worstNode, mismatch] = [0, 0];
    for (let i = 0; i < vm.length; i++) {
      for (const index of [angleIndex[i], voltageIndex[i]]) {
        const size = index < 0 ? 0 : Math.abs(this.#mismatch[index]);
        if (size > mismatch) [worstNode, mismatch] = [i, size];
      }
    }
    return { status: "converged", signs, iterations: this.iterations, mismatch, worstNode, vm, va, p, q, limit };
  }

  #remember(): void {
    this.hasSolution = true;
    this.#last.vm.set(this.vm);
    this.#last.va.set(this.va);
    this.#last.limit.set(this.limit);
    if (this.#isRefactorised) this.#last.signs.set(this.#signs());
  }

  /** The sign of the determinant for each node together with all nodes before it in the elimination order. */
  #signs(): Int8Array {
    const { angleIndex, voltageIndex } = this.#equations;
    const { signs } = this.#factors;
    return Int8Array.from(angleIndex, (angle, i) => (angle < 0 ? 1 : signs[Math.max(angle, voltageIndex[i])]));
  }

  /** The equations have more than one solution. Whatever looks unlike the last one needs a more careful search. */
  #isUsable(): boolean {
    const { vm, va } = this;
    if (this.#hasLimits && highest(this) > Math.max(HIGH_PU, highest(this.#last) + 0.05)) return false;
    // Old factors only lead to a solution where the matrix still has the same signs.
    return !this.#isRefactorised || !isDoubtful(this.#model, { vm, va, signs: this.#signs() }, this.#last);
  }

  /** Also finds out which generators have to run at a limit, by the same rules as settle in reactive-limits.ts. */
  #settle(): boolean {
    let seen: Set<string> | undefined;
    for (let round = 0; round < MOST_ROUNDS; round++) {
      if (!this.#iterate()) return false;
      if (!this.#hasLimits) return true;
      const corrections = correctionsFor(this.#model, this.limit, this, this.#tolerance);
      if (corrections.length === 0) return true;
      // The same limits lead to the same solution, so from here on it would only go round in circles.
      seen ??= new Set();
      if (seen.size === seen.add(this.limit.join()).size) return false;
      correct(this.limit, corrections, halfOfWorst(corrections));
      for (const { node } of corrections) if (this.limit[node] === 0) this.vm[node] = this.#model.vmStart[node];
      this.#isFactorised = false;
    }
    return false;
  }

  #iterate(): boolean {
    const { type, nodeCount, inverters } = this.#model;
    const { angleIndex, voltageIndex } = this.#equations;
    const { vm, va } = this;
    let before = Infinity;
    let lowest = Infinity;
    for (let count = 0; count < MOST_ITERATIONS; count++) {
      const error = this.#evaluate();
      if (error <= 1) return true;
      if (!(error < LARGEST_RISE * lowest)) return false;
      lowest = Math.min(lowest, error);
      if ((!this.#isFactorised || error > GOOD_ITERATION * before) && !this.#factorise()) return false;
      before = error;
      this.iterations++;
      const step = this.#mismatch;
      this.#factors.solve(step);
      for (let i = 0; i < nodeCount; i++) {
        if (type[i] === SLACK) continue;
        va[i] += step[angleIndex[i]];
        if (voltageIndex[i] < 0) continue;
        const next = vm[i] * (1 + step[voltageIndex[i]]);
        const stop = inverters[i] === undefined ? next : withoutLeap(inverters[i], vm[i], next);
        // As in solveNewtonRaphson. The curve is also steeper there than it was for the present factors.
        if (stop !== next) [this.#isFactorised, lowest] = [false, Infinity];
        vm[i] = stop;
      }
    }
    return false;
  }

  /** Returns false if the matrix cannot be split into factors accurately, which happens close to a collapse. */
  #factorise(): boolean {
    this.#equations.evaluate(this.vm, this.va);
    const { value } = this.#equations.jacobian;
    for (const { node, diagonal, others } of this.#limitedRows) {
      if (this.limit[node] !== 0) continue;
      // While the generators hold the voltage, the only equation for it says that it does not change.
      value[diagonal] = Math.abs(value[diagonal]) || 1;
      for (const at of others) value[at] = 0;
    }
    this.#isRefactorised = true;
    return (this.#isFactorised = this.#factors.update());
  }

  /** Updates the powers for the present voltages. Returns the largest error, compared with what is allowed at that node. */
  #evaluate(): number {
    const { nodeCount, type, admittance, p: pAlways, q: qAlways, pI, qI, pZ, qZ, inverters, qMin, qMax } = this.#model;
    const { start, column, g, b } = admittance;
    const { angleIndex, voltageIndex } = this.#equations;
    const { vm, va, re, im, p, q, limit } = this;
    const [mismatch, perAllowed] = [this.#mismatch, this.#perAllowed];
    for (let i = 0; i < nodeCount; i++) {
      if (!(vm[i] > 0 && Number.isFinite(va[i]))) return Infinity;
      re[i] = vm[i] * Math.cos(va[i]);
      im[i] = vm[i] * Math.sin(va[i]);
    }
    let largest = 0;
    for (let i = 0; i < nodeCount; i++) {
      let currentRe = 0;
      let currentIm = 0;
      for (let k = start[i]; k < start[i + 1]; k++) {
        const j = column[k];
        currentRe += g[k] * re[j] - b[k] * im[j];
        currentIm += g[k] * im[j] + b[k] * re[j];
      }
      p[i] = re[i] * currentRe + im[i] * currentIm;
      q[i] = im[i] * currentRe - re[i] * currentIm;
      if (angleIndex[i] < 0) continue;
      const active = pAlways[i] + vm[i] * (pI[i] + vm[i] * pZ[i]) - p[i];
      mismatch[angleIndex[i]] = active;
      largest = Math.max(largest, Math.abs(active) * perAllowed[i]);
      if (voltageIndex[i] < 0) continue;
      const isHeld = type[i] === PV && limit[i] === 0;
      const supplied = limit[i] === 0 ? 0 : limit[i] > 0 ? qMax[i] : qMin[i];
      let given = qAlways[i] + vm[i] * (qI[i] + vm[i] * qZ[i]);
      if (inverters[i] !== undefined) given += fedInAt(inverters[i], vm[i]);
      const reactive = isHeld ? 0 : supplied + given - q[i];
      mismatch[voltageIndex[i]] = reactive;
      largest = Math.max(largest, Math.abs(reactive) * perAllowed[i]);
    }
    return largest;
  }
}

/** Where some rows of a matrix have their entries: the one on the diagonal, and all others. */
function findRows(
  { size, start, row }: PowerFlowEquations["jacobian"], wanted: ReadonlyArray<{ node: number; row: number }>,
): Array<{ node: number; diagonal: number; others: Int32Array }> {
  const placesIn = new Map(wanted.map(({ row }) => [row, { diagonal: -1, others: [] as number[] }]));
  for (let j = 0; j < size; j++) {
    for (let k = start[j]; k < start[j + 1]; k++) {
      const places = placesIn.get(row[k]);
      if (places === undefined) continue;
      if (row[k] === j) places.diagonal = k;
      else places.others.push(k);
    }
  }
  return wanted.map(({ node, row }) => {
    const { diagonal, others } = placesIn.get(row)!;
    return { node, diagonal, others: Int32Array.from(others) };
  });
}
