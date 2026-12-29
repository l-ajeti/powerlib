import { describe, expect, test } from "vitest";
import { Network, NetworkError, runPowerFlow, type ThreeWindingTransformerInput, type TransformerInput } from "../../src/index.ts";
import { readVectorGroup } from "../../src/network/vector-group.ts";

const NAMEPLATE = { snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.4 };
const THREE = {
  snHvMva: 40, snMvMva: 25, snLvMva: 15, vnHvKv: 110, vnMvKv: 20, vnLvKv: 10, vkHvPercent: 10, vkMvPercent: 6, vkLvPercent: 17,
  vkrHvPercent: 0.3, vkrMvPercent: 0.2, vkrLvPercent: 0.4,
};

function withTransformer(input: Partial<TransformerInput>): Network {
  const network = new Network();
  network.addBus({ name: "High", vnKv: 20 });
  network.addBus({ name: "Low", vnKv: 0.4 });
  network.addExternalGrid({ bus: "High" });
  network.addTransformer({ name: "T", hvBus: "High", lvBus: "Low", ...(input.stdType ? {} : NAMEPLATE), ...input });
  return network;
}
function withThreeWindings(input: Partial<ThreeWindingTransformerInput>): Network {
  const network = new Network();
  for (const [name, vnKv] of [["High", 110], ["Medium", 20], ["Low", 10]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ bus: "High" });
  network.addThreeWindingTransformer({ name: "T", hvBus: "High", mvBus: "Medium", lvBus: "Low", ...THREE, ...input });
  return network;
}

describe("the name of a connection", () => {
  test.each<[string, string[], Array<number | undefined>, boolean]>([
    ["Dyn5", ["d", "yn"], [0, 150], false],
    ["dyn11", ["d", "yn"], [0, 330], false],
    ["D, yn 5", ["d", "yn"], [0, 150], false],
    ["YN/d5", ["yn", "d"], [0, 150], false],
    ["Yzn5", ["y", "zn"], [0, 150], false],
    ["Yy", ["y", "y"], [0, undefined], false],
    ["YNyn12", ["yn", "yn"], [0, 0], false],
    // A delta winding inside, without a bus of its own.
    ["YNyn0d5", ["yn", "yn"], [0, 0], true],
    ["YNyn0+d", ["yn", "yn"], [0, 0], true],
    ["YNyn(d)", ["yn", "yn"], [0, undefined], true],
    // An autotransformer.
    ["YNa0", ["yn", "yn"], [0, 0], false],
    ["YNa0d11", ["yn", "yn"], [0, 0], true],
  ])("%s for two windings", (name, windings, shiftDegree, hasInnerDelta) => {
    expect(readVectorGroup(name, 2)).toEqual({ windings, shiftDegree, hasInnerDelta });
  });

  test.each<[string, string[], Array<number | undefined>]>([
    ["YNyn0d5", ["yn", "yn", "d"], [0, 0, 150]],
    ["YN,yn0,yn0", ["yn", "yn", "yn"], [0, 0, 0]],
    ["YNa0d11", ["yn", "yn", "d"], [0, 0, 330]],
    ["Ddy", ["d", "d", "y"], [0, undefined, undefined]],
    // With the 0 of the first winding.
    ["YN0yn0d5", ["yn", "yn", "d"], [0, 0, 150]],
    ["D0d0d0", ["d", "d", "d"], [0, 0, 0]],
  ])("%s for three windings", (name, windings, shiftDegree) => {
    expect(readVectorGroup(name, 3)).toEqual({ windings, shiftDegree, hasInnerDelta: false });
  });

  test.each<[string, 2 | 3]>([
    ["", 2], ["Dyn13", 2], ["Dyn555", 2], ["D", 2], ["5", 2], ["star", 2], ["Da0", 2], ["Ya0", 2], ["a0yn", 2], ["YNyn0y0", 2],
    ["Dyn5", 3], ["YNyn0d5d5", 3], ["YNyn0d13", 3],
    // Once, a 0 meant that the star point can be earthed.
    ["Y0d11", 2], ["Y0y0d5", 3], ["YN5d0", 2],
  ])('"%s" makes no sense for %s windings', (name, count) => expect(readVectorGroup(name, count)).toBeUndefined());
});

describe("vectorGroup", () => {
  const shift = (input: Partial<TransformerInput>): number => withTransformer(input).transformers.get("T").shiftDegree;

  test("also sets the phase shift, if that is not given", () => {
    expect(shift({ vectorGroup: "Dyn5" })).toBe(150);
    expect(shift({ vectorGroup: "Dyn" })).toBe(0);
    expect(shift({ vectorGroup: "Dyn5", shiftDegree: 330 })).toBe(330);
    const { shiftMvDegree, shiftLvDegree } = withThreeWindings({ vectorGroup: "YNyn0d5" }).threeWindingTransformers.get("T");
    expect([shiftMvDegree, shiftLvDegree]).toEqual([0, 150]);
  });

  test("comes with a warning if it contradicts the phase shift", () => {
    const warnings = (input: Partial<TransformerInput>) => runPowerFlow(withTransformer(input)).warnings;
    const contradiction = 'Transformer "T": shiftDegree is 330, but the number in vectorGroup "Dyn5" stands for 150.';
    expect(warnings({ vectorGroup: "Dyn5", shiftDegree: 330 })).toEqual([contradiction]);
    for (const shiftDegree of [150, -210, 510]) expect(warnings({ vectorGroup: "Dyn5", shiftDegree })).toEqual([]);
    expect(warnings({ vectorGroup: "Dyn", shiftDegree: 330 })).toEqual([]);
    const three = withThreeWindings({ vectorGroup: "YNyn0d5", shiftLvDegree: 30 });
    expect(runPowerFlow(three).warnings).toEqual([
      'Three-winding transformer "T": shiftLvDegree is 30, but the number in vectorGroup "YNyn0d5" stands for 150.',
    ]);
  });

  test("has to make sense", () => {
    expect(() => withTransformer({ vectorGroup: "Dyn 15" })).toThrow(
      new NetworkError('Transformer "T": vectorGroup must say how both windings are connected, such as "Dyn5", got "Dyn 15".'),
    );
    expect(() => withThreeWindings({ vectorGroup: "Dyn5" })).toThrow(
      new NetworkError('Three-winding transformer "T": vectorGroup must say how all three windings are connected, such as "YNyn0d5", got "Dyn5".'),
    );
    expect(() => withTransformer({ vectorGroup: 5 as never })).toThrow("vectorGroup must be some text, got 5.");
  });
});
