import { describe, expect, test } from "vitest";
import {
  changeGrid, type ConvergedPowerFlow, type GridInput, Network, NetworkError, runPowerFlow, summarize, summarizeVariants,
  threeWindingTransformerTypes, type ThreeWindingTransformerInput,
} from "../../src/index.ts";

// No iron losses and no no-load current, so the nameplate gives the answers directly.
const NAMEPLATE = {
  snHvMva: 63, snMvMva: 40, snLvMva: 25, vnHvKv: 110, vnMvKv: 20, vnLvKv: 10, vkHvPercent: 10.5, vkMvPercent: 6.5,
  vkLvPercent: 17.5, vkrHvPercent: 0.3, vkrMvPercent: 0.25, vkrLvPercent: 0.4,
};
const UNIT = { name: "T1", hvBus: "110 kV", mvBus: "20 kV", lvBus: "10 kV" };
type Options = Partial<ThreeWindingTransformerInput>;

const substation = (options: Options = {}, others: Partial<GridInput> = {}): GridInput => ({
  buses: [110, 20, 10].map((vnKv) => ({ name: `${vnKv} kV`, vnKv })),
  externalGrids: [{ name: "Grid", bus: "110 kV" }],
  threeWindingTransformers: [{ ...UNIT, ...NAMEPLATE, ...options }],
  ...others,
});

function solve(grid: GridInput): ConvergedPowerFlow {
  const result = runPowerFlow(Network.fromJSON(grid));
  if (!result.converged) throw new Error(result.reason);
  return result;
}

function messagesFor(grid: GridInput): readonly string[] {
  try {
    return runPowerFlow(Network.fromJSON(grid)).warnings;
  } catch (error) {
    if (error instanceof NetworkError) return error.problems;
    throw error;
  }
}

describe("without load, the winding ratios set the voltages", () => {
  const OLTC = { tapPos: 2, tapStepPercent: 1.5 };
  const SHIFTER = { tapChangerType: "Ideal", tapPos: 3, tapStepDegree: 2 } as const;
  const [size, angle] = [Math.hypot(1, 0.1), (Math.atan(0.1) * 180) / Math.PI];
  test.each<[string, Options, mv: [number, number], lv: [number, number]]>([
    ["rated voltages like the buses", {}, [1, 0], [1, 0]],
    ["other rated voltages", { vnHvKv: 115, vnMvKv: 21 }, [(110 / 115) * (21 / 20), 0], [110 / 115, 0]],
    ["phase shifts", { shiftMvDegree: 150, shiftLvDegree: 330 }, [1, -150], [1, 30]],
    ["more turns on the high-voltage side", { tapSide: "hv", ...OLTC }, [1 / 1.03, 0], [1 / 1.03, 0]],
    ["more turns on the medium-voltage side", { tapSide: "mv", ...OLTC }, [1.03, 0], [1, 0]],
    ["more turns on the low-voltage side", { tapSide: "lv", ...OLTC }, [1, 0], [1.03, 0]],
    ["phase shifter, high-voltage side", { tapSide: "hv", ...SHIFTER }, [1, -6], [1, -6]],
    ["phase shifter, medium-voltage side", { tapSide: "mv", ...SHIFTER }, [1, 6], [1, 0]],
    [
      "voltage added at a right angle", { tapSide: "hv", tapPos: 4, tapStepPercent: 2.5, tapStepDegree: 90 },
      [1 / size, -angle], [1 / size, -angle],
    ],
  ])("%s", (_case, options, mv, lv) => {
    for (const tapAtStarPoint of [false, true]) {
      const result = solve(substation({ ...options, tapAtStarPoint }));
      for (const [bus, [vmPu, vaDegree]] of [["20 kV", mv], ["10 kV", lv]] as const) {
        expect(result.bus(bus)).toMatchObject({ vmPu: expect.closeTo(vmPu, 9), vaDegree: expect.closeTo(vaDegree, 7) });
      }
    }
  });
});

describe("the nameplate means what it says", () => {
  test.each([
    ["high and medium", "110 kV", "20 kV", "loadingMvPercent", 40, 0.105, 0.003],
    ["medium and low", "20 kV", "10 kV", "loadingLvPercent", 25, 0.065, 0.0025],
    ["high and low", "110 kV", "10 kV", "loadingLvPercent", 25, 0.175, 0.004],
  ] as const)("between %s voltage, it loses the short-circuit share of the smaller rating", (_pair, from, to, field, mva, vk, vkr) => {
    const grid = substation({}, { externalGrids: [{ bus: from }], loads: [{ bus: to, pMw: 20, qMvar: 8 }] });
    const result = solve(grid);
    const transformer = result.threeWindingTransformer("T1");
    const share = (transformer[field] / 100) ** 2 * mva;
    expect(transformer.plMw).toBeCloseTo(vkr * share, 9);
    expect(transformer.qlMvar).toBeCloseTo(Math.sqrt(vk ** 2 - vkr ** 2) * share, 9);
    expect(result.totals.lossesMw).toBe(transformer.plMw);
  });

  test("each winding has its own rating, and the highest loading counts", () => {
    const loads = [{ bus: "20 kV", pMw: 20 }, { bus: "10 kV", pMw: 24, qMvar: 6 }];
    const found = solve(substation({}, { loads })).threeWindingTransformer("T1");
    expect(found.loadingHvPercent).toBeCloseTo((100 * Math.sqrt(3) * found.iHvKa * 110) / 63, 9);
    expect(found.loadingMvPercent).toBeCloseTo((100 * Math.sqrt(3) * found.iMvKa * 20) / 40, 9);
    expect(found.loadingLvPercent).toBeCloseTo((100 * Math.sqrt(3) * found.iLvKa * 10) / 25, 9);
    expect(found.loadingPercent).toBe(found.loadingLvPercent);
    expect(found.loadingLvPercent).toBeGreaterThan(98);
    expect([found.pMvMw, found.pLvMw]).toEqual([expect.closeTo(-20, 8), expect.closeTo(-24, 8)]);
  });

  test("without load it draws its iron losses and no-load current", () => {
    const found = solve(substation({ pfeKw: 35, i0Percent: 0.1 })).threeWindingTransformer("T1");
    expect(found.pHvMw).toBeCloseTo(0.035, 4);
    expect(found.loadingHvPercent).toBeCloseTo(0.1, 4);
    expect([found.iMvKa, found.iLvKa]).toEqual([expect.closeTo(0, 12), expect.closeTo(0, 12)]);
  });

  test("a standard type fills it in, and another one replaces all of its values", () => {
    const [first, second] = Object.keys(threeWindingTransformerTypes) as Array<keyof typeof threeWindingTransformerTypes>;
    const grid = substation({}, { threeWindingTransformers: [{ ...UNIT, stdType: first, vkLvPercent: 11 }] });
    expect(Network.fromJSON(grid).threeWindingTransformers.get("T1")).toMatchObject({
      ...threeWindingTransformerTypes[first], vkLvPercent: 11, tapPos: 0, tapChangerType: "Ratio",
    });
    const { grid: changed } = changeGrid(grid, { threeWindingTransformers: [{ name: "T1", stdType: second }] });
    expect(changed.threeWindingTransformers).toEqual([{ ...UNIT, stdType: second }]);
  });
});

describe("an open winding", () => {
  const LOADS = [{ bus: "20 kV", pMw: 20, qMvar: 5 }, { bus: "10 kV", pMw: 10, qMvar: 3 }];
  const IRON = { pfeKw: 35, i0Percent: 0.1 };
  const open = (...buses: string[]) => buses.map((bus) => ({ bus, threeWindingTransformer: "T1", closed: false }));

  test("leaves the other two connected", () => {
    const { buses, threeWindingTransformers, warnings } = solve(substation(IRON, { loads: LOADS, switches: open("20 kV") }));
    const alone = solve(substation(IRON, { loads: [LOADS[1]] }));
    expect(buses.map(({ energised }) => energised)).toEqual([true, false, true]);
    expect(buses[2].vmPu).toBeCloseTo(alone.bus("10 kV").vmPu, 12);
    expect(threeWindingTransformers[0]).toMatchObject({ pMvMw: 0, qMvMvar: 0, iMvKa: 0, loadingMvPercent: 0 });
    expect(warnings).toEqual([expect.stringMatching(/^Bus "20 kV": no voltage, .* 20 MW of load there gets no power\.$/)]);
  });

  test("on the high-voltage side leaves the iron losses, which then come from another side", () => {
    const grid = substation(IRON, { externalGrids: [{ bus: "20 kV" }], switches: open("110 kV") });
    const found = solve(grid).threeWindingTransformer("T1");
    expect(found.pMvMw).toBeCloseTo(0.035, 5);
    expect([found.pHvMw, found.iHvKa]).toEqual([0, 0]);
  });

  test("is the same as a bus out of service", () => {
    const grid = substation(IRON, { loads: LOADS });
    const buses = grid.buses.map((bus) => (bus.name === "20 kV" ? { ...bus, inService: false } : bus));
    const [without, opened] = [solve({ ...grid, buses }), solve({ ...grid, switches: open("20 kV") })];
    expect(without.threeWindingTransformers).toEqual(opened.threeWindingTransformers);
    expect(without.buses).toEqual(opened.buses);
  });

  test("in all three places takes everything away", () => {
    const found = solve(substation(IRON, { switches: open("110 kV", "20 kV", "10 kV") })).threeWindingTransformer("T1");
    const { id: _id, name: _name, ...values } = found;
    expect(Object.values(values).every((value) => value === 0)).toBe(true);
  });
});

describe("a transformer is refused", () => {
  test.each<[string, Options, string]>([
    ["with the same bus twice", { lvBus: "20 kV" }, "mvBus and lvBus are the same bus."],
    ["with a mistyped bus", { mvBus: "20kV" }, 'mvBus must be an existing bus, got "20kV". Closest names: "20 kV", "10 kV", "110 kV".'],
    ["with resistance above impedance", { vkrMvPercent: 7 }, "vkrMvPercent (7) cannot be larger than vkMvPercent (6.5)."],
    ["with a tap changer on an unknown side", { tapSide: "tv" as "lv" }, 'tapSide must be "hv" or "mv" or "lv", got "tv".'],
    ["with a tap that has no effect", { tapPos: 2 }, "tapPos (2) has no effect without tapSide and tapStepPercent."],
    [
      "with two buses swapped", { mvBus: "10 kV", lvBus: "20 kV" },
      "it is rated 110/20/10 kV, but mvBus has 10 kV and lvBus has 20 kV. mvBus and lvBus look swapped.",
    ],
    [
      "if its impedances cancel out",
      { snMvMva: 63, snLvMva: 63, vkHvPercent: 5, vkMvPercent: 5, vkLvPercent: 20, vkrHvPercent: 0, vkrMvPercent: 0, vkrLvPercent: 0 },
      "its short-circuit voltages cancel out, which no real transformer does. vkHvPercent is for high and medium voltage, vkMvPercent for medium and low, vkLvPercent for high and low. Nameplates often have another order.",
    ],
  ])("%s", (_case, options, message) => {
    expect(messagesFor(substation(options))).toEqual([`Three-winding transformer "T1": ${message}`]);
  });

  test("without a nameplate", () => {
    const [message] = messagesFor(substation({}, { threeWindingTransformers: [{ ...UNIT, snHvMva: 63 }] }));
    expect(message).toMatch(/^Three-winding transformer "T1": .*snMvMva, .*vkrLvPercent.*stdType/);
  });

  test("if a switch is at a bus where it has no winding", () => {
    const grid = substation({}, { switches: [{ name: "S", bus: "Spare", threeWindingTransformer: "T1" }] });
    grid.buses.push({ name: "Spare", vnKv: 20 });
    expect(messagesFor(grid)).toEqual([
      'Switch "S": bus is Spare, but Three-winding transformer "T1" connects 110 kV, 20 kV and 10 kV.',
    ]);
  });
});

describe("a warning tells about", () => {
  test.each<[string, Options, string]>([
    ["a rating in kVA", { snLvMva: 25000 }, "snLvMva is 25000, which means 1,440 kA at 10 kV. It is in MVA, so 25000 kVA is 25."],
    ["short-circuit voltages in the order of a nameplate", { vkMvPercent: 17.5, vkLvPercent: 6.5 }, "vkMvPercent is 17.5, which is unusually much next to the other two. vkHvPercent is for high and medium voltage"],
    ["short-circuit voltages that do not fit together", { vkLvPercent: 40 }, "vkHvPercent 10.5, vkMvPercent 6.5 and vkLvPercent 40 cannot belong to one transformer."],
    ["a short-circuit voltage as a share", { vkMvPercent: 0.065, vkrMvPercent: 0.002 }, "vkMvPercent is 0.065, where 4 to 20 is normal. It is in percent, so a share of 0.065 is 6.5."],
    ["a vector group as a number", { shiftLvDegree: 5 }, "shiftLvDegree is 5. It is in degrees, so vector group number 5 is 150."],
    ["iron losses in W", { pfeKw: 35000 }, "It is in kW, so 35000 W is 35."],
    ["a tap step as a share", { tapSide: "mv", tapStepPercent: 0.015 }, "It is in percent, so a share of 0.015 is 1.5."],
    ["a slightly different voltage", { vnLvKv: 12 }, "vnLvKv is 12, 20% off the 10 kV of its bus."],
  ])("%s", (_case, options, says) => {
    expect(messagesFor(substation(options)).join("\n")).toContain(says);
  });

  test("nothing, if one winding has a small negative share of the impedance", () => {
    const sameRating = { snMvMva: 63, snLvMva: 63 };
    expect(messagesFor(substation({ ...sameRating, vkHvPercent: 10.5, vkMvPercent: 6.5, vkLvPercent: 17.5 }))).toEqual([]);
    expect(messagesFor(substation({ ...sameRating, vkHvPercent: 17.5, vkMvPercent: 6.5, vkLvPercent: 10.5 }))).toEqual([]);
  });

  test("phase shifts that do not add up in a loop", () => {
    const parallel = (shiftLvDegree: number) => substation({}, {
      threeWindingTransformers: [
        { ...UNIT, ...NAMEPLATE, shiftMvDegree: 150, shiftLvDegree: 150 },
        { ...UNIT, ...NAMEPLATE, name: "T2", shiftMvDegree: 150, shiftLvDegree },
      ],
    });
    expect(messagesFor(parallel(150))).toEqual([]);
    expect(messagesFor(parallel(330))[0]).toMatch(
      /^Three-winding transformer "T2": the phase shifts do not add up in the loop it closes, 180 degrees are left over\. .* shiftMvDegree and shiftLvDegree/,
    );
  });

  test("a load in kW, which is far more than the winding can carry", () => {
    const [message] = messagesFor(substation({}, { loads: [{ name: "Town", bus: "10 kV", pMw: 12_000 }] }));
    expect(message).toContain('Load "Town": pMw is 12000, 480 times what the lines and transformers at 10 kV can carry.');
  });

  test("a winding that is loaded to many times its rating", () => {
    const loads = [{ bus: "10 kV", pMw: 3 }, { bus: "10 kV", pMw: 3 }];
    const grid = substation({ snLvMva: 1, vkMvPercent: 1, vkLvPercent: 1 }, { loads });
    expect(messagesFor(grid)).toEqual([expect.stringMatching(/^Three-winding transformer "T1": 6\d\d% loaded\./)]);
  });
});

test("a grid with three windings survives being written as JSON, even without names", () => {
  const network = new Network();
  const [hv, mv, lv] = [110, 20, 10].map((vnKv) => network.addBus({ vnKv }));
  network.addExternalGrid({ bus: hv });
  const id = network.addThreeWindingTransformer({ hvBus: hv, mvBus: mv, lvBus: lv, ...NAMEPLATE, tapSide: "mv", tapPos: 1, tapStepPercent: 2 });
  network.addSwitch({ bus: mv, threeWindingTransformer: id, closed: false });
  network.addLoad({ bus: lv, pMw: 5 });
  const written = JSON.parse(JSON.stringify(network)) as GridInput;
  expect(written.threeWindingTransformers![0]).toMatchObject({ name: "Three-winding transformer 0", hvBus: "Bus 0", mvBus: "Bus 1" });
  expect(written.switches).toEqual([{ bus: "Bus 1", threeWindingTransformer: "Three-winding transformer 0", closed: false }]);
  expect(solve(written).buses.map(({ vmPu }) => vmPu)).toEqual(solve(JSON.parse(JSON.stringify(network))).buses.map(({ vmPu }) => vmPu));
});

test("the summary has a table of their own, which also comes with that of the other transformers", () => {
  const loads = [{ bus: "20 kV", pMw: 20, qMvar: 5 }, { bus: "10 kV", pMw: 10, qMvar: 3 }];
  const network = Network.fromJSON(substation({ name: undefined, pfeKw: 35, i0Percent: 0.1 }, { loads }));
  const result = runPowerFlow(network);
  const text = summarize(network, result);
  expect(text).toContain("highest Three-winding transformer 0 (110 kV to 20 kV and 10 kV) 5");
  const [title, row] = text.split("\n\n").at(-1)!.split("\n");
  expect(title).toBe(
    "three-winding transformer, highest loading %, loading of the high, medium and low-voltage winding %, MW and Mvar into each of them, losses MW",
  );
  expect(row).toMatch(/^110 kV to 20 kV and 10 kV, 5\d\.\d, 5\d\.\d, 5\d\.\d, 4\d\.\d, 30\.\d+, 1\d\.\d+, -20, -5, -10, -3, 0\.\d+$/);

  const many = Array.from({ length: 30 }, (_, i) => ({ name: `Village ${i}`, vnKv: 20 }));
  const large = { ...substation({}, { loads }), buses: [...substation().buses, ...many] };
  const show = (names: string[]) => summarize(Network.fromJSON(large), solve(large), { show: names });
  expect(show(["transformers"])).toContain("\nT1, ");
  const variants = [{ name: "0", notes: [], network, result }];
  expect(summarizeVariants(variants, { show: ["transformers"] })).toMatch(/\nthree-winding transformer loading % \| /);
});
