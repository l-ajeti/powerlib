import { describe, expect, test } from "vitest";
import { Network } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { isDoubtful, isNoWorse } from "../../src/solver/is-doubtful.ts";
import { solveNewtonRaphson } from "../../src/solver/newton-raphson.ts";

/** A 20 kV cable and a transformer that turns the voltage by 150 degrees. */
const network = new Network();
for (const [name, vnKv] of [["Grid", 20], ["Station", 20], ["Town", 0.4]] as const) network.addBus({ name, vnKv });
network.addExternalGrid({ bus: "Grid" });
network.addLine({ fromBus: "Grid", toBus: "Station", lengthKm: 5, rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250 });
network.addTransformer({ hvBus: "Station", lvBus: "Town", stdType: "0.4 MVA 20/0.4 kV" });
network.addLoad({ bus: "Town", pMw: 0.3, qMvar: 0.1 });
const model = buildGridModel(network);
const solution = solveNewtonRaphson(model, 1e-10, 30);
const turned = (node: number, degrees: number) => solution.va.map((angle, i) => (i >= node ? angle + (degrees * Math.PI) / 180 : angle));

test("the usual solution is not doubtful, although the transformer turns the voltage", () => {
  expect(Math.cos(solution.va[2] - solution.va[1])).toBeLessThan(-0.8);
  expect(isDoubtful(model, solution)).toBe(false);
});

test.each([
  ["a voltage below half its nominal value", { vm: Float64Array.of(1, 0.98, 0.49) }, true],
  ["a low voltage above that", { vm: Float64Array.of(1, 0.98, 0.51) }, false],
  ["more than 90 degrees across the cable", { va: turned(1, 95) }, true],
  ["more than 90 degrees across the transformer", { va: turned(2, -95) }, true],
  ["85 degrees across the transformer", { va: turned(2, -85) }, false],
  ["a part of the grid with the wrong sign", { signs: Int8Array.of(1, 1, -1) }, true],
  ["a part of the grid without a known sign", { signs: Int8Array.of(1, 1, 0) }, true],
])("%s", (_case, change, expected) => {
  expect(isDoubtful(model, { ...solution, ...change })).toBe(expected);
});

test("what counts is whether a sign has changed, if there is a solution to compare with", () => {
  const other = { ...solution, signs: Int8Array.of(1, 1, -1) };
  expect(isDoubtful(model, other, other)).toBe(false);
  expect(isDoubtful(model, other, solution)).toBe(true);
  expect(isDoubtful(model, solution, other)).toBe(true);
});

describe("next to a known solution, a grid is under no more stress", () => {
  const with_ = (vmTown: number, degrees = 0) => ({ vm: Float64Array.of(1, 0.98, vmTown), va: turned(2, degrees) });
  test.each([
    ["if nothing is different", with_(1), with_(1), true],
    ["if a voltage is a little lower", with_(0.91), with_(1), true],
    ["but not if it is much lower", with_(0.89), with_(1), false],
    ["if it is much higher", with_(1), with_(0.7), true],
    ["if an angle is a little larger", with_(1, 15), with_(1, 10), true],
    ["but not if it is much larger", with_(1, 17), with_(1, 10), false],
    ["nor if it is much larger in the other direction", with_(1, -20), with_(1, 10), false],
    ["if it is much smaller", with_(1, 5), with_(1, 80), true],
    ["if a whole region turns bit by bit", { vm: solution.vm, va: solution.va.map((angle, i) => angle + 0.09 * i) }, solution, true],
    ["but never with a voltage below half the nominal one", with_(0.49), with_(0.52), false],
    ["nor with more than 90 degrees across a transformer", with_(1, 95), with_(1, 92), false],
  ])("%s", (_case, solution, known, expected) => {
    expect(isNoWorse(model, solution, known)).toBe(expected);
  });
});
