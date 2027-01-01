import type { Phase } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { AdmittanceMatrix } from "./admittance.ts";
import type { ZeroSequence } from "./zero-sequence.ts";

/** In the order of their nodes. Each one lags a third of a turn behind the one before. */
export const PHASES = ["L1", "L2", "L3"] as const satisfies readonly Phase[];
export const THIRD_OF_A_TURN = (2 * Math.PI) / 3;
/** The sine of a third of a turn. Its cosine is -1/2. */
export const SINE = Math.sqrt(3) / 2;

/** Whether anything in service is on a single phase. Only then does each phase need voltages of its own. */
export function hasPhases({ loads, staticGenerators, batteries }: Network): boolean {
  for (const list of [loads, staticGenerators, batteries]) {
    for (const { inService, phase } of list) if (phase !== undefined && phase !== "all" && inService) return true;
  }
  return false;
}

/** The size of the part that turns motors (positive sequence), given three voltages that start with that of L1. */
export function usualPart(re: ArrayLike<number>, im: ArrayLike<number>, first: number): number {
  const [one, two, three] = [first, first + 1, first + 2];
  const real = re[one] - (re[two] + re[three]) / 2 - SINE * (im[two] - im[three]);
  const imaginary = im[one] - (im[two] + im[three]) / 2 + SINE * (re[two] - re[three]);
  return Math.hypot(real, imaginary) / 3;
}

/**
 * What lines and transformers do with three currents that differ from phase to phase. Any three are the sum of three simpler
 * sets, and none of these sets knows of the others:
 *
 * 1. The usual one, in which each phase lags a third of a turn behind the one before. Balanced grids only have this one.
 * 2. The same in the opposite order. Transformers turn it the other way, so its matrix is that of the first one, transposed.
 * 3. The same current in all three phases. Only a neutral lets it come back.
 *
 * All matrices here have one row for each place, which stands for its nodes on all three phases.
 */
export interface Sequences {
  /** For the first set, and transposed for the second. */
  readonly usual: AdmittanceMatrix;
  /** For the third. */
  readonly zero: ZeroSequence;
}

/** The admittance matrix with one node for each phase of each place. */
export function phaseAdmittance(sequences: Sequences): AdmittanceMatrix {
  const { size, start, column } = sequences.usual;
  const count = 9 * column.length;
  const matrix: AdmittanceMatrix = {
    size: 3 * size, start: new Int32Array(3 * size + 1), column: new Int32Array(count),
    g: new Float64Array(count), b: new Float64Array(count),
  };
  for (let i = 0; i < size; i++) {
    const length = start[i + 1] - start[i];
    for (let row = 0; row < 3; row++) {
      const first = 9 * start[i] + 3 * row * length;
      matrix.start[3 * i + row] = first;
      for (let k = 0; k < 3 * length; k++) matrix.column[first + k] = 3 * column[start[i] + Math.floor(k / 3)] + (k % 3);
    }
  }
  matrix.start[3 * size] = count;
  writePhases(matrix, sequences);
  return matrix;
}

/** Writes the values into such a matrix, or writes them again after they have changed. */
export function writePhases({ g, b }: AdmittanceMatrix, { usual, zero: { admittance: zero } }: Sequences): void {
  const { size, start, column } = usual;
  // Rows are sorted, so going through them in order meets the entries of every column in order too.
  const nextInRow = start.slice();
  for (let i = 0; i < size; i++) {
    const length = start[i + 1] - start[i];
    for (let k = start[i]; k < start[i + 1]; k++) {
      const mirrored = nextInRow[column[k]]++;
      const [sumG, sumB] = [usual.g[k] + usual.g[mirrored], usual.b[k] + usual.b[mirrored]];
      const [turnG, turnB] = [SINE * (usual.b[mirrored] - usual.b[k]), SINE * (usual.g[k] - usual.g[mirrored])];
      const [evenG, evenB] = [zero.g[k] - sumG / 2, zero.b[k] - sumB / 2];
      for (let row = 0; row < 3; row++) {
        const at = 9 * start[i] + 3 * row * length + 3 * (k - start[i]);
        const [same, next, last] = [at + row, at + ((row + 1) % 3), at + ((row + 2) % 3)];
        [g[same], b[same]] = [(zero.g[k] + sumG) / 3, (zero.b[k] + sumB) / 3];
        [g[next], b[next]] = [(evenG + turnG) / 3, (evenB + turnB) / 3];
        [g[last], b[last]] = [(evenG - turnG) / 3, (evenB - turnB) / 3];
      }
    }
  }
}
