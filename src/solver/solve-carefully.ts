import { solveSparse } from "../linalg/solve-sparse.ts";
import { fromEntries } from "../linalg/sparse.ts";
import { type GridModel, knownP, SLACK } from "../model/grid-model.ts";
import { type Solution, solveNewtonRaphson } from "./newton-raphson.ts";

/** The most that an angle in radians, or a share of a voltage, changes in one step. */
const LARGEST_STEP = 0.3;

/**
 * Solves a grid from roughly the right angles and in small steps.
 *
 * A few very large grids need that. The usual start is too far away from their solution, and raising the load does not
 * lead there, because they have none with only a part of their load.
 */
export const solveCarefully = (model: GridModel, tolerance: number, maxIterations: number): Solution =>
  solveNewtonRaphson({ ...model, vaStart: roughAngles(model) }, tolerance, maxIterations, LARGEST_STEP);

/** The angles that active power alone would cause at 1 pu everywhere, which takes no iterations (DC power flow). */
function roughAngles(model: GridModel): Float64Array {
  const { nodeCount, type, vaStart, admittance, order } = model;
  const { start, column, g, b } = admittance;
  const index = new Int32Array(nodeCount).fill(-1);
  let size = 0;
  for (const i of order) if (type[i] !== SLACK) index[i] = size++;

  const entries: Array<[row: number, column: number, value: number]> = [];
  const power = new Float64Array(size);
  for (let i = 0; i < nodeCount; i++) {
    const row = index[i];
    if (row < 0) continue;
    power[row] = knownP(model, i, 1);
    let total = 0;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const j = column[k];
      if (j === i) continue;
      // Without the signs, the few branches with a negative reactance do no harm.
      const strength = Math.hypot(g[k], b[k]);
      total += strength;
      if (index[j] >= 0) entries.push([row, index[j], -strength]);
    }
    entries.push([row, row, total]);
  }
  const turned = solveSparse(fromEntries(size, entries), power)?.x;
  return vaStart.map((angle, i) => (index[i] < 0 ? angle : angle + (turned?.[index[i]] ?? 0)));
}
