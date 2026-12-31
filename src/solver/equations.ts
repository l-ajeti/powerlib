import type { SparseMatrix } from "../linalg/sparse.ts";
import { type GridModel, knownP, knownQ, PQ, SLACK } from "../model/grid-model.ts";
import { slopeAt } from "../model/q-curve.ts";

/**
 * The power balance at every node, and how it reacts to voltage changes.
 *
 * Unknowns are the angle at every node except SLACK, and the relative voltage change at every PQ node.
 */
export class PowerFlowEquations {
  /** Power flowing from each node into the branches and shunts, per unit. */
  readonly p: Float64Array;
  readonly q: Float64Array;
  /** Known power minus calculated power, one entry per unknown. */
  readonly mismatch: Float64Array;
  readonly jacobian: SparseMatrix;
  readonly angleIndex: Int32Array;
  readonly voltageIndex: Int32Array;
  /** The mismatch that rounding can leave at each node, per unit. */
  readonly rounding: Float64Array;

  readonly #model: GridModel;
  /** For each admittance entry, where its four derivatives sit in the Jacobian, or -1. */
  readonly #slots: Int32Array;

  constructor(model: GridModel) {
    const { nodeCount, type, admittance, order } = model;
    this.#model = model;
    this.p = new Float64Array(nodeCount);
    this.q = new Float64Array(nodeCount);
    this.angleIndex = new Int32Array(nodeCount).fill(-1);
    this.voltageIndex = new Int32Array(nodeCount).fill(-1);
    let size = 0;
    for (const i of order) {
      if (type[i] !== SLACK) this.angleIndex[i] = size++;
      if (type[i] === PQ) this.voltageIndex[i] = size++;
    }
    this.mismatch = new Float64Array(size);

    // Every pair of connected nodes gives up to four entries: P and Q by angle and by voltage.
    const { start, column } = admittance;
    const indices = [this.angleIndex, this.voltageIndex];
    const visit = (use: (row: number, col: number, slot: number) => void): void => {
      for (let i = 0; i < nodeCount; i++) {
        for (let r = 0; r < 2; r++) {
          const row = indices[r][i];
          if (row < 0) continue;
          for (let k = start[i]; k < start[i + 1]; k++) {
            for (let c = 0; c < 2; c++) if (indices[c][column[k]] >= 0) use(row, indices[c][column[k]], 4 * k + 2 * r + c);
          }
        }
      }
    };
    const columnStart = new Int32Array(size + 1);
    visit((_row, col) => columnStart[col + 1]++);
    for (let j = 0; j < size; j++) columnStart[j + 1] += columnStart[j];
    const next = columnStart.slice(0, size);
    const rowIndex = new Int32Array(columnStart[size]);
    this.#slots = new Int32Array(4 * column.length).fill(-1);
    visit((row, col, slot) => {
      const at = next[col]++;
      rowIndex[at] = row;
      this.#slots[slot] = at;
    });
    this.jacobian = { size, start: columnStart, row: rowIndex, value: new Float64Array(rowIndex.length) };

    // Every power is a sum of large numbers that nearly cancel out, so it can be off by their size times the precision of
    // a number, for each of them. In 4,000 grids with very short lines, it was off by at most twice that size in all.
    const { g, b } = admittance;
    this.rounding = Float64Array.from({ length: nodeCount }, (_, i) => {
      let size = 0;
      for (let k = start[i]; k < start[i + 1]; k++) size += Math.abs(g[k]) + Math.abs(b[k]);
      return size * Number.EPSILON * (10 + start[i + 1] - start[i]);
    });
  }

  /** Updates the powers, the mismatch and the Jacobian for the given voltages. */
  evaluate(vm: Float64Array, va: Float64Array): void {
    const model = this.#model;
    const { nodeCount, admittance, pI, qI, pZ, qZ, inverters } = model;
    const { start, column, g, b } = admittance;
    const { value } = this.jacobian;
    const slots = this.#slots;
    const write = (slot: number, derivative: number): void => {
      if (slots[slot] >= 0) value[slots[slot]] = derivative;
    };
    for (let i = 0; i < nodeCount; i++) {
      let p = 0;
      let q = 0;
      let diagonal = 0;
      let own = 0;
      let ownReactive = 0;
      for (let k = start[i]; k < start[i + 1]; k++) {
        const j = column[k];
        const angle = va[i] - va[j];
        const size = vm[i] * vm[j];
        const cos = size * Math.cos(angle);
        const sin = size * Math.sin(angle);
        const active = g[k] * cos + b[k] * sin;
        const reactive = g[k] * sin - b[k] * cos;
        p += active;
        q += reactive;
        if (j === i) {
          diagonal = k;
          own = active;
          ownReactive = reactive;
        } else {
          write(4 * k, reactive);
          write(4 * k + 1, active);
          write(4 * k + 2, -active);
          write(4 * k + 3, reactive);
        }
      }
      // On its way, the solver can carry a voltage below zero. What loads draw depends on its size.
      const size = Math.abs(vm[i]);
      write(4 * diagonal, ownReactive - q);
      write(4 * diagonal + 1, p + own - size * (pI[i] + 2 * size * pZ[i]));
      write(4 * diagonal + 2, p - own);
      write(4 * diagonal + 3, q + ownReactive - size * (qI[i] + 2 * size * qZ[i] + slopeAt(inverters[i], size)));
      this.p[i] = p;
      this.q[i] = q;
      if (this.angleIndex[i] >= 0) this.mismatch[this.angleIndex[i]] = knownP(model, i, size) - p;
      if (this.voltageIndex[i] >= 0) this.mismatch[this.voltageIndex[i]] = knownQ(model, i, size) - q;
    }
  }

  /**
   * Whether the mismatch is within the tolerance everywhere, or as small as rounding allows. Next to a line of one metre
   * at 380 kV, that is more than the usual tolerance, and no further step can improve it.
   */
  isBalanced(tolerance: number): boolean {
    for (let i = 0; i < this.#model.nodeCount; i++) {
      const allowed = Math.max(tolerance, this.rounding[i]);
      for (const index of [this.angleIndex[i], this.voltageIndex[i]]) {
        if (index >= 0 && !(Math.abs(this.mismatch[index]) <= allowed)) return false;
      }
    }
    return true;
  }

  /** The node with the largest mismatch, and how large it is. */
  worst(): { node: number; mismatch: number } {
    let node = 0;
    let mismatch = 0;
    for (let i = 0; i < this.#model.nodeCount; i++) {
      for (const index of [this.angleIndex[i], this.voltageIndex[i]]) {
        const size = index < 0 ? 0 : Math.abs(this.mismatch[index]);
        if (!(size <= mismatch)) [node, mismatch] = [i, size];
      }
    }
    return { node, mismatch };
  }
}
