import { describe, expect, test } from "vitest";
import { type LoadInput, Network, NetworkError, runPowerFlow, type TransformerInput } from "../../src/index.ts";

// No iron losses and no no-load current, so the nameplate gives the answers directly.
const NAMEPLATE = { snMva: 25, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.4 };
const SHIFTER = { tapChangerType: "Ideal", tapStepDegree: 2 } as const;
const OLTC = { tapSide: "hv", tapMin: -9, tapMax: 9, tapStepPercent: 1.5 } as const;

function substation(options: Partial<TransformerInput> = {}) {
  const network = new Network();
  network.addBus({ name: "110 kV", vnKv: 110 });
  network.addBus({ name: "20 kV", vnKv: 20 });
  network.addExternalGrid({ bus: "110 kV" });
  network.addTransformer({ name: "T1", hvBus: "110 kV", lvBus: "20 kV", ...NAMEPLATE, ...options });
  return network;
}

function solve(options: Partial<TransformerInput>, load?: Omit<LoadInput, "bus">) {
  const network = substation(options);
  if (load) network.addLoad({ bus: "20 kV", ...load });
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  return { low: result.bus("20 kV"), transformer: result.transformer("T1"), totals: result.totals };
}

describe("without load, the winding ratio sets the voltage", () => {
  test.each<[string, Partial<TransformerInput>, number, number]>([
    ["rated voltages like the buses", {}, 1, 0],
    ["other rated voltages", { vnHvKv: 115, vnLvKv: 21 }, (110 / 115) * (21 / 20), 0],
    ["phase shift", { shiftDegree: 150 }, 1, -150],
    ["more turns on the high-voltage side", { tapSide: "hv", tapPos: 2, tapStepPercent: 1.5 }, 1 / 1.03, 0],
    ["more turns on the low-voltage side", { tapSide: "lv", tapPos: 2, tapStepPercent: 1.5 }, 1.03, 0],
    ["neutral position other than 0", { tapSide: "hv", tapPos: 5, tapNeutral: 7, tapStepPercent: 2.5 }, 1 / 0.95, 0],
    ["position left at neutral", { tapSide: "hv", tapNeutral: 7, tapStepPercent: 2.5 }, 1, 0],
    ["phase shifter, high-voltage side", { ...SHIFTER, tapSide: "hv", tapPos: 3 }, 1, -6],
    ["phase shifter, low-voltage side", { ...SHIFTER, tapSide: "lv", tapPos: 3 }, 1, 6],
    [
      "voltage added at a right angle",
      { tapSide: "hv", tapPos: 4, tapStepPercent: 2.5, tapStepDegree: 90 },
      1 / Math.hypot(1, 0.1),
      (-Math.atan(0.1) * 180) / Math.PI,
    ],
  ])("%s", (_case, options, vmPu, vaDegree) => {
    const { low } = solve(options);
    expect(low.vmPu).toBeCloseTo(vmPu, 9);
    expect(low.vaDegree).toBeCloseTo(vaDegree, 7);
  });
});

describe("the nameplate means what it says", () => {
  test("without load it draws its iron losses and no-load current", () => {
    const { transformer } = solve({ pfeKw: 14, i0Percent: 0.07 });
    expect(transformer.pHvMw).toBeCloseTo(0.014, 5);
    expect(transformer.loadingPercent).toBeCloseTo(0.07, 4);
    expect(transformer.qHvMvar).toBeGreaterThan(0);
    expect(solve({ i0Percent: -0.07 }).transformer.qHvMvar).toBeLessThan(0);
  });

  test("under load it loses the short-circuit share of its rating", () => {
    const { transformer, totals } = solve({}, { pMw: 20, qMvar: 8 });
    const share = (transformer.loadingPercent / 100) ** 2 * NAMEPLATE.snMva;
    expect(transformer.plMw).toBeCloseTo(0.004 * share, 9);
    expect(transformer.qlMvar).toBeCloseTo(Math.sqrt(0.12 ** 2 - 0.004 ** 2) * share, 9);
    expect(totals.lossesMw).toBe(transformer.plMw);
  });

  test("two units in parallel equal one of twice the size", () => {
    const load = { pMw: 30, qMvar: 10 };
    const two = solve({ pfeKw: 14, i0Percent: 0.07, parallel: 2 }, load);
    const one = solve({ pfeKw: 28, i0Percent: 0.07, snMva: 50 }, load);
    expect(two.low.vmPu).toBeCloseTo(one.low.vmPu, 12);
    expect(two.transformer.loadingPercent).toBeCloseTo(one.transformer.loadingPercent, 9);

    const derated = solve({ df: 0.5 }, load).transformer.loadingPercent;
    expect(derated).toBeCloseTo(2 * solve({}, load).transformer.loadingPercent, 9);
  });
});

describe("input errors", () => {
  const NO_EFFECT = "tapPos (2) has no effect without tapSide and";
  test.each<[string, Partial<TransformerInput>, string]>([
    ["mistyped bus", { lvBus: "20kV" }, 'lvBus must be an existing bus, got "20kV". Closest names: "20 kV", "110 kV".'],
    ["same bus twice", { lvBus: "110 kV" }, "hvBus and lvBus are the same bus."],
    ["resistance above impedance", { vkrPercent: 13 }, "vkrPercent (13) cannot be larger than vkPercent (12)."],
    ["no impedance", { vkPercent: 0, vkrPercent: 0 }, "vkPercent cannot be 0."],
    ["unknown side", { tapSide: "HV" as "hv" }, 'tapSide must be "hv" or "lv", got "HV".'],
    [
      "unknown tap changer",
      { tapChangerType: "Symmetrical" as "Ratio" },
      'tapChangerType must be "Ratio" or "Ideal", got "Symmetrical".',
    ],
    ["tap without a side", { tapPos: 2, tapStepPercent: 1.5 }, `${NO_EFFECT} tapStepPercent.`],
    ["tap without a step", { tapPos: 2, tapSide: "hv" }, `${NO_EFFECT} tapStepPercent.`],
    ["phase shifter without an angle", { tapPos: 2, tapSide: "hv", tapChangerType: "Ideal" }, `${NO_EFFECT} tapStepDegree.`],
    [
      "phase shifter with a voltage step",
      { tapSide: "hv", tapChangerType: "Ideal", tapStepPercent: 1.5 },
      'tapChangerType "Ideal" only shifts the phase, so it needs tapStepDegree instead of tapStepPercent.',
    ],
    ["tap too high", { ...OLTC, tapPos: 10 }, "tapPos (10) is above tapMax (9)."],
    ["tap too low", { ...OLTC, tapPos: -10 }, "tapPos (-10) is below tapMin (-9)."],
  ])("%s", (_case, options, message) => {
    expect(() => substation(options)).toThrow(new NetworkError(`Transformer "T1": ${message}`));
  });
});
