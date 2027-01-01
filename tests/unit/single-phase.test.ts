import { describe, expect, test } from "vitest";
import {
  builtInEngine, changeGrid, type ConvergedPowerFlow, type ExternalGridInput, type GridInput, type LineInput, lineTypes, type LoadInput, Network,
  type Phase, runOutages, runPowerFlow, runShortCircuit, type StaticGeneratorInput, summarize, summarizeOutages, summarizeVariants,
  type TransformerInput,
} from "../../src/index.ts";
import { add, type Complex, inverse, scale, subtract, times } from "../../src/linalg/complex.ts";

const PHASES = ["L1", "L2", "L3"] as const;
/** The voltage between a phase and the neutral in a grid with 400 V. */
const VOLT = 400 / Math.sqrt(3);
const CABLE = { rOhmPerKm: 0.2, xOhmPerKm: 0, cNfPerKm: 0, r0OhmPerKm: 0.8, x0OhmPerKm: 0, maxIKa: 0.27 };
const CHARGER = { name: "Charger", bus: "House", pMw: 0.0037, phase: "L1" } as const;
const TRANSFORMER = {
  name: "T1", hvBus: "Station", lvBus: "Village", snMva: 0.25, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 0,
  shiftDegree: 150, vectorGroup: "Dyn5", vk0Percent: 4, vkr0Percent: 0,
} as const;

function solve(network: Network): ConvergedPowerFlow {
  const result = runPowerFlow(network, { toleranceMva: 1e-12, checks: false });
  if (!result.converged) throw new Error(result.reason);
  return result;
}

interface Parts {
  loads?: LoadInput[];
  solar?: StaticGeneratorInput[];
  line?: Partial<LineInput>;
  grid?: Partial<ExternalGridInput>;
  transformer?: Partial<TransformerInput>;
}
/** A house at the end of a cable of 300 m. */
function street({ loads = [], solar = [], line, grid }: Parts): Network {
  const network = new Network();
  for (const name of ["Village", "House"]) network.addBus({ name, vnKv: 0.4 });
  network.addExternalGrid({ name: "Grid", bus: "Village", ...grid });
  network.addLine({ name: "Cable", fromBus: "Village", toBus: "House", lengthKm: 0.3, ...CABLE, ...line });
  for (const load of loads) network.addLoad(load);
  for (const item of solar) network.addStaticGenerator(item);
  return network;
}
/** The same behind a transformer. */
function village({ loads = [], solar = [], line, grid, transformer }: Parts): Network {
  const network = new Network();
  for (const [name, vnKv] of [["Station", 20], ["Village", 0.4], ["House", 0.4]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "Station", ...grid });
  network.addTransformer({ ...TRANSFORMER, ...transformer } as TransformerInput);
  network.addLine({ name: "Cable", fromBus: "Village", toBus: "House", lengthKm: 0.3, ...CABLE, ...line });
  for (const load of loads) network.addLoad(load);
  for (const item of solar) network.addStaticGenerator(item);
  return network;
}
/** What the result says if nothing is known about the neutral of the cable. */
const AS_THICK =
  '100 as neutralPercent, a neutral as thick as the phases, for Line "Cable". With a thinner one, such as 50, the voltages are worse.';
const voltagesAt = (result: ConvergedPowerFlow, bus: string): number[] => PHASES.map((phase) => result.bus(bus).phases![phase].vmPu);
const problemWith = (act: () => unknown): string => {
  try {
    act();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("should be refused");
};

describe("equipment on a single phase", () => {
  test("sends its current out on one conductor and back through the neutral", () => {
    const result = solve(street({ loads: [CHARGER] }));
    // Both ways have 0.06 ohm. The neutral has that because r0 is r plus three times its own resistance.
    const volt = (VOLT + Math.sqrt(VOLT ** 2 - 4 * 0.12 * 3700)) / 2;
    const amps = 3700 / volt;
    // At the house, the current lifts the neutral towards L1, so the other two phases get more than without any load.
    const others = Math.hypot(-VOLT / 2 - amps * 0.06, (VOLT * Math.sqrt(3)) / 2);
    const found = voltagesAt(result, "House").map((vmPu) => vmPu * VOLT);
    expect(found[0]).toBeCloseTo(volt, 8);
    expect(found[1]).toBeCloseTo(others, 8);
    expect(found[2]).toBeCloseTo(others, 8);
    expect(others).toBeGreaterThan(VOLT);

    const { phases, neutralKa, iFromKa, loadingPercent, plMw } = result.line("Cable");
    expect(neutralKa! * 1000).toBeCloseTo(amps, 8);
    expect(iFromKa * 1000).toBeCloseTo(amps, 8);
    expect(phases!.L1.iToKa * 1000).toBeCloseTo(amps, 8);
    expect(phases!.L2.iToKa).toBeCloseTo(0, 12);
    expect(loadingPercent).toBeCloseTo((amps / 270) * 100, 8);
    expect(plMw * 1e6).toBeCloseTo(0.12 * amps ** 2, 6);
  });

  const UNKNOWN = { r0OhmPerKm: undefined, x0OhmPerKm: undefined };
  test("comes back through a neutral as thick as the phases if nothing is known about it, and the result says so", () => {
    const result = solve(street({ loads: [CHARGER], line: UNKNOWN }));
    expect(voltagesAt(result, "House")).toEqual(voltagesAt(solve(street({ loads: [CHARGER] })), "House"));
    expect(result.assumptions).toEqual([AS_THICK]);
    expect(solve(street({ loads: [CHARGER] })).assumptions).toEqual([]);
    // If only one of the two values is missing, that is the one that counts.
    const withoutX = solve(street({ loads: [CHARGER], line: { x0OhmPerKm: undefined } }));
    expect(withoutX.assumptions).toEqual(['4 times xOhmPerKm as x0OhmPerKm, as usual, for Line "Cable".']);
    expect(solve(street({ loads: [CHARGER], line: { r0OhmPerKm: undefined } })).assumptions).toEqual([AS_THICK]);
  });

  test("meets more resistance in a thinner neutral, which also carries less", () => {
    const withNeutral = (neutralPercent: number): ConvergedPowerFlow =>
      solve(street({ loads: [CHARGER], line: { ...UNKNOWN, neutralPercent } }));
    const half = withNeutral(50);
    // 0.06 ohm on the way out, and twice as much on the way back.
    const volt = (VOLT + Math.sqrt(VOLT ** 2 - 4 * 0.18 * 3700)) / 2;
    const amps = 3700 / volt;
    const found = voltagesAt(half, "House").map((vmPu) => vmPu * VOLT);
    expect(found[0]).toBeCloseTo(volt, 8);
    expect(found[1]).toBeCloseTo(Math.hypot(-VOLT / 2 - amps * 0.12, (VOLT * Math.sqrt(3)) / 2), 8);
    expect(half.assumptions).toEqual(["The limit of a neutral is 66% of maxIKa if neutralPercent is 50."]);
    const { loadingPercent, phases, neutralKa } = half.line("Cable");
    expect(neutralKa! * 1000).toBeCloseTo(amps, 8);
    expect(phases!.L1.loadingPercent).toBeCloseTo((amps / 270) * 100, 8);
    expect(loadingPercent).toBeCloseTo((amps / 270) * 100 * 2 ** 0.6, 8);
    // Standard cables have such limits too, with 50 and 150 mm².
    const third = withNeutral(100 / 3).line("Cable");
    const [thin, thick] = (["NAYY 4x50 SE", "NAYY 4x150 SE"] as const).map((name) => lineTypes[name].maxIKa);
    expect(Math.abs(third.phases!.L1.loadingPercent! / third.loadingPercent! - thin / thick)).toBeLessThan(0.01);

    const same = withNeutral(100);
    expect(same.assumptions).toEqual([]);
    expect(same.line("Cable")).toEqual(solve(street({ loads: [CHARGER] })).line("Cable"));
  });

  test("gets the same results as a calculation of all four wires on their own, with another neutral in every cable", () => {
    const cables = [47, 100, 53, 143].map((neutralPercent, i) => ({ neutralPercent, rOhmPerKm: 0.2 + 0.15 * i, xOhmPerKm: 0.08 }));
    // Along the street: a car, a small solar roof, a home with the same on every phase, and another car.
    const powers = [[3700, 0, 0], [0, -4600, 0], [2000, 2000, 2000], [0, 0, 3700]];
    const network = new Network();
    network.addBus({ name: "Home 0", vnKv: 0.4 });
    network.addExternalGrid({ bus: "Home 0" });
    cables.forEach((cable, i) => {
      network.addBus({ name: `Home ${i + 1}`, vnKv: 0.4 });
      network.addLine({ name: `Cable ${i}`, fromBus: `Home ${i}`, toBus: `Home ${i + 1}`, lengthKm: 0.1, cNfPerKm: 0, maxIKa: 0.1, ...cable });
      PHASES.forEach((phase, k) => network.addLoad({ bus: `Home ${i + 1}`, pMw: powers[i][k] / 1e6, qMvar: (k * powers[i][k]) / 1e7, phase }));
    });
    const result = solve(network);
    expect(result.assumptions).toEqual([
      "The limit of a neutral is 64% of maxIKa if neutralPercent is 47, 68% if it is 53 and 124% if it is 143.",
    ]);
    for (const { id } of network.lines) network.lines.update(id, { maxIKa: undefined });
    expect(solve(network).assumptions).toEqual([]);

    const station: Complex[] = [...[0, -120, 120].map((degree) => [VOLT * Math.cos((degree * Math.PI) / 180), VOLT * Math.sin((degree * Math.PI) / 180)] as const), [0, 0]];
    const volts = cables.map(() => station);
    const sent = cables.map((): Complex[] => []);
    for (let round = 0; round < 100; round++) {
      const drawn = powers.map((home, i) => {
        const amps = home.map((watt, k) => {
          const [re, im] = times([watt, (k * watt) / 10], inverse(subtract(volts[i][k], volts[i][3])));
          return [re, -im] as Complex;
        });
        return [...amps, scale(amps.reduce(add), -1)];
      });
      cables.forEach(({ neutralPercent, rOhmPerKm, xOhmPerKm }, i) => {
        sent[i] = [0, 1, 2, 3].map((wire) => drawn.slice(i).map((amps) => amps[wire]).reduce(add));
        volts[i] = sent[i].map((amps, wire) => {
          const thickness = wire === 3 ? neutralPercent / 100 : 1;
          return subtract((volts[i - 1] ?? station)[wire], times([(0.1 * rOhmPerKm) / thickness, 0.1 * xOhmPerKm], amps));
        });
      });
    }
    cables.forEach(({ neutralPercent }, i) => {
      const found = voltagesAt(result, `Home ${i + 1}`);
      found.forEach((vmPu, k) => expect(vmPu).toBeCloseTo(Math.hypot(...subtract(volts[i][k], volts[i][3])) / VOLT, 9));
      const { neutralKa, loadingPercent } = result.line(`Cable ${i}`);
      const amps = sent[i].map((current) => Math.hypot(...current));
      expect(neutralKa! * 1000).toBeCloseTo(amps[3], 7);
      // The limit is 100 A, so the loading in percent is the current in ampere.
      expect(loadingPercent).toBeCloseTo(Math.max(...amps.slice(0, 3), amps[3] / (neutralPercent / 100) ** 0.6), 7);
    });
  });

  test("meets the neutral of a standard cable, whose name says that it is as thick as the phases", () => {
    const line = (stdType: "NAYY 4x50 SE" | "48-AL1/8-ST1A 0.4") => {
      const values = { rOhmPerKm: undefined, xOhmPerKm: undefined, cNfPerKm: undefined, maxIKa: undefined };
      return solve(street({ loads: [CHARGER], line: { ...UNKNOWN, ...values, stdType } }));
    };
    expect(line("NAYY 4x50 SE").assumptions).toEqual([]);
    expect(line("48-AL1/8-ST1A 0.4").assumptions).toEqual([AS_THICK]);
  });

  test("does not touch the other phases in a transformer with a delta winding, and loads two phases behind it", () => {
    const result = solve(village({ loads: [{ ...CHARGER, bus: "Village" }] }));
    // 4% of 0.25 MVA, which is 0.0256 ohm. With a reactance only, the voltage at the load is found by Pythagoras.
    const ohm = (0.04 * 400 ** 2) / 250_000;
    const square = (VOLT ** 2 + Math.sqrt(VOLT ** 4 - 4 * (ohm * 3700) ** 2)) / 2;
    const [one, two, three] = voltagesAt(result, "Village");
    expect(one * VOLT).toBeCloseTo(Math.sqrt(square), 8);
    expect([two, three]).toEqual([expect.closeTo(1, 10), expect.closeTo(1, 10)]);
    const amps = 3700 / Math.sqrt(square);
    const { phases, iLvKa, loadingPercent } = result.transformer("T1");
    expect(iLvKa * 1000).toBeCloseTo(amps, 8);
    expect(loadingPercent).toBeCloseTo((amps / (250_000 / (Math.sqrt(3) * 400))) * 100, 8);
    // One of the three windings for 20 kV gets the current, and it has two ends.
    const high = PHASES.map((phase) => phases![phase].iHvKa * 1000).sort((a, b) => a - b);
    const winding = (amps * VOLT) / 20_000;
    expect(high).toEqual([expect.closeTo(0, 8), expect.closeTo(winding, 8), expect.closeTo(winding, 8)]);
    expect(result.bus("Station").unbalancePercent).toBeCloseTo(0, 10);
  });

  test("makes the phases as uneven as the standard for measurements says", () => {
    const result = solve(village({ loads: [{ ...CHARGER, pMw: 0.02 }, { bus: "House", pMw: 0.009, phase: "L2" }] }));
    for (const bus of ["Village", "House"]) {
      const at = PHASES.map((phase) => {
        const { vmPu, vaDegree } = result.bus(bus).phases![phase];
        return [vmPu * Math.cos((vaDegree * Math.PI) / 180), vmPu * Math.sin((vaDegree * Math.PI) / 180)];
      });
      // IEC 61000-4-30 goes by the three voltages between the phases.
      const between = [[0, 1], [1, 2], [2, 0]].map(([a, b]) => Math.hypot(at[a][0] - at[b][0], at[a][1] - at[b][1]));
      const sum = (power: number): number => between.reduce((total, value) => total + value ** power, 0);
      const root = Math.sqrt(3 - (6 * sum(4)) / sum(2) ** 2);
      expect(result.bus(bus).unbalancePercent).toBeCloseTo(100 * Math.sqrt((1 - root) / (1 + root)), 8);
      // What turns motors is close to the mean.
      expect(result.bus(bus).vmPu).toBeCloseTo(voltagesAt(result, bus).reduce((total, value) => total + value / 3, 0), 3);
    }
    expect(result.bus("House").unbalancePercent).toBeGreaterThan(0.7);
  });

  test("draws less where its own phase has less, if it depends on the voltage", () => {
    const heater = { bus: "House", pMw: 0.006, constZPPercent: 100 };
    const network = street({ loads: [{ ...heater, name: "On L1", phase: "L1" }, { ...heater, name: "On L2", phase: "L2" }, { ...heater, name: "Even" }] });
    const result = solve(network);
    const [one, two, three] = voltagesAt(result, "House");
    expect(one).toBeLessThan(two);
    expect(result.load("On L1").pMw).toBeCloseTo(0.006 * one ** 2, 12);
    expect(result.load("On L2").pMw).toBeCloseTo(0.006 * two ** 2, 12);
    expect(result.load("Even").pMw).toBeCloseTo((0.006 * (one ** 2 + two ** 2 + three ** 2)) / 3, 12);
  });

  test("goes by the voltage of its own phase, if it is an inverter with a curve", () => {
    const roof = { bus: "House", pMw: 0.0046, snMva: 0.0046, qCurve: "Q(V)" } as const;
    const solar = [1, 2, 3].map((i): StaticGeneratorInput => ({ ...roof, name: `Roof ${i}`, phase: "L2" }));
    const result = solve(street({ solar: [...solar, { ...roof, name: "Even", pMw: 0.009, snMva: 0.009 }], grid: { vmPu: 1.03 }, line: { xOhmPerKm: 0.08, x0OhmPerKm: 0.3 } }));
    const at = voltagesAt(result, "House");
    /** The curve of the German rules from 1.03 pu, for a power factor of 0.95 up to 4.6 kVA and of 0.9 above. */
    const share = (vmPu: number): number => -Math.min(1, Math.max(0, (vmPu - 1.03) / 0.04));
    expect(at[1]).toBeGreaterThan(1.04);
    expect(at[0]).toBeLessThan(1.04);
    expect(result.staticGenerator("Roof 1").qMvar).toBeCloseTo(0.0046 * Math.sqrt(1 - 0.95 ** 2) * share(at[1]), 12);
    const even = at.reduce((sum, vmPu) => sum + (0.009 * Math.sqrt(1 - 0.9 ** 2) * share(vmPu)) / 3, 0);
    expect(result.staticGenerator("Even").qMvar).toBeCloseTo(even, 12);
  });

  test("only matters while it is in service and has supply", () => {
    const off = solve(street({ loads: [{ ...CHARGER, inService: false }, { bus: "House", pMw: 0.01 }] }));
    expect(off.bus("House").phases).toBeUndefined();
    expect(off).not.toHaveProperty("assumptions");
    const network = street({ loads: [CHARGER] });
    network.addSwitch({ bus: "House", line: "Cable", closed: false });
    const cutOff = solve(network);
    expect(cutOff.totals.unsuppliedLoadMw).toBe(0.0037);
    expect(cutOff.bus("House")).toMatchObject({ energised: false, unbalancePercent: 0, phases: { L1: { vmPu: 0 }, L3: { vmPu: 0 } } });
    expect(cutOff.assumptions).toEqual([]);
  });

  test("does not change short circuits", () => {
    const [even, one] = [undefined, "L2"].map((phase) =>
      runShortCircuit(village({ loads: [{ ...CHARGER, phase: phase as Phase }], grid: { sScMaxMva: 500 } })).bus("House").ikssKa);
    expect(one).toBe(even);
  });
});

describe("a generator that holds the voltage", () => {
  const withPlant = (maxQMvar: number): ConvergedPowerFlow => {
    const network = street({ loads: [{ ...CHARGER, pMw: 0.02, qMvar: 0.01 }], line: { xOhmPerKm: 0.08, x0OhmPerKm: 0.3 } });
    network.addGenerator({ name: "Plant", bus: "House", pMw: 0.01, vmPu: 1.02, maxQMvar, minQMvar: -maxQMvar });
    const result = runPowerFlow(network, { enforceReactiveLimits: true, toleranceMva: 1e-12 });
    if (!result.converged) throw new Error(result.reason);
    return result;
  };

  test("holds that of every phase", () => {
    const result = withPlant(1);
    expect(voltagesAt(result, "House")).toEqual([1.02, 1.02, 1.02].map((vmPu) => expect.closeTo(vmPu, 12)));
    expect(result.generator("Plant").limitedBy).toBeUndefined();
  });

  test("has a third of its reactive power for each phase", () => {
    const needed = withPlant(1).generator("Plant").qMvar;
    const result = withPlant(needed);
    // L1 would need more than a third, so it gives way. The other two still hold theirs.
    const [one, two, three] = voltagesAt(result, "House");
    expect(one).toBeLessThan(1.019);
    expect([two, three]).toEqual([expect.closeTo(1.02, 12), expect.closeTo(1.02, 12)]);
    expect(result.generator("Plant")).toMatchObject({ limitedBy: "maxQMvar" });
    expect(result.generator("Plant").qMvar).toBeLessThan(needed);
  });
});

test("taps go by what all phases have in common", () => {
  const withBand = (band: Partial<TransformerInput>): ConvergedPowerFlow => solve(village({
    loads: [{ ...CHARGER, bus: "Village", pMw: 0.06 }],
    transformer: { vkrPercent: 1.2, tapSide: "hv", tapMin: -8, tapMax: 8, tapStepPercent: 1.25, ...band },
  }));
  const tapsFor = (vmLowerPu: number): number =>
    withBand({ controlSide: "lv", vmLowerPu, vmUpperPu: vmLowerPu + 0.03 }).transformer("T1").tapPos!;
  const { vmPu, phases } = withBand({}).bus("Village");
  expect(phases!.L1.vmPu).toBeLessThan(vmPu - 0.003);
  // L1 alone is below this one, but not what the phases have in common.
  expect(tapsFor((vmPu + phases!.L1.vmPu) / 2)).toBe(0);
  expect(tapsFor(vmPu + 0.001)).toBe(-1);
});

describe("outages with single phases", () => {
  const network = village({
    loads: [CHARGER, { name: "Home", bus: "House", pMw: 0.002 }], solar: [{ name: "Roof", bus: "House", pMw: 0.0046, phase: "L2" }],
  });
  network.addLine({ name: "Second cable", fromBus: "Village", toBus: "House", lengthKm: 0.5, ...CABLE });

  test("have the same results as on their own", () => {
    for (const { network: without, result } of runOutages(network, ["lines", "generators"])) {
      const alone = runPowerFlow(without, { engine: builtInEngine });
      if (!result.converged || !alone.converged) throw new Error("should have a solution");
      for (const bus of ["Village", "House"]) {
        expect(voltagesAt(result, bus)).toEqual(voltagesAt(alone, bus).map((vmPu) => expect.closeTo(vmPu, 8)));
      }
    }
  });

  test("name the phase with the lowest and the highest voltage", () => {
    const text = summarizeOutages(runOutages(network, ["lines"]), { network, result: runPowerFlow(network) });
    expect(text).toContain("lowest voltage 0.9803 pu at House on L1 (without Cable), highest 1.0192 pu at House on L2 (without Cable)");
  });
});

describe("phase", () => {
  test.each([["L1", "L1"], ["l3", "L3"], ["a", "L1"], ["B", "L2"], ["c", "L3"]])("can be %s", (given, phase) => {
    const network = street({ loads: [{ ...CHARGER, phase: given as Phase }], solar: [{ name: "Roof", bus: "House", pMw: 0.001, phase: given as Phase }] });
    expect(network.loads.get(0 as never).phase).toBe(phase);
    expect(network.staticGenerators.get(0 as never).phase).toBe(phase);
    expect(Network.fromJSON(JSON.parse(JSON.stringify(network)) as GridInput).loads.get(0 as never).phase).toBe(phase);
  });

  test("cannot be anything else", () => {
    expect(problemWith(() => street({ loads: [{ ...CHARGER, phase: "L4" as Phase }] }))).toBe(
      'Load "Charger": phase must be "L1" or "L2" or "L3" or "unknown", got "L4".',
    );
    expect(problemWith(() => street({ solar: [{ bus: "House", pMw: 1, phase: 1 as never }] }))).toContain('phase must be "L1" or "L2" or "L3" or "unknown", got 1.');
  });

  test("can change for many loads at once", () => {
    const homes = [1, 2, 3].map((i) => ({ name: `Home ${i}`, bus: "House", pMw: 0.001 }));
    const { grid } = changeGrid(street({ loads: homes }).toJSON(), { loads: [{ name: "Home *", phase: "L3" }] });
    expect(grid.loads!.map(({ phase }) => phase)).toEqual(["L3", "L3", "L3"]);
  });
});

describe("where there is no neutral", () => {
  const refusal = (parts: Parts): string => problemWith(() => runPowerFlow(village({ loads: [CHARGER], ...parts })));

  test("nothing can be on a single phase, such as at 20 kV", () => {
    const loads = [{ ...CHARGER, bus: "Station" }];
    expect(refusal({ loads })).toBe(
      'Load "Charger": it is on a single phase, but there is no neutral at its bus, which has 20 kV. Equipment at this voltage uses all ' +
      'three phases, so leave out phase. If the grid has a neutral there, as in North America, say so with x0xMax at External grid "Grid".',
    );
    expect(solve(village({ loads, grid: { x0xMax: 1 } })).bus("Station").phases!.L1.vmPu).toBe(1);
  });

  test("the message names what the transformer is missing", () => {
    expect(refusal({ transformer: { vectorGroup: "Dy5" } })).toBe(
      'Load "Charger": it is on a single phase, but there is no neutral at its bus, which has 0.4 kV. It starts at a transformer with an ' +
      'earthed star point on that side, which an n at the end of vectorGroup stands for, as in "Dyn".',
    );
    expect(refusal({ transformer: { vectorGroup: "Yyn0", shiftDegree: 0 } })).toMatch(
      /^Load "Charger": .* 0\.4 kV\. Transformer "T1": mag0Percent is missing, its magnetising impedance .* three limbs, and its test report has it\.$/,
    );
    const high = { hvBus: "Village", lvBus: "Station", vnHvKv: 110, vnLvKv: 20, vectorGroup: undefined };
    const network = village({ loads: [], transformer: high });
    network.buses.update("Village", { vnKv: 110 });
    network.addLoad({ ...CHARGER, bus: "Station" });
    network.externalGrids.update("Grid", { bus: "Village" });
    network.lines.update("Cable", { inService: false });
    expect(problemWith(() => runPowerFlow(network))).toMatch(/which has 20 kV\. Transformer "T1": vectorGroup is missing, how its windings are connected/);
  });

  test("its current cannot go there through a transformer that is earthed on both sides", () => {
    const transformer = { vectorGroup: "YNyn0", shiftDegree: 0, mag0Percent: 500 };
    const start =
      'Load "Charger": it is on a single phase, but its current would come back through the grid with 20 kV, because Transformer "T1" has an ' +
      "earthed star point on both sides. Most grids with 20 kV have no neutral. ";
    expect(refusal({ transformer })).toBe(
      `${start}If this one does, say so with x0xMax at External grid "Grid", such as 1. If not, its vectorGroup has to be another one, such as "Dyn5".`,
    );
    // It also says that first if the core is unknown, because that only matters without a neutral at 20 kV.
    expect(refusal({ transformer: { ...transformer, mag0Percent: undefined } })).toContain("If this one does, say so with x0xMax");
    expect(solve(village({ loads: [CHARGER], transformer, grid: { x0xMax: 1 } })).bus("House").unbalancePercent).toBeGreaterThan(0);

    const plant = village({ loads: [CHARGER], transformer, grid: { inService: false } });
    plant.addGenerator({ name: "Plant", bus: "Station", pMw: 0, slack: true });
    expect(problemWith(() => runPowerFlow(plant))).toBe(`${start}So its vectorGroup has to be another one, such as "Dyn5".`);
    const twins = village({ loads: [CHARGER, { ...CHARGER, name: "Oven" }], transformer });
    twins.addTransformer({ ...TRANSFORMER, ...transformer, name: "T2" });
    expect(problemWith(() => runPowerFlow(twins))).toMatch(
      /because Transformer "T1" and Transformer "T2" have earthed star points on both sides\. .* their vectorGroup .* The same goes for Load "Oven"\.$/,
    );
  });

  test("usual connections stand in for an unknown one at low voltage", () => {
    const assumed = (transformer: Partial<TransformerInput>): readonly string[] => solve(village({ loads: [CHARGER], transformer })).assumptions!;
    expect(assumed({ vectorGroup: undefined })).toEqual([
      '"Dyn" as vectorGroup, how the windings are connected, as usual for transformers to low voltage in Europe, for Transformer "T1".',
    ]);
    const { name, hvBus, lvBus } = TRANSFORMER;
    const network = village({ loads: [CHARGER] });
    network.transformers.update(0 as never, { inService: false });
    network.addTransformer({ name: `${name} new`, hvBus, lvBus, stdType: "0.25 MVA 20/0.4 kV" });
    expect(solve(network).assumptions).toEqual([
      '"Yzn5" as vectorGroup, how the windings are connected, because of the stdType, for Transformer "T1 new".',
    ]);
    expect(assumed({ vectorGroup: "Yyn0+d", shiftDegree: 0 })).toEqual(['100 as mag0Percent, because of the delta winding inside, for Transformer "T1".']);
  });
});

describe("warnings", () => {
  const warningsFor = (parts: Parts): readonly string[] => runPowerFlow(village(parts)).warnings;
  const LARGE = "it has 11 kW on a single phase. From 11 kW on, equipment usually has all three, such as chargers for cars. If so, leave out phase.";

  test("come from 11 kW on a single phase", () => {
    const [load, solar] = [{ ...CHARGER, pMw: 0.011 }, { name: "Roof", bus: "House", pMw: 0.011, phase: "L1" } as const];
    expect(warningsFor({ loads: [load] })).toEqual([`Load "Charger": ${LARGE}`]);
    expect(warningsFor({ loads: [load, { ...load, name: "Other", bus: "Village" }] })).toEqual([
      `Load "Charger": ${LARGE} The same goes for Load "Other".`,
    ]);
    expect(warningsFor({ solar: [solar] })).toEqual([`Static generator "Roof": ${LARGE}`]);
    expect(warningsFor({ loads: [{ ...load, pMw: 0.022, scaling: 0.5 }] })).toHaveLength(1);
    for (const less of [{ pMw: 0.0109 }, { scaling: 0.9 }, { inService: false }, { phase: undefined }]) {
      expect(warningsFor({ loads: [{ ...load, ...less }] })).toEqual([]);
    }
  });

  test("do not come for a building that has some on every phase", () => {
    const loads = PHASES.map((phase, i) => ({ name: `Hall ${phase}`, bus: "Village", pMw: 0.02 + 0.005 * i, phase }));
    expect(warningsFor({ loads })).toEqual([]);
    expect(warningsFor({ loads: loads.slice(1) })).toHaveLength(2);
  });

  test("do not come at medium voltage, where much more is usual", () => {
    const loads = [{ name: "Village street", bus: "Station", pMw: 0.05, phase: "L2" }] as const;
    expect(warningsFor({ loads: [...loads], grid: { x0xMax: 1 } })).toEqual([]);
  });

  test("come above the 2% that the standard for voltage quality allows", () => {
    const uneven = (pMw: number): { percent: number; warnings: readonly string[] } => {
      const loads = [1, 2, 3, 4, 5].map((i) => ({ ...CHARGER, name: `Charger ${i}`, pMw: pMw / 5 }));
      const result = runPowerFlow(village({ loads }));
      if (!result.converged) throw new Error(result.reason);
      return { percent: result.bus("House").unbalancePercent!, warnings: result.warnings };
    };
    const [below, above] = [uneven(0.042), uneven(0.045)];
    expect(below.percent).toBeLessThan(2);
    expect(below.warnings).toEqual([]);
    expect(above.percent).toBeGreaterThan(2);
    const warning = `Bus "House": its phases are ${above.percent.toPrecision(3)}% uneven. Europe's standard for voltage quality ` +
      "(EN 50160) allows 2%. Check if too much is on the same phase.";
    expect(above.warnings).toEqual([warning]);

    // Everything is at the first house, so the one behind it is just as uneven.
    const longer = village({ loads: [1, 2, 3, 4, 5].map((i) => ({ ...CHARGER, name: `Charger ${i}`, pMw: 0.009 })) });
    longer.addBus({ name: "Garden", vnKv: 0.4 });
    longer.addLine({ name: "Cable to the garden", fromBus: "House", toBus: "Garden", lengthKm: 0.05, ...CABLE });
    expect(runPowerFlow(longer).warnings).toEqual([`${warning} Also above 2%: Bus "Garden".`]);
  });
});

describe("the summary of a grid with single phases", () => {
  const unknown = { line: { r0OhmPerKm: undefined, x0OhmPerKm: undefined } };

  test("says what each phase gets, how uneven they are, and what the neutral carries", () => {
    const network = village({ loads: [CHARGER, { name: "Home", bus: "House", pMw: 0.003 }], solar: [{ name: "Roof", bus: "House", pMw: 0.0046, phase: "L2" }], ...unknown });
    expect(summarize(network, runPowerFlow(network))).toBe(`Solved, no warnings.

Voltage: from 0.988 pu (227 V) at House on L1 to 1.011 pu (233 V) at House on L2. All are within 0.9 to 1.1 pu.
Loading: all below 100%, highest Line "Cable" 11.5% in the neutral and Transformer "T1" 5.7% on L1.
Phases: L1 from 0.988 to 1.000 pu (227 V to 230 V), L2 from 1.000 to 1.011 pu (230 V to 233 V), L3 from 0.998 to 1.000 pu (230 V to 230 V). Up to 0.30% uneven, at House (EN 50160 allows 2%). Highest current in a neutral: 31.1 A in Line "Cable".
Losses: 0.0000991 MW, 4.5% of the power fed in. Loads draw 0.0067 MW.
External grid "Grid" supplies 0.0022 MW and 0.0000174 Mvar.

Assumed, because the grid does not say it:
- A third of the power on each phase for 1 load without a phase.
- 100 as neutralPercent, a neutral as thick as the phases, for Line "Cable". With a thinner one, such as 50, the voltages are worse.
- 1 pu is 230 V to the neutral, as in EN 50160, and not 230.9 V (400 V / √3).

bus, voltage pu on L1, on L2, on L3, unevenness %, net load MW, net load Mvar
Station, 1.0000, 1.0000, 1.0000, 0.00, -0.002199, -0.00001743
Village, 1.0000, 1.0000, 1.0000, 0.12, 0, 0
House, 0.9879, 1.0112, 0.9985, 0.30, 0.0021, 0

line, loading % of its busiest conductor, current kA on its busiest phase, in the neutral, MW and Mvar into the from end, losses MW
Cable, 11.5, 0.0206, 0.03115, 0.002199, 0, 0.00009905

transformer, loading % of its busiest phase, MW and Mvar into the high-voltage side, losses MW
T1, 5.7, 0.002199, 0.00001743, 0`);
  });

  test("gives the range of each phase, where people live and there is voltage", () => {
    const network = village({ loads: [CHARGER], solar: [{ name: "Roof", bus: "House", pMw: 0.0046, phase: "L2" }], grid: { vmPu: 1.07 } });
    const rangesIn = (): string[][] => {
      const [line] = /\nPhases: .*/.exec(summarize(network, solve(network)))!;
      return PHASES.map((phase) => new RegExp(`${phase} from ([\\d.]+) to ([\\d.]+) pu \\((.*?)\\)`).exec(line)!.slice(1));
    };
    const [atVillage, atHouse] = ["Village", "House"].map((bus) => voltagesAt(solve(network), bus));
    // The 1.07 pu at 20 kV are higher than most of these.
    expect(rangesIn()).toEqual(atVillage.map((vmPu, i) => {
      const [low, high] = [vmPu, atHouse[i]].sort((a, b) => a - b);
      return [low.toFixed(3), high.toFixed(3), `${(230 * low).toFixed(0)} V to ${(230 * high).toFixed(0)} V`];
    }));
    const before = rangesIn();
    network.addBus({ name: "Barn", vnKv: 0.4 });
    network.addLine({ name: "Open", fromBus: "House", toBus: "Barn", lengthKm: 0.1, ...CABLE, inService: false });
    expect(solve(network).bus("Barn").energised).toBe(false);
    expect(rangesIn()).toEqual(before);
  });

  test("counts what has no phase, as far as it is next to something that has one", () => {
    const evenIn = (parts: Parts): string | undefined => solve(village(parts)).assumptions!.find((text) => text.startsWith("A third"));
    const home = { name: "Home", bus: "House", pMw: 0.003 };
    const roof = { name: "Roof", bus: "House", pMw: 0.0046 };
    expect(evenIn({ loads: [CHARGER] })).toBeUndefined();
    expect(evenIn({ loads: [CHARGER, home, { ...home, name: "Home 2" }] })).toBe("A third of the power on each phase for 2 loads without a phase.");
    // Its transformer keeps what is at 20 kV apart from the neutral, and what is out of service draws nothing.
    expect(evenIn({ loads: [CHARGER, { ...home, bus: "Station" }, { ...home, name: "Home 2", inService: false }] })).toBeUndefined();
    const small = "A third of the power on each phase for 1 load and 1 static generator without a phase. But solar with up to 4.6 kW is often on a single one.";
    expect(evenIn({ loads: [CHARGER, home], solar: [roof] })).toBe(small);
    expect(evenIn({ loads: [CHARGER, home], solar: [{ ...roof, pMw: 0.0092, scaling: 0.5 }] })).toBe(small);
    const large = "A third of the power on each phase for 1 static generator without a phase.";
    expect(evenIn({ loads: [CHARGER], solar: [{ ...roof, pMw: 0.03 }] })).toBe(large);
    expect(evenIn({ loads: [CHARGER], solar: [{ ...roof, pMw: 0 }] })).toBe(large);
  });

  test("shows volts against the neutral in all variants, also in those without any", () => {
    const even = village({ loads: [{ name: "Charger", bus: "House", pMw: 0.0037 }], ...unknown });
    const single = village({ loads: [CHARGER], ...unknown });
    const text = summarizeVariants([
      { name: "0", notes: [], network: even, result: runPowerFlow(even) },
      { name: "A", notes: ["Charger on L1"], network: single, result: runPowerFlow(single) },
    ]);
    expect(text).toContain("0 | nothing | 0.9986 (230 V) House to 1.0000 (20 kV) Station | 2.0 Line \"Cable\" | ");
    expect(text).toContain("A | Charger on L1 | 0.9916 (228 V) House on L1 to 1.0021 (230 V) House on L");
    expect(text).toMatch(/\nvoltage pu on L1 \/ L2 \/ L3 \| Station \| Village \| House\n0 \| 1\.0000 \| 1\.0000 \| 0\.9986\nA \| 1\.0000 \| 1\.0000 \| 0\.9916 \/ 1\.00\d\d \/ 1\.00\d\d\n/);
    expect(text).toMatch(/\nline loading % \(current in the neutral\) \| Cable\n0 \| 2\.0\nA \| 6\.0 \(16\.2 A\)\n/);
    expect(text.endsWith(`

Assumed, because the grid does not say it:
- All variants: 1 pu is 230 V to the neutral, as in EN 50160, and not 230.9 V (400 V / √3).
- Variant A: 100 as neutralPercent, a neutral as thick as the phases, for Line "Cable". With a thinner one, such as 50, the voltages are worse.`)).toBe(true);
  });

  test("names the phase that gives out if there is no solution", () => {
    const result = runPowerFlow(street({ loads: [{ ...CHARGER, pMw: 0.2, phase: "L3" }] }), { checks: false });
    expect(result.converged).toBe(false);
    expect((result as { reason: string }).reason).toMatch(/first at bus "House" on L3, where/);
  });
});
