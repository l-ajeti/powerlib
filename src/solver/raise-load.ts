import { solveSparse } from "../linalg/solve-sparse.ts";
import { fromEntries } from "../linalg/sparse.ts";
import { type GridModel, knownP, knownQ, PQ } from "../model/grid-model.ts";
import { PowerFlowEquations } from "./equations.ts";
import { isDoubtful } from "./is-doubtful.ts";
import { type Solution, solveNewtonRaphson } from "./newton-raphson.ts";

/** The operating point of a grid with a share of its loads and generation, from 0 to 1. */
export interface OperatingPoint<Found = Solution> {
  readonly share: number;
  readonly solution: Found;
}

/**
 * Follows the operating point from an unloaded grid up to the given load, or as far as the grid can carry it. Returns the
 * points on the way, the highest share last. If the first one has not converged, there is no solution at any share.
 *
 * This takes longer than solving at the full load directly, but it cannot end at a solution that a real grid would
 * never reach. If only the full load matters, a larger smallest step gives up sooner.
 */
export function raiseLoad(
  model: GridModel, tolerance: number, maxIterations: number, smallestStep = 1e-8,
): OperatingPoint[] {
  const solveAt = (share: number, start: Voltages): OperatingPoint => {
    return { share, solution: solveNewtonRaphson(atShare(model, share, start), tolerance, maxIterations) };
  };
  let highest = solveAt(0, unloadedVoltages(model));
  const path = [highest];
  let precision = 0.01;
  for (let step = 1; highest.share < 1 && step > highest.share * precision && step > smallestStep; ) {
    if (highest.solution.status !== "converged") break;
    const next = solveAt(Math.min(1, highest.share + step), highest.solution);
    if (isNext(model, next.solution, highest.solution)) {
      path.push((highest = next));
    } else {
      step /= 2;
      // If there is a solution that only seems too far away, smaller steps can still reach it.
      precision = next.solution.status === "converged" ? 0.001 : 0.01;
    }
  }
  return path;
}

/** Next to a voltage below this, in per unit, equipment is as good as shorted. */
const NO_VOLTAGE = 0.01;

/**
 * Whether a solution follows from the last one when the load grows. The voltages of a real grid change steadily, so a
 * doubtful one has to be close, within 0.1 pu everywhere.
 *
 * Loads with a constant current need no power at 0 pu, so the equations always have a solution there. It means nothing. The
 * voltage falls to it at once, and not in proportion to the load.
 */
export function isNext(model: GridModel, next: Solution, last: Solution): boolean {
  const moved = (vm: number, i: number): number => {
    const turned = next.va[i] - last.va[i];
    return Math.hypot(vm - last.vm[i] * Math.cos(turned), last.vm[i] * Math.sin(turned));
  };
  if (next.status !== "converged") return false;
  if (next.vm.some((vm, i) => vm < NO_VOLTAGE && vm < last.vm[i] / 2)) return false;
  return !isDoubtful(model, next, last) || next.vm.every((vm, i) => moved(vm, i) < 0.1);
}

type Voltages = { readonly vm: Float64Array; readonly va: Float64Array };

/** The grid with a share of its loads and generation, to be solved from these voltages. */
export function atShare(model: GridModel, share: number, { vm, va }: Voltages): GridModel {
  const [p, q, pI, qI, pZ, qZ] = [model.p, model.q, model.pI, model.qI, model.pZ, model.qZ].map((powers) =>
    powers.map((value) => value * share),
  );
  const inverters = model.inverters.map((all) => all?.map((inverter) => ({ ...inverter, size: inverter.size * share })));
  return { ...model, p, q, pI, qI, pZ, qZ, inverters, vmStart: vm, vaStart: va };
}

/** The node whose voltage changes fastest while the load grows. That is where the grid gives out first. */
export function weakestNode(model: GridModel, { share, solution: { vm, va } }: OperatingPoint<Voltages>): number {
  const equations = new PowerFlowEquations(atShare(model, share, { vm, va }));
  equations.evaluate(vm, va);
  const { jacobian, angleIndex, voltageIndex } = equations;
  const growth = new Float64Array(jacobian.size);
  for (let i = 0; i < model.nodeCount; i++) {
    if (angleIndex[i] >= 0) growth[angleIndex[i]] = knownP(model, i, vm[i]);
    if (voltageIndex[i] >= 0) growth[voltageIndex[i]] = knownQ(model, i, vm[i]);
  }
  const relative = solveSparse(jacobian, growth)?.x;
  let weakest = 0;
  let fastest = 0;
  vm.forEach((value, i) => {
    const change = relative && voltageIndex[i] >= 0 ? Math.abs(relative[voltageIndex[i]] * value) : 0;
    if (change > fastest) [weakest, fastest] = [i, change];
  });
  return weakest;
}

/** Without load the voltages follow directly from the nodes that hold theirs, so no iteration can go astray. */
function unloadedVoltages(model: GridModel): Voltages {
  const { nodeCount, type, admittance, order, vmStart, vaUnloaded: vaStart } = model;
  const { start, column, g, b } = admittance;
  const index = new Int32Array(nodeCount).fill(-1);
  let size = 0;
  for (const i of order) if (type[i] === PQ) index[i] = 2 * size++;

  // No current flows into any of these nodes. The real and imaginary part of that give two rows per node.
  const entries: Array<[row: number, column: number, value: number]> = [];
  const rhs = new Float64Array(2 * size);
  for (let i = 0; i < nodeCount; i++) {
    const row = index[i];
    if (row < 0) continue;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const j = column[k];
      const col = index[j];
      if (col >= 0) {
        entries.push([row, col, g[k]], [row, col + 1, -b[k]], [row + 1, col, b[k]], [row + 1, col + 1, g[k]]);
      } else {
        const real = vmStart[j] * Math.cos(vaStart[j]);
        const imaginary = vmStart[j] * Math.sin(vaStart[j]);
        rhs[row] -= g[k] * real - b[k] * imaginary;
        rhs[row + 1] -= b[k] * real + g[k] * imaginary;
      }
    }
  }
  const v = solveSparse(fromEntries(2 * size, entries), rhs)?.x;
  if (v === undefined) return { vm: vmStart, va: vaStart };
  const at = (i: number): [real: number, imaginary: number] => [v[index[i]], v[index[i] + 1]];
  return {
    vm: vmStart.map((held, i) => (index[i] < 0 ? held : Math.hypot(...at(i)))),
    va: vaStart.map((held, i) => (index[i] < 0 ? held : Math.atan2(at(i)[1], at(i)[0]))),
  };
}
