import { expect, test } from "vitest";
import { Network } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { isDoubtful } from "../../src/solver/is-doubtful.ts";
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
