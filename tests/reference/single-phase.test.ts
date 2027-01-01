import { describe, expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";
import { converged } from "./over-time.ts";
import { type PhaseCase, worstOnPhases } from "./phase-results.ts";
import { read } from "./short-circuit-data.ts";

const grids = ["single-phase.json", "random-single-phase.json"].flatMap((file) => read<PhaseCase[]>(file));

/** Both circuits of a transformer have a program of their own, and the only reason for a difference is the last digit. */
const PROGRAMS = [
  { program: "power-grid-model", transformerModel: "pi", pu: 2e-9, degrees: 1e-7, mw: 2e-9, ka: 2e-9 },
  { program: "pandapower", transformerModel: "t", pu: 6e-8, degrees: 6e-6, mw: 6e-9, ka: 2e-7 },
] as const;
const PERCENT = 1e-5;

describe.each(PROGRAMS)("$program finds the same for each phase", ({ program, transformerModel, pu, degrees, mw, ka }) => {
  const allowed: Record<string, number> = {
    vmPu: pu, vaDegree: degrees, unbalancePercent: PERCENT, loadingPercent: PERCENT,
    pFromMw: mw, qFromMvar: mw, pHvMw: mw, qHvMvar: mw, iToKa: ka, neutralKa: ka, iLvKa: ka,
  };
  test.each(grids.filter(({ expected }) => expected[program] !== undefined))("$name", (grid) => {
    const { network } = buildNetwork(grid as unknown as GridFile);
    const result = converged(runPowerFlow(network, { transformerModel, toleranceMva: 1e-11, checks: false }));
    // Parts without supply have no voltage in either program.
    expect(result.buses.map(({ energised }) => energised)).toEqual(grid.expected[program]!.buses.map(([voltage]) => voltage !== null));
    const worst = worstOnPhases(result, grid.expected[program]!);
    expect(worst.size).toBeGreaterThanOrEqual(8);
    expect([...worst].filter(([field, off]) => !(off <= allowed[field]))).toEqual([]);
  });
});
