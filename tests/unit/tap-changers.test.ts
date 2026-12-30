import { describe, expect, test, vi } from "vitest";
import {
  builtInEngine, type GridInput, Network, NetworkError, type PowerFlowOptions, runOutages, runPowerFlow, summarize,
  summarizeOutages, summarizeVariants, type ThreeWindingTransformerInput, type TransformerInput,
} from "../../src/index.ts";

// No iron losses and no no-load current. Without load, the taps alone set the voltage: 1 / (1 + 0.015 * tapPos).
const NAMEPLATE = { snMva: 25, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.4 };
const TAPS = { tapSide: "hv", tapMin: -9, tapMax: 9, tapStepPercent: 1.5 } as const;
const BAND = { controlSide: "lv", vmLowerPu: 1.03, vmUpperPu: 1.05 } as const;

function substation(options: Partial<TransformerInput> = {}, more: Partial<GridInput> = {}): Network {
  return Network.fromJSON({
    buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }],
    externalGrids: [{ name: "Grid", bus: "High" }],
    ...more,
    transformers: [{ name: "T1", hvBus: "High", lvBus: "Low", ...NAMEPLATE, ...TAPS, ...BAND, ...options }, ...(more.transformers ?? [])],
  });
}

function solve(network: Network, options: PowerFlowOptions = {}) {
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  return { result, warnings: result.warnings, taps: result.transformers.map(({ tapPos }) => tapPos) };
}

describe("taps that move by themselves", () => {
  test("stop at the first position with a voltage in the band, and leave the network as it was", () => {
    const network = substation();
    const { result, warnings, taps } = solve(network);
    expect(taps).toEqual([-2]);
    expect(result.bus("Low").vmPu).toBeCloseTo(1 / 0.97, 9);
    expect(warnings).toEqual([]);
    expect(network.transformers.get("T1").tapPos).toBe(0);
    // From the other side, it is another position. The voltage is fine with both.
    const other = solve(substation({ tapPos: -9 }));
    expect(other.taps).toEqual([-3]);
    expect(other.result.bus("Low").vmPu).toBeCloseTo(1 / 0.955, 9);
  });

  test.each<[string, Partial<TransformerInput>, number]>([
    ["at low voltage, more taps raise it", { tapSide: "lv" }, 2],
    ["with negative steps, it is the other way round", { tapStepPercent: -1.5 }, 2],
    ["also if they turn by half a circle", { tapStepDegree: 180 }, 2],
    ["steps that also turn the voltage", { tapStepDegree: 30 }, -3],
    ["positions between two taps, as from other programs", { tapPos: 0.5 }, -2.5],
  ])("%s", (_, options, expected) => {
    expect(solve(substation(options)).taps).toEqual([expected]);
  });

  test("can also hold the voltage at high voltage, if the power comes from the other side", () => {
    const externalGrids = [{ bus: "Low" }];
    expect(solve(substation({ controlSide: "hv" }, { externalGrids })).taps).toEqual([2]);
    expect(solve(substation({ controlSide: "hv", tapSide: "lv" }, { externalGrids })).taps).toEqual([-2]);
  });

  test("work together, from high to low voltage", () => {
    const network = substation({}, {
      buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }, { name: "Street", vnKv: 0.4 }],
      transformers: [{
        name: "T2", hvBus: "Low", lvBus: "Street", stdType: "0.4 MVA 20/0.4 kV", tapPos: 2, controlSide: "lv", vmLowerPu: 0.99, vmUpperPu: 1.02,
      }],
      loads: [{ bus: "Low", pMw: 15, qMvar: 5 }, { bus: "Street", pMw: 0.2 }],
    });
    const { result, warnings, taps } = solve(network);
    expect(warnings).toEqual([]);
    for (const [bus, low, high] of [["Low", 1.03, 1.05], ["Street", 0.99, 1.02]] as const) {
      expect(result.bus(bus).vmPu).toBeGreaterThan(low);
      expect(result.bus(bus).vmPu).toBeLessThan(high);
    }
    // The same positions, given from the start, give the same voltages.
    const [first, second] = taps;
    network.transformers.update("T1", { tapPos: first });
    network.transformers.update("T2", { tapPos: second });
    const again = solve(network, { moveTaps: false });
    expect(again.taps).toEqual(taps);
    expect(again.result.bus("Street").vmPu).toBeCloseTo(result.bus("Street").vmPu, 8);
  });

  test("have three windings to choose from", () => {
    const solveThree = (options: Partial<ThreeWindingTransformerInput>) => {
      const network = new Network();
      for (const [name, vnKv] of [["High", 110], ["Middle", 20], ["Low", 10]] as const) network.addBus({ name, vnKv });
      network.addExternalGrid({ bus: "High" });
      network.addThreeWindingTransformer({
        name: "T", hvBus: "High", mvBus: "Middle", lvBus: "Low", stdType: "63/25/38 MVA 110/20/10 kV", ...TAPS, ...options,
      });
      const result = runPowerFlow(network);
      if (!result.converged) throw new Error(result.reason);
      return { tap: result.threeWindingTransformer("T").tapPos, middle: result.bus("Middle").vmPu, low: result.bus("Low").vmPu };
    };
    const band = { vmLowerPu: 1.03, vmUpperPu: 1.05 };
    expect(solveThree({ controlSide: "lv", ...band })).toEqual({ tap: -2, middle: expect.closeTo(1.031, 2), low: expect.closeTo(1.031, 2) });
    expect(solveThree({ controlSide: "mv", ...band }).tap).toBe(-2);
    expect(solveThree({ controlSide: "mv", tapSide: "mv", ...band })).toEqual({ tap: 3, middle: expect.closeTo(1.045, 2), low: expect.closeTo(1, 2) });
  });

  test("stay where they are if that is asked for", () => {
    const { taps, warnings, result } = solve(substation(), { moveTaps: false });
    expect([taps, warnings, result.bus("Low").vmPu]).toEqual([[0], [], expect.closeTo(1, 9)]);
  });

  test("also stay without a controlSide, so that taking it away is enough to stop them", () => {
    const network = substation();
    network.transformers.update("T1", { controlSide: undefined });
    expect(solve(network)).toMatchObject({
      taps: [0],
      warnings: ['Transformer "T1": the taps stay at 0, because vmLowerPu and vmUpperPu do nothing without controlSide.'],
    });
  });

  test("also move with another engine, which gets a grid of its own each time", () => {
    const solved: Network[] = [];
    const engine = { solve: vi.fn((network: Network, options: PowerFlowOptions) => {
      solved.push(network);
      return builtInEngine.solve(network, options);
    }) };
    expect(solve(substation(), { engine }).taps).toEqual([-2]);
    expect(solved.map(({ transformers }) => transformers.get("T1").tapPos)).toEqual([0, -1, -2]);
    expect(engine.solve).toHaveBeenCalledTimes(3);
  });
});

test("engines from before powerlib 0.4 return no positions, which counts as unchanged", () => {
  const engine = {
    solve(network: Network, options: PowerFlowOptions) {
      const result = builtInEngine.solve(network, options);
      if (!result.converged) return result;
      return { ...result, transformers: result.transformers.map(({ tapPos: _, ...others }) => others as (typeof result.transformers)[number]) };
    },
  };
  const network = substation({ tapPos: -2 }, { lines: [], loads: [{ bus: "Low", pMw: 1 }] });
  const [outage] = runOutages(network, ["transformers"], { engine });
  expect(outage.network.transformers.get("T1").tapPos).toBe(-2);
});

describe("taps that cannot bring the voltage into the band", () => {
  test("stop at their end", () => {
    const { taps, warnings } = solve(substation({ vmLowerPu: 1.2, vmUpperPu: 1.3 }));
    expect(taps).toEqual([-9]);
    expect(warnings).toEqual([
      'Transformer "T1": the voltage at bus "Low" is 1.1561 pu, below vmLowerPu 1.2, although the taps are at tapMin -9.',
    ]);
    expect(solve(substation({ vmLowerPu: 0.7, vmUpperPu: 0.8 })).warnings).toEqual([
      'Transformer "T1": the voltage at bus "Low" is 0.8811 pu, above vmUpperPu 0.8, although the taps are at tapMax 9.',
    ]);
  });

  test("stay at the best position if the band is narrower than a step", () => {
    const hint = "One step is 1.5%, so the two have to be further apart.";
    const narrow = (vmLowerPu: number, vmUpperPu: number) => solve(substation({ vmLowerPu, vmUpperPu }));
    const lower = narrow(1.032, 1.045);
    expect(lower.taps).toEqual([-2]);
    expect(lower.warnings).toEqual([
      `Transformer "T1": no tap keeps the voltage at bus "Low" between vmLowerPu 1.032 and vmUpperPu 1.045. At tap -2, it is 1.0309 pu. ${hint}`,
    ]);
    const upper = narrow(1.034, 1.046);
    expect(upper.taps).toEqual([-3]);
    expect(upper.warnings).toEqual([
      `Transformer "T1": no tap keeps the voltage at bus "Low" between vmLowerPu 1.034 and vmUpperPu 1.046. At tap -3, it is 1.0471 pu. ${hint}`,
    ]);
  });

  test("do not keep others from settling", () => {
    // T1 goes back and forth, while T2 needs many more steps.
    const network = substation({ vmLowerPu: 1.032, vmUpperPu: 1.045 }, {
      buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }, { name: "Other", vnKv: 20 }],
      transformers: [{ name: "T2", hvBus: "High", lvBus: "Other", ...NAMEPLATE, ...TAPS, ...BAND, vmLowerPu: 0.92, vmUpperPu: 0.94, tapPos: -9 }],
    });
    const { taps, warnings } = solve(network);
    expect(taps).toEqual([-2, 5]);
    expect(warnings).toHaveLength(1);
  });

  test("do not move next to an external grid, which holds the voltage anyway", () => {
    const wrongSide = 'controlSide is the side whose voltage the taps should keep, usually "lv".';
    expect(solve(substation({ controlSide: "hv" }))).toMatchObject({
      taps: [0],
      warnings: [`Transformer "T1": its taps cannot change the voltage at bus "High", because External grid "Grid" holds 1.0000 pu there. ${wrongSide}`],
    });
    const buses = [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }, { name: "Next to it", vnKv: 20 }];
    const switches = [{ bus: "Low", toBus: "Next to it" }];
    const externalGrids = [{ name: "Grid", bus: "High" }, { name: "Other", bus: "Next to it" }];
    expect(solve(substation({}, { buses, switches, externalGrids })).warnings).toEqual([
      'Transformer "T1": its taps cannot change the voltage at bus "Low", because External grid "Other" holds 1.0000 pu there.',
    ]);
    const generators = [{ name: "Plant", bus: "Low", pMw: 0, slack: true }];
    expect(solve(substation({}, { generators }))).toMatchObject({ taps: [0], warnings: [expect.stringContaining('Generator "Plant" holds 1.0000 pu there')] });
    // Inside the band, there is nothing to say.
    expect(solve(substation({ controlSide: "hv", vmLowerPu: 1, vmUpperPu: 1.01 })).warnings).toEqual([]);
  });

  test("go to their end if a generator holds another voltage, until it reaches a limit", () => {
    const generators = [{ name: "Plant", bus: "Low", pMw: 1, minQMvar: -5, maxQMvar: 5 }];
    const network = substation({}, { generators });
    const next = substation({}, {
      generators: [{ ...generators[0], bus: "Next to it" }],
      buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }, { name: "Next to it", vnKv: 20 }],
      switches: [{ bus: "Low", toBus: "Next to it" }],
    });
    for (const { taps, warnings } of [solve(network), solve(next)]) {
      expect(taps).toEqual([-9]);
      expect(warnings.at(-1)).toBe(
        'Transformer "T1": the voltage at bus "Low" is 1.0000 pu, below vmLowerPu 1.03, although the taps are at tapMin -9. Generator "Plant" holds it there.',
      );
    }
    const limited = solve(network, { enforceReactiveLimits: true });
    expect(limited.result.generator("Plant").limitedBy).toBe("minQMvar");
    expect(limited.warnings).toEqual([]);
    expect(limited.result.bus("Low").vmPu).toBeGreaterThan(1.03);
  });

  test("stay if the transformer is off, open at one end or has no supply", () => {
    const buses = [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }];
    const other = { name: "T2", hvBus: "High", lvBus: "Low", ...NAMEPLATE };
    expect(solve(substation({ inService: false }, { transformers: [other] }))).toMatchObject({ taps: [0, 0], warnings: [] });
    for (const bus of ["High", "Low"]) {
      const switches = [{ bus, transformer: "T1", closed: false }];
      expect(solve(substation({}, { transformers: [other], switches }))).toMatchObject({ taps: [0, 0], warnings: [] });
    }
    const island = substation({ hvBus: "Far high", lvBus: "Far low" }, { buses: [...buses, { name: "Far high", vnKv: 110 }, { name: "Far low", vnKv: 20 }] });
    expect(solve(island)).toMatchObject({ taps: [0], warnings: [expect.stringContaining("no voltage")] });
  });
});

test("if the voltage collapses on the way, the reason names the taps that moved", () => {
  // The heaters behind the transformer draw more with every step, until the long line cannot carry all of it.
  const network = Network.fromJSON({
    buses: [{ name: "Grid", vnKv: 110 }, { name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }],
    externalGrids: [{ bus: "Grid" }],
    lines: [{ fromBus: "Grid", toBus: "High", lengthKm: 100, rOhmPerKm: 0.06, xOhmPerKm: 0.4, cNfPerKm: 9 }],
    transformers: [{ name: "T1", hvBus: "High", lvBus: "Low", ...NAMEPLATE, ...TAPS, controlSide: "lv", vmLowerPu: 1, vmUpperPu: 1.02 }],
    loads: [{ name: "Mill", bus: "High", pMw: 123 }],
    shunts: [{ name: "Heaters", bus: "Low", pMw: 15, qMvar: 0 }],
  });
  expect(solve(network, { moveTaps: false }).taps).toEqual([0]);
  const result = runPowerFlow(network);
  if (result.converged) throw new Error("should have no solution");
  expect(result.reason).toMatch(/^The grid can carry only about \d+% of this load .* Before that, taps had moved: Transformer "T1" from 0 to -\d\.$/);
});

describe("outages", () => {
  const network = substation({}, {
    transformers: [{ name: "T2", hvBus: "High", lvBus: "Low", ...NAMEPLATE, ...TAPS, ...BAND }],
    loads: [{ bus: "Low", pMw: 20, qMvar: 8 }],
  });
  const whole = solve(network);

  test.each<[string, PowerFlowOptions]>([["powerlib's own engine", {}], ["another engine", { engine: builtInEngine }]])(
    "keep the taps that the whole grid has ended with, with %s", (_, options) => {
      const outages = [...runOutages(network, ["transformers"], options)];
      expect(whole.taps[0]).toBeLessThan(-1);
      expect(outages).toHaveLength(2);
      for (const { result, network: without } of outages) {
        if (!result.converged) throw new Error(result.reason);
        expect(result.transformers.map(({ tapPos }) => tapPos)).toEqual(whole.taps);
        expect(Array.from(without.transformers, ({ tapPos }) => tapPos)).toEqual(whole.taps);
        expect(result.bus("Low").vmPu).toBeLessThan(whole.result.bus("Low").vmPu);
      }
      expect(Array.from(network.transformers, ({ tapPos }) => tapPos)).toEqual([0, 0]);
    },
  );

  test("say so in their summary", () => {
    const text = summarizeOutages(runOutages(network, ["transformers"]), { network, result: whole.result });
    expect(text).toContain("\nAutomatic tap changers stay where they were before the outage, because they need a while to react.\n");
    expect(text).not.toContain("tap position");
  });
});

describe("the summary", () => {
  test("says which taps have moved, and which voltage that gives", () => {
    const network = substation({}, {
      buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }, { name: "Other", vnKv: 20 }],
      transformers: [{ hvBus: "High", lvBus: "Other", ...NAMEPLATE, ...TAPS, ...BAND, tapPos: -3 }],
    });
    const { result } = solve(network);
    const text = summarize(network, result);
    expect(text).toContain(
      '\nAutomatic tap changers: Transformer "T1" moved from tap 0 to -2, with 1.0309 pu at Low; Transformer 1 (High to Other) stays at tap -3, with 1.0471 pu at Other.\n',
    );
    expect(text).not.toContain("position before");
    expect(summarize(network, result, { show: ["tapChangers"] })).toBe(`${text}

automatic tap changer, tap position, position before, voltage pu, bus with this voltage
T1, -2, 0, 1.0309, Low
High to Other, -3, -3, 1.0471, Other`);
  });

  test("only counts them if there are many", () => {
    const names = Array.from({ length: 8 }, (_, i) => `Low ${i + 2}`);
    const network = substation({ tapPos: -2 }, {
      buses: [{ name: "High", vnKv: 110 }, { name: "Low", vnKv: 20 }, ...names.map((name) => ({ name, vnKv: 20 }))],
      transformers: names.map((lvBus, i) => ({ name: `T${i + 2}`, hvBus: "High", lvBus, ...NAMEPLATE, ...TAPS, ...BAND })),
    });
    expect(summarize(network, solve(network).result)).toContain('\nAutomatic tap changers: 8 of 9 moved. Put "tapChangers" in show to see them.\n');
  });

  test("compares their positions in variants, if they differ", () => {
    const variant = (name: string, pMw: number) => {
      const network = substation({}, { loads: [{ bus: "Low", pMw, qMvar: pMw / 3 }] });
      return { name, notes: [`${pMw} MW`], network, result: runPowerFlow(network) };
    };
    const text = summarizeVariants([variant("low", 1), variant("high", 24)]);
    expect(text).toMatch(/\n\ntap position \| T1\nlow \| -3\nhigh \| -5$/);
    expect(summarizeVariants([variant("a", 1), variant("b", 1.1)])).not.toContain("tap position");
    expect(summarizeVariants([variant("a", 1), variant("b", 1.1)], { show: ["tapChangers"] })).toContain("\ntap position | T1\na | -3\nb | -3");
  });

  test("compares them with taps that somebody has set", () => {
    const variant = (name: string, options: Partial<TransformerInput>) => {
      const network = substation(options, { loads: [{ bus: "Low", pMw: 1 }] });
      return { name, notes: [], network, result: runPowerFlow(network) };
    };
    const variants = [
      variant("moves", {}), variant("held", { controlSide: undefined, tapPos: 2 }), variant("out", { inService: false }),
    ];
    expect(summarizeVariants(variants)).toMatch(/\n\ntap position \| T1\nmoves \| -2\nheld \| 2\nout \| -$/);
    // Nobody asked about taps that nothing moves.
    expect(summarizeVariants(variants.slice(1))).not.toContain("tap position");
  });
});

describe("input errors", () => {
  const problemsOf = (options: Partial<TransformerInput>): string => {
    try {
      runPowerFlow(substation(options));
    } catch (error) {
      if (error instanceof NetworkError) return error.message;
      throw error;
    }
    throw new Error("nothing was wrong");
  };

  test.each<[string, Partial<TransformerInput>, string]>([
    ["no band", { vmLowerPu: undefined, vmUpperPu: undefined }, "controlSide also needs vmLowerPu and vmUpperPu."],
    ["no range", { tapMin: undefined, tapMax: undefined }, "controlSide also needs tapMin and tapMax."],
    ["no steps", { tapStepPercent: undefined }, "controlSide also needs tapStepPercent."],
    ["a side that does not exist", { controlSide: "mv" as "lv" }, 'controlSide must be "hv" or "lv", got "mv".'],
    ["limits in the wrong order", { vmLowerPu: 1.05, vmUpperPu: 1.03 }, "vmLowerPu (1.05) has to be below vmUpperPu (1.03)."],
    [
      "taps that only shift the phase", { tapChangerType: "Ideal", tapStepPercent: undefined, tapStepDegree: 2 },
      'controlSide needs taps that change the voltage. With tapChangerType "Ideal", they only shift the phase.',
    ],
    ["taps that turn the voltage", { tapStepDegree: 90 }, "controlSide needs taps that change the voltage. With tapStepDegree 90, they mostly turn it."],
  ])("%s", (_, options, problem) => {
    expect(problemsOf(options)).toBe(`Transformer "T1": ${problem}`);
  });

  test("the voltages are shares, not kV or percent", () => {
    expect(problemsOf({ vmLowerPu: 20.2, vmUpperPu: 20.8 })).toBe(
      'Transformer "T1": vmLowerPu is 20.2. It is a share of the bus voltage, so 20.2 kV is 1.01.\n' +
        'Transformer "T1": vmUpperPu is 20.8. It is a share of the bus voltage, so 20.8 kV is 1.04.',
    );
    expect(problemsOf({ vmLowerPu: 101, vmUpperPu: 104 })).toContain("so 101% is 1.01.");
  });
});
