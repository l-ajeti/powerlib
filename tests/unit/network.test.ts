import { describe, expect, test } from "vitest";
import { type LineInput, Network, NetworkError, runPowerFlow } from "../../src/index.ts";

const CABLE = { lengthKm: 3, rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261 };

function twoBuses() {
  const network = new Network();
  const from = network.addBus({ vnKv: 20 });
  const to = network.addBus({ vnKv: 20, name: "Main street" });
  network.addExternalGrid({ bus: from });
  const line = network.addLine({ fromBus: from, toBus: to, ...CABLE });
  const load = network.addLoad({ bus: to, pMw: 2, qMvar: 0.5 });
  return { network, from, to, line, load };
}

describe("input errors name the equipment and the field", () => {
  const { network, from, to } = twoBuses();
  const line = (changes: Partial<LineInput>) => () =>
    network.addLine({ name: "L7", fromBus: from, toBus: to, ...CABLE, ...changes });

  test.each([
    ["no length", line({ lengthKm: 0 }), 'Line 1 ("L7"): lengthKm must be greater than 0, got 0.'],
    ["not a number", line({ xOhmPerKm: NaN }), 'Line 1 ("L7"): xOhmPerKm must be a number, got NaN.'],
    ["same bus twice", line({ toBus: from }), 'Line 1 ("L7"): fromBus and toBus are both bus 0.'],
    ["no impedance", line({ rOhmPerKm: 0, xOhmPerKm: 0 }), 'Line 1 ("L7"): rOhmPerKm and xOhmPerKm cannot both be 0.'],
    ["unknown bus", () => network.addLoad({ bus: 9 as typeof from, pMw: 1 }), "Load 1: bus refers to bus 9, which does not exist."],
    ["swapped limits", () => network.addGenerator({ bus: to, pMw: 1, minQMvar: 5, maxQMvar: -5 }), "Generator 0: minQMvar (5) is above maxQMvar (-5)."],
    ["bad voltage", () => network.addBus({ vnKv: -20 }), "Bus 2: vnKv must be greater than 0, got -20."],
  ])("%s", (_case, action, message) => {
    expect(action).toThrow(new NetworkError(message));
  });

  test("a rejected item is not added", () => {
    expect([network.lines.size, network.loads.size, network.generators.size]).toEqual([1, 1, 0]);
  });
});

test("changing a load changes the result", () => {
  const { network, to, load } = twoBuses();
  const before = runPowerFlow(network);
  network.loads.update(load, { pMw: 4 });
  const after = runPowerFlow(network);
  if (!before.converged || !after.converged) throw new Error("should converge");
  expect(network.loads.get(load)).toMatchObject({ pMw: 4, qMvar: 0.5 });
  expect(after.bus(to).vmPu).toBeLessThan(before.bus(to).vmPu);
});

test("an impossible load is reported, not thrown", () => {
  const { network, load } = twoBuses();
  network.loads.update(load, { pMw: 5000 });
  const result = runPowerFlow(network);
  expect(result.converged).toBe(false);
  if (!result.converged) expect(result.reason).toMatch(/bus 1 \("Main street"\) is still off by \d+ MVA\. The grid may not be able to carry this load/);
});

test("a network without an external grid is refused", () => {
  const network = new Network();
  network.addBus({ vnKv: 20 });
  expect(() => runPowerFlow(network)).toThrow("needs at least one external grid");
});

test("a bus without supply is marked instead of breaking the calculation", () => {
  const { network, to } = twoBuses();
  const island = network.addBus({ vnKv: 20 });
  network.addLoad({ bus: island, pMw: 1 });
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  expect(result.bus(to).energised).toBe(true);
  expect(result.bus(island)).toMatchObject({ energised: false, vmPu: 0, pMw: 0 });
});

test("another engine can be plugged in", () => {
  const { network } = twoBuses();
  const answer = { converged: false, code: "singular", reason: "stub", iterations: 0, maxMismatchMva: 0 } as const;
  expect(runPowerFlow(network, { engine: { solve: () => answer } })).toBe(answer);
});
