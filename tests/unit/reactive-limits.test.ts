import { describe, expect, test } from "vitest";
import {
  type ConvergedPowerFlow, type GeneratorInput, Network, NetworkError, type PowerFlowOptions, runPowerFlow, summarize,
} from "../../src/index.ts";
import { countLimited } from "./count-limited.ts";

const OVERHEAD = { rOhmPerKm: 0.06, xOhmPerKm: 0.4, cNfPerKm: 9, maxIKa: 0.6 };
type Load = { pMw: number; qMvar?: number };

/** 80 km of overhead line from the grid to a town with generators. */
function town(load: Load, ...generators: Array<Omit<GeneratorInput, "bus" | "pMw"> & { pMw?: number }>): Network {
  const network = new Network({ frequencyHz: 50 });
  for (const name of ["Station", "Middle", "Town"]) network.addBus({ name, vnKv: 110 });
  network.addExternalGrid({ name: "Grid", bus: "Station" });
  network.addLine({ name: "West", fromBus: "Station", toBus: "Middle", lengthKm: 40, ...OVERHEAD });
  network.addLine({ name: "East", fromBus: "Middle", toBus: "Town", lengthKm: 40, ...OVERHEAD });
  network.addLoad({ name: "Town load", bus: "Town", ...load });
  for (const generator of generators) network.addGenerator({ bus: "Town", pMw: 10, ...generator });
  return network;
}

function solve(network: Network, options: PowerFlowOptions = { enforceReactiveLimits: true }): ConvergedPowerFlow {
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  return result;
}
const reasonFor = (network: Network): string => {
  const result = runPowerFlow(network, { enforceReactiveLimits: true });
  if (result.converged) throw new Error("should have no solution");
  return result.reason;
};

const HYDRO = { name: "Hydro", vmPu: 1.02 };
const LOAD = { pMw: 30, qMvar: 10 };

describe("a generator with reactive limits", () => {
  test("holds its voltage within them", () => {
    const [free, limited] = [solve(town(LOAD, HYDRO)), solve(town(LOAD, { ...HYDRO, minQMvar: -30, maxQMvar: 30 }))];
    expect(limited.generator("Hydro").qMvar).toBeCloseTo(free.generator("Hydro").qMvar, 8);
    expect(limited.generator("Hydro").limitedBy).toBeUndefined();
    expect(limited.bus("Town").vmPu).toBeCloseTo(1.02, 12);
  });

  // At a limit it is the same as a source with that reactive power.
  test.each([
    ["maxQMvar", { minQMvar: -5, maxQMvar: 5 }, 5, 0.9806],
    ["minQMvar", { minQMvar: 30, maxQMvar: 40 }, 30, 1.045],
  ])("stops at %s", (field, limits, qMvar, vmPu) => {
    const result = solve(town(LOAD, { ...HYDRO, ...limits }));
    expect(result.generator("Hydro")).toMatchObject({ pMw: 10, qMvar, limitedBy: field });
    const source = town(LOAD);
    source.addStaticGenerator({ bus: "Town", pMw: 10, qMvar });
    expect(result.bus("Town").vmPu).toBeCloseTo(solve(source).bus("Town").vmPu, 10);
    expect(result.bus("Town").vmPu).toBeCloseTo(vmPu, 4);
    expect(result.warnings).toEqual([]);
    expect(summarize(town(LOAD, { ...HYDRO, ...limits }), result)).toContain(
      `\nReactive limits: Generator "Hydro" is at ${field} with ${vmPu.toFixed(4)} pu instead of 1.02.\n`,
    );
  });

  test("only gets a warning if the limits are not enforced", () => {
    const network = town(LOAD, { ...HYDRO, minQMvar: -5, maxQMvar: 5 });
    const result = solve(network, {});
    expect(result.bus("Town").vmPu).toBeCloseTo(1.02, 12);
    expect(result.generator("Hydro").limitedBy).toBeUndefined();
    expect(result.warnings).toEqual([
      'Generator "Hydro": holding 1.02 pu takes 19.9 Mvar, but maxQMvar is 5. With enforceReactiveLimits set to true, the generator stops at its limit and the voltage changes.',
    ]);
    network.generators.update("Hydro", { minQMvar: 25, maxQMvar: 30 });
    expect(solve(network, {}).warnings.join()).toContain("holding 1.02 pu takes 19.9 Mvar, but minQMvar is 25.");
    // Out of service it needs nothing.
    network.generators.update("Hydro", { inService: false });
    expect(solve(network, {}).warnings).toEqual([]);
  });

  test("goes back to holding its voltage when others at their limits change what it needs", () => {
    // Without limits, Solar pulls the voltage up so far that Hydro would have to absorb. Once Solar stops at its limit,
    // Hydro has to supply instead.
    const network = town({ pMw: 60, qMvar: 20 });
    network.addGenerator({ name: "Hydro", bus: "Middle", pMw: 5, vmPu: 0.99, minQMvar: 0, maxQMvar: 60 });
    network.addGenerator({ name: "Solar", bus: "Town", pMw: 5, vmPu: 1.1, maxQMvar: 4 });
    expect(solve(network, {}).generator("Hydro").qMvar).toBeLessThan(0);
    const result = solve(network);
    expect(result.generator("Solar")).toMatchObject({ qMvar: 4, limitedBy: "maxQMvar" });
    expect(result.generator("Hydro").limitedBy).toBeUndefined();
    expect(result.generator("Hydro").qMvar).toBeGreaterThan(1);
    expect(result.bus("Middle").vmPu).toBeCloseTo(0.99, 12);
  });

  test("stops together with the others at its bus, each at its own limit", () => {
    const result = solve(town(LOAD, { ...HYDRO, minQMvar: -5, maxQMvar: 5 }, { name: "Wind", vmPu: 1.02, minQMvar: 1, maxQMvar: 2 }));
    expect(result.generators.map(({ qMvar, limitedBy }) => [qMvar, limitedBy])).toEqual([[5, "maxQMvar"], [2, "maxQMvar"]]);
    // A partner without limits supplies the rest.
    const shared = solve(town(LOAD, { ...HYDRO, minQMvar: -5, maxQMvar: 5 }, { name: "Wind", vmPu: 1.02 }));
    const [hydro, wind] = shared.generators;
    expect([hydro.limitedBy, wind.limitedBy, shared.bus("Town").vmPu]).toEqual([undefined, undefined, 1.02]);
    expect(Math.abs(hydro.qMvar)).toBeLessThanOrEqual(5);
    expect(hydro.qMvar + wind.qMvar).toBeCloseTo(solve(town(LOAD, { ...HYDRO, pMw: 20 })).generators[0].qMvar, 9);
  });

  test("leaves the rest to an external grid at the same bus, which holds the voltage anyway", () => {
    const network = town(LOAD);
    network.addGenerator({ name: "Station generator", bus: "Station", pMw: 5, minQMvar: 1, maxQMvar: 2 });
    for (const enforceReactiveLimits of [true, false]) {
      const result = solve(network, { enforceReactiveLimits });
      const [generator, grid] = [result.generator("Station generator"), result.externalGrid("Grid")];
      expect(generator).toMatchObject({ qMvar: 2, limitedBy: undefined });
      expect(generator.qMvar + grid.qMvar).toBeCloseTo(result.line("West").qFromMvar, 9);
      expect(result.warnings).toEqual([]);
    }
  });
});

describe("next to a generator that holds the voltage down", () => {
  /** 30 km from the station to the plant, and 100 km on to the town. */
  const network = new Network();
  for (const name of ["Station", "Plant", "Town"]) network.addBus({ name, vnKv: 110 });
  network.addExternalGrid({ bus: "Station", vmPu: 1.05 });
  const stdType = "184-AL1/30-ST1A 110.0";
  network.addLine({ fromBus: "Station", toBus: "Plant", lengthKm: 30, stdType });
  network.addLine({ fromBus: "Plant", toBus: "Town", lengthKm: 100, stdType });
  network.addGenerator({ name: "Hydro", bus: "Plant", pMw: 0, vmPu: 0.9, minQMvar: -5, maxQMvar: 20 });
  const load = network.addLoad({ bus: "Town", pMw: 72, qMvar: 18 });

  test("a grid can carry more if it stops at its limit", () => {
    expect(runPowerFlow(network)).toMatchObject({ converged: false, carriesPercent: 97 });
    const result = solve(network);
    expect(countLimited(network, result)).toBe(1);
    expect(result.bus("Plant").vmPu).toBeGreaterThan(0.94);
  });

  // On the way to the highest load, the voltage falls. If the generator then held the last one, the grid could carry 77 MW.
  test("it does not count as holding any other voltage", () => {
    network.loads.update(load, { scaling: 75 / 72 });
    expect(runPowerFlow(network, { enforceReactiveLimits: true })).toMatchObject({ converged: false, carriesPercent: 97 });
  });
});

describe("when the limits leave no solution, the reason says", () => {
  test("which generators are at them, and what the grid could carry otherwise", () => {
    const network = town({ pMw: 300, qMvar: 100 }, { ...HYDRO, minQMvar: -5, maxQMvar: 5 });
    expect(reasonFor(network)).toMatch(
      /^The grid can carry only about \d\d% of this load \(300 MW, 290 MW of it from external grids\)\. Above that the voltage collapses, first at bus "Town", where it is 0\.\d+ pu by then\. The largest voltage difference is across Line "\w+"\. Generator "Hydro" is at a reactive limit by then\. Without minQMvar and maxQMvar it could carry all of it\.$/,
    );
    network.loads.update("Town load", { pMw: 900 });
    expect(reasonFor(network)).toMatch(/ Without minQMvar and maxQMvar it could carry about \d\d%\. /);
  });

  test("nothing about limits that make no difference", () => {
    const network = town({ pMw: 900, qMvar: 100 }, { ...HYDRO, minQMvar: -5000, maxQMvar: 5000 });
    expect(reasonFor(network)).not.toContain("QMvar");
  });

  test("which limits to check if there is none even without load", () => {
    expect(reasonFor(town(LOAD, { ...HYDRO, minQMvar: -300, maxQMvar: -200 }))).toBe(
      'There is no solution even without load. Check minQMvar and maxQMvar of Generator "Hydro", first at bus "Town".',
    );
  });
});

test("limits in the wrong order are refused", () => {
  expect(() => town(LOAD, { ...HYDRO, minQMvar: 5, maxQMvar: -5 })).toThrow(
    new NetworkError('Generator "Hydro": minQMvar (5) is above maxQMvar (-5).'),
  );
});
