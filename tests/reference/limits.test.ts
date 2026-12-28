import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type ConvergedPowerFlow, type Network, type PowerFlowResult, runOutages, runPowerFlow } from "../../src/index.ts";
import { countLimited } from "../unit/count-limited.ts";
import { buildNetwork, readGrid } from "./grid-file.ts";

/** What pandapower calculates for known grids when their generators stop at their reactive limits. */
type Limited = { vmPu: number[]; generatorQMvar: number[] };

const file = new URL("./limits.json", import.meta.url);
const grids = Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, Limited>);

function solve(name: string, enforceReactiveLimits: boolean): { network: Network; result: ConvergedPowerFlow } {
  const { network, options } = buildNetwork(readGrid(name));
  const result = runPowerFlow(network, { ...options, enforceReactiveLimits });
  if (!result.converged) throw new Error(result.reason);
  return { network, result };
}

test.each(grids)("%s with reactive limits matches pandapower", (name, expected) => {
  const { result } = solve(name, true);
  expect(result.buses.map(({ vmPu }) => vmPu)).toEqual(expected.vmPu.map((vmPu) => expect.closeTo(vmPu, 6)));
  expect(result.generators.map(({ qMvar }) => qMvar)).toEqual(
    expected.generatorQMvar.map((qMvar) => expect.closeTo(qMvar, 5)),
  );
});

test.each(grids)("%s: each limit has a reason", (name) => {
  const { network, result } = solve(name, true);
  expect(countLimited(network, result)).toBeGreaterThan(0);
});

test.each(grids)("%s: outages end up the same as on their own, in fewer steps", (name) => {
  const { network, options } = buildNetwork(readGrid(name));
  const limited = { ...options, enforceReactiveLimits: true };
  const outages = [...runOutages(network, ["lines", "transformers", "generators"], limited)];
  const steps = { together: 0, alone: 0 };
  for (const outage of outages) {
    const [together, alone] = [outage.result, runPowerFlow(outage.network, { ...limited, checks: false })];
    if (!together.converged || !alone.converged) {
      expect(together).toEqual(alone);
      continue;
    }
    countLimited(outage.network, together);
    expect(together.generators.map(({ limitedBy }) => limitedBy)).toEqual(alone.generators.map(({ limitedBy }) => limitedBy));
    expect(together.buses.map(({ vmPu }) => vmPu)).toEqual(alone.buses.map(({ vmPu }) => expect.closeTo(vmPu, 9)));
    expect(together.maxMismatchMva).toBeLessThan(1e-8);
    steps.together += together.iterations;
    steps.alone += alone.iterations;
  }
  expect(outages.length).toBeGreaterThan(5);
  expect(steps.together).toBeLessThan(0.75 * steps.alone);
});

/** Solves a known grid with a share of its loads and generation, and with one generator less if asked for. */
function solveAt(name: string, share: number, generatorOut?: number): { network: Network; result: PowerFlowResult } {
  const { network, options } = buildNetwork(readGrid(name));
  for (const { id, scaling } of network.loads) network.loads.update(id, { scaling: share * scaling });
  for (const { id, scaling } of network.staticGenerators) network.staticGenerators.update(id, { scaling: share * scaling });
  for (const { id, scaling } of network.generators) {
    network.generators.update(id, { scaling: share * scaling, inService: id !== generatorOut });
  }
  return { network, result: runPowerFlow(network, { ...options, enforceReactiveLimits: true }) };
}

test("case300 with reactive limits has a solution at 95% of its load, where pandapower finds none", () => {
  const { network, result } = solveAt("case300", 0.95);
  if (!result.converged) throw new Error(result.reason);
  expect(result.maxMismatchMva).toBeLessThan(1e-8);
  expect(countLimited(network, result)).toBe(11);
});

// With little load, the generators of case39 cannot absorb what its lines produce, and all of them stop at minQMvar. The
// first solution that turns up looks normal, but five generators would be below the voltage they could still raise.
test.each([[0.55, 1.364], [0.5, 1.514]])("case39 at %d of its load ends up with very high voltages", (share, highest) => {
  const { network, result } = solveAt("case39", share);
  if (!result.converged) throw new Error(result.reason);
  expect(countLimited(network, result)).toBe(9);
  expect(Math.max(...result.buses.map(({ vmPu }) => vmPu))).toBeCloseTo(highest, 3);
  expect(result.warnings.join()).toContain("far above what a real grid runs at");
});

test("case39 without its largest generator carries most of its load, although little load is hard to solve", () => {
  const { result } = solveAt("case39", 1, 8);
  if (result.converged) throw new Error("should have no solution");
  expect(result.carriesPercent).toBeGreaterThan(80);
  const share = result.carriesPercent / 100;
  expect([0.98, 1.03].map((part) => solveAt("case39", part * share, 8).result.converged)).toEqual([true, false]);
});

test.each(grids)("%s: without enforced limits, a warning names the generators beyond them", (name) => {
  const { network, result } = solve(name, false);
  const beyond = result.generators.filter(({ id, qMvar }) => {
    const { minQMvar = -Infinity, maxQMvar = Infinity } = network.generators.get(id);
    return qMvar < minQMvar || qMvar > maxQMvar;
  });
  const about = result.warnings.filter((warning) => warning.includes("enforceReactiveLimits")).join(" ");
  expect(beyond.length).toBeGreaterThan(0);
  for (const { id } of beyond) expect(about).toMatch(new RegExp(`Generator ${id} `));
});
