import type { GridModel } from "../model/grid-model.ts";
import { PHASES } from "../model/phases.ts";
import { PAIRS } from "../model/three-windings.ts";
import type { BusId } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import type { Solution } from "../solver/newton-raphson.ts";
import { type End, isPhaseModel, PhaseFlows, type PhaseModel } from "./phase-flows.ts";
import type { BusResult, Phases } from "./result-types.ts";

/** What flows into a line or transformer at one of its ends. */
export interface Flow {
  readonly pMw: number;
  readonly qMvar: number;
  /** The current. If it differs from phase to phase, the highest one. */
  readonly ka: number;
  /** Only if anything in the grid is on a single phase. */
  readonly onPhases: OnPhases | undefined;
}
interface OnPhases {
  /** L1, L2 and L3. */
  readonly each: ReadonlyArray<{ readonly pMw: number; readonly qMvar: number; readonly ka: number }>;
  readonly neutralKa: number;
}

/** Turns the voltages of a solution into what the results say about buses, lines and transformers. */
export interface SolutionReader {
  /** The voltage of a bus with supply. */
  voltageAt(bus: BusId): Pick<BusResult, "vmPu" | "vaDegree" | "phases" | "unbalancePercent">;
  /** What flows into a line or transformer from each of its buses, given the first of its branches. */
  flowsInto(firstBranch: number, buses: readonly BusId[]): readonly Flow[];
}

export const readSolution = (network: Network, model: GridModel, solution: Solution): SolutionReader =>
  isPhaseModel(model) ? readPhases(network, model, solution) : readBalanced(network, model, solution);

export const inDegrees = (radians: number): number => (radians * 180) / Math.PI;

function readBalanced(network: Network, model: GridModel, { vm, va }: Solution): SolutionReader {
  const { nodeOfBus, branches, baseMva } = model;
  const { from, to, y } = branches;
  const flowFrom = (bus: BusId, pMw: number, qMvar: number): Flow => {
    const kv = vm[nodeOfBus[bus]] * network.buses.get(bus).vnKv;
    const ka = pMw === 0 && qMvar === 0 ? 0 : Math.hypot(pMw, qMvar) / (Math.sqrt(3) * kv);
    return { pMw, qMvar, ka, onPhases: undefined };
  };
  /** Power entering a branch at each end, in MW and Mvar. */
  const powersOf = (k: number): { pFrom: number; qFrom: number; pTo: number; qTo: number } => {
    const [f, t, o] = [from[k], to[k], 8 * k];
    if (f < 0) return { pFrom: 0, qFrom: 0, pTo: 0, qTo: 0 };
    const across = vm[f] * vm[t] * baseMva;
    const cos = across * Math.cos(va[f] - va[t]);
    const sin = across * Math.sin(va[f] - va[t]);
    const squareF = vm[f] * vm[f] * baseMva;
    const squareT = vm[t] * vm[t] * baseMva;
    return {
      pFrom: squareF * y[o] + y[o + 2] * cos + y[o + 3] * sin,
      qFrom: -squareF * y[o + 1] + y[o + 2] * sin - y[o + 3] * cos,
      pTo: squareT * y[o + 6] + y[o + 4] * cos - y[o + 5] * sin,
      qTo: -squareT * y[o + 7] - y[o + 4] * sin - y[o + 5] * cos,
    };
  };
  return {
    voltageAt: (bus) => ({ vmPu: vm[nodeOfBus[bus]], vaDegree: inDegrees(va[nodeOfBus[bus]]) }),
    flowsInto(first, buses) {
      if (buses.length === 2) {
        const { pFrom, qFrom, pTo, qTo } = powersOf(first);
        return [flowFrom(buses[0], pFrom, qFrom), flowFrom(buses[1], pTo, qTo)];
      }
      const [p, q] = [[0, 0, 0], [0, 0, 0]];
      PAIRS.forEach(([a, b], k) => {
        const { pFrom, qFrom, pTo, qTo } = powersOf(first + k);
        p[a] += pFrom;
        q[a] += qFrom;
        p[b] += pTo;
        q[b] += qTo;
      });
      return buses.map((bus, side) => flowFrom(bus, p[side], q[side]));
    },
  };
}

function readPhases(network: Network, model: PhaseModel, { vm, va }: Solution): SolutionReader {
  const { nodeOfBus, baseMva } = model;
  const [re, im] = [vm.map((size, i) => size * Math.cos(va[i])), vm.map((size, i) => size * Math.sin(va[i]))];
  const flows = new PhaseFlows(model);
  flows.setVoltages(re, im);
  const nothing: Flow = {
    pMw: 0, qMvar: 0, ka: 0, onPhases: { each: PHASES.map(() => ({ pMw: 0, qMvar: 0, ka: 0 })), neutralKa: 0 },
  };
  const flowFrom = (bus: BusId, parts: readonly Part[], first: number): Flow => {
    const node = nodeOfBus[bus];
    if (node < 0) return nothing;
    flows.clear();
    for (const [branch, end] of parts) flows.add(first + branch, end);
    flows.toPhases();
    const { currents } = flows;
    const kaPerPu = baseMva / (Math.sqrt(3) * network.buses.get(bus).vnKv);
    const each = PHASES.map((_, k) => {
      const [vRe, vIm, iRe, iIm] = [re[node + k], im[node + k], currents[2 * k], currents[2 * k + 1]];
      return {
        pMw: ((vRe * iRe + vIm * iIm) * baseMva) / 3,
        qMvar: ((vIm * iRe - vRe * iIm) * baseMva) / 3,
        ka: Math.hypot(iRe, iIm) * kaPerPu,
      };
    });
    return {
      pMw: each.reduce((sum, { pMw }) => sum + pMw, 0),
      qMvar: each.reduce((sum, { qMvar }) => sum + qMvar, 0),
      ka: Math.max(...each.map(({ ka }) => ka)),
      onPhases: { each, neutralKa: Math.hypot(currents[6], currents[7]) * kaPerPu },
    };
  };
  return {
    voltageAt(bus) {
      const node = nodeOfBus[bus];
      const at = 2 * node;
      const [oneRe, oneIm, twoRe, twoIm] = flows.voltages.subarray(at + 2, at + 6);
      const vmPu = Math.hypot(oneRe, oneIm);
      // The angle next to that of L1, which can be several turns away from 0 behind many transformers.
      const turn = Math.atan2(oneIm * re[node] - oneRe * im[node], oneRe * re[node] + oneIm * im[node]);
      return {
        vmPu,
        vaDegree: inDegrees(va[node] + turn),
        phases: byPhase((k) => ({ vmPu: vm[node + k], vaDegree: withinHalfATurn(inDegrees(va[node + k])) })),
        unbalancePercent: (100 * Math.hypot(twoRe, twoIm)) / vmPu,
      };
    },
    flowsInto: (first, buses) => buses.map((bus, side) => flowFrom(bus, PARTS_OF_SIDES[buses.length as 2 | 3][side], first)),
  };
}

export const byPhase = <T>(valueFor: (phase: number) => T): Phases<T> =>
  Object.fromEntries(PHASES.map((phase, k) => [phase, valueFor(k)])) as unknown as Phases<T>;

const withinHalfATurn = (degrees: number): number => degrees - 360 * Math.ceil((degrees - 180) / 360);

/** A branch, counted from the first one of a line or transformer, and its end at a bus. */
export type Part = readonly [branch: number, end: End];
/** What the current at each side of a line or transformer adds up from, for two and for three sides. */
export const PARTS_OF_SIDES: { readonly [count in 2 | 3]: ReadonlyArray<readonly Part[]> } = {
  2: [[[0, 0]], [[0, 1]]],
  3: [0, 1, 2].map((side) => PAIRS.flatMap(([a, b], k): Part[] => (a === side ? [[k, 0]] : b === side ? [[k, 1]] : []))),
};
