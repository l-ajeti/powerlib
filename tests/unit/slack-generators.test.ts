import { describe, expect, test } from "vitest";
import { type ConvergedPowerFlow, type GeneratorInput, Network, runOutages, runPowerFlow, summarize } from "../../src/index.ts";

/** A cable from a station to a village that needs 4 MW. */
function village(): Network {
  const network = new Network();
  network.addBus({ name: "Station", vnKv: 20 });
  network.addBus({ name: "Village", vnKv: 20 });
  network.addLine({ name: "Cable", fromBus: "Station", toBus: "Village", lengthKm: 6, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 });
  network.addLoad({ bus: "Village", pMw: 4, qMvar: 1 });
  return network;
}
const GAS = { name: "Gas engine", bus: "Station", vmPu: 1.02, pMw: 99, slack: true };

function solve(network: Network): ConvergedPowerFlow {
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  return result;
}

describe("a generator with slack", () => {
  test("supplies whatever power is missing, like an external grid", () => {
    const [withGrid, withGenerator] = [village(), village()];
    withGrid.addExternalGrid({ bus: "Station", vmPu: 1.02 });
    withGenerator.addGenerator(GAS);
    const [a, b] = [solve(withGrid), solve(withGenerator)];
    expect(b.buses).toEqual(a.buses);
    expect(b.totals).toEqual(a.totals);
    const { pMw, qMvar } = a.externalGrids[0];
    expect(b.generators).toEqual([{ id: 0, name: "Gas engine", pMw, qMvar, limitedBy: undefined }]);
    expect(b.warnings).toEqual([]);
    expect(summarize(withGenerator, b)).toContain('Generator "Gas engine" supplies 4.0');
  });

  test("shares that power with others at its bus", () => {
    const network = village();
    network.addExternalGrid({ bus: "Station", vmPu: 1.02 });
    const alone = solve(network).externalGrids[0];
    network.addGenerator(GAS);
    network.addGenerator({ bus: "Station", vmPu: 1.02, pMw: 1, minQMvar: 0.1, maxQMvar: 0.2 });
    const { externalGrids: [grid], generators: [gas, other] } = solve(network);
    expect(other).toMatchObject({ pMw: 1, qMvar: 0.2 });
    for (const { pMw, qMvar } of [grid, gas]) {
      expect(pMw).toBeCloseTo((alone.pMw - 1) / 2, 9);
      expect(qMvar).toBeCloseTo((alone.qMvar - 0.2) / 2, 9);
    }
  });

  test("holds the angle at another bus, too", () => {
    const network = village();
    network.addExternalGrid({ bus: "Station", vaDegree: 2 });
    network.addGenerator({ ...GAS, bus: "Village", vmPu: 1 });
    const { bus, generators: [gas], externalGrids: [grid] } = solve(network);
    expect([bus("Station").vaDegree, bus("Village").vaDegree]).toEqual([2, 0]);
    expect(gas.pMw + grid.pMw).toBeGreaterThan(4);
  });

  test("keeps its part of the grid running, but only while it is in service", () => {
    const network = village();
    network.addBus({ name: "Island", vnKv: 20 });
    network.addExternalGrid({ bus: "Station" });
    network.addGenerator({ ...GAS, bus: "Island" });
    expect(solve(network).bus("Island")).toMatchObject({ energised: true, vmPu: 1.02 });
    network.generators.update("Gas engine", { inService: false });
    expect(solve(network).bus("Island").energised).toBe(false);
    network.externalGrids.update(0 as never, { inService: false });
    expect(() => runPowerFlow(network)).toThrow("at least one external grid in service");
  });

  test("stays in service in every outage, because nothing would take its place", () => {
    const network = village();
    network.addGenerator(GAS);
    network.addGenerator({ name: "Mill", bus: "Village", vmPu: 1.01, pMw: 1 });
    expect(Array.from(runOutages(network, ["generators"]), ({ name }) => name)).toEqual(["Mill"]);
  });

  test("gets a warning beyond its limits", () => {
    const network = village();
    const limits: Partial<GeneratorInput> = { minQMvar: -0.1, maxQMvar: 0.1 };
    network.addGenerator({ ...GAS, ...limits });
    expect(solve(network).warnings).toEqual([expect.stringMatching(/"Gas engine".*maxQMvar/)]);
  });
});
