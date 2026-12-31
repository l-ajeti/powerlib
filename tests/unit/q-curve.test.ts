import { describe, expect, test } from "vitest";
import {
  builtInEngine, changeGrid, type ConvergedPowerFlow, type GridInput, Network, type PowerFlowOptions, type QCurvePoint, runOutages,
  runPowerFlow, runShortCircuit, runTimeSeries, type StaticGeneratorInput, summarize,
} from "../../src/index.ts";
import { type Inverter, withoutLeap } from "../../src/model/q-curve.ts";
import { TOWN } from "../checks/town.ts";

const SOLAR = { name: "Solar", bus: "Mill", pMw: 0.1, snMva: 0.1 };
const POINTS: QCurvePoint[] = [[0.9, 0.5], [0.98, 0.1], [1.02, 0.1], [1.04, -0.6]];
/** The most reactive power with this power factor, as a share of the apparent power, and of the active power. */
const [SIN_90, SIN_95] = [Math.sqrt(1 - 0.9 ** 2), Math.sqrt(1 - 0.95 ** 2)];
const [TAN_90, TAN_95] = [SIN_90 / 0.9, SIN_95 / 0.95];

/** A mill at the end of a cable, with this voltage at its start. */
function street(vmPu: number, ...solar: StaticGeneratorInput[]): Network {
  const network = new Network();
  for (const name of ["Station", "Mill"]) network.addBus({ name, vnKv: 0.4 });
  network.addExternalGrid({ name: "Grid", bus: "Station", vmPu });
  network.addLine({ name: "Cable", fromBus: "Station", toBus: "Mill", lengthKm: 0.3, rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261, maxIKa: 0.27 });
  for (const item of solar) network.addStaticGenerator(item);
  return network;
}
function solve(network: Network, options?: PowerFlowOptions): ConvergedPowerFlow {
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  return result;
}
/** What an inverter feeds in where the voltage is held. */
const mvarAt = (vmPu: number, solar: Partial<StaticGeneratorInput>): number =>
  solve(street(vmPu, { ...SOLAR, bus: "Station", ...solar }), { checks: false }).staticGenerator("Solar").qMvar;
const problemWith = (qCurve: unknown): string => {
  try {
    street(1, { ...SOLAR, qCurve: qCurve as never });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("should be refused");
};

describe("an inverter that goes by the voltage", () => {
  test.each([[0.85, 1], [0.93, 1], [0.94, 0.75], [0.95, 0.5], [0.97, 0], [1, 0], [1.03, 0], [1.05, -0.5], [1.07, -1], [1.12, -1]])(
    'does its part at %f pu with "Q(V)"', (vmPu, part) => {
      expect(mvarAt(vmPu, { snMva: 0.2, qCurve: "Q(V)" })).toBeCloseTo(0.2 * SIN_90 * part, 12);
    },
  );

  test("has a smaller range up to 4.6 kVA", () => {
    const shareOf = (snMva: number): number => mvarAt(1.1, { pMw: 0.004, snMva, qCurve: "Q(V)" }) / snMva;
    expect(shareOf(0.0046)).toBeCloseTo(-SIN_95, 12);
    expect(shareOf(0.00461)).toBeCloseTo(-SIN_90, 12);
  });

  test.each([[0.8, 0.5], [0.9, 0.5], [0.94, 0.3], [1, 0.1], [1.02, 0.1], [1.03, -0.25], [1.04, -0.6], [1.1, -0.6]])(
    "follows points of its own at %f pu", (vmPu, share) => {
      expect(mvarAt(vmPu, { qCurve: POINTS })).toBeCloseTo(0.1 * share, 12);
    },
  );

  test("is solved together with the grid", () => {
    const result = solve(street(1.03, { ...SOLAR, qCurve: "Q(V)" }));
    const { vmPu, qMvar } = result.bus("Mill");
    const drawn = (0.1 * SIN_90 * (vmPu - 1.03)) / 0.04;
    expect(vmPu).toBeGreaterThan(1.05);
    expect(qMvar).toBeCloseTo(drawn, 9);
    expect(result.staticGenerator("Solar")).toEqual({ id: 0, name: "Solar", pMw: 0.1, qMvar: -qMvar });
    expect(result.staticGenerators).toEqual([result.staticGenerator("Solar")]);
    // A fixed reactive power of the same size gives the same voltage.
    expect(solve(street(1.03, { ...SOLAR, qMvar: -drawn })).bus("Mill").vmPu).toBeCloseTo(vmPu, 9);
    const without = solve(street(1.03, SOLAR));
    expect(without.bus("Mill").vmPu - vmPu).toBeGreaterThan(0.004);
    expect(without.staticGenerator("Solar").qMvar).toBe(0);
  });

  test("shares a bus with others, and with a generator that holds the voltage", () => {
    const others = [{ ...SOLAR, qCurve: "Q(V)" as const }, { bus: "Mill", pMw: 0.02, qMvar: 0.01, scaling: 0.5 }, { bus: "Mill", pMw: 0.01, snMva: 0.05, qCurve: POINTS }];
    const network = street(1.03, ...others);
    const result = solve(network);
    expect(-result.bus("Mill").qMvar).toBeCloseTo(result.staticGenerators.reduce((sum, { qMvar }) => sum + qMvar, 0), 12);
    expect(result.staticGenerators[1]).toMatchObject({ pMw: 0.01, qMvar: 0.005 });

    network.addGenerator({ name: "Battery", bus: "Mill", pMw: 0, vmPu: 1.05, minQMvar: -0.02, maxQMvar: 0.02 });
    const held = solve(network);
    const supplied = [-0.05 * SIN_90, 0.005, -0.03];
    expect(held.staticGenerators.map(({ qMvar }) => qMvar)).toEqual(supplied.map((q) => expect.closeTo(q, 12)));
    expect(held.generator("Battery").qMvar + supplied[0] + supplied[1] + supplied[2]).toBeCloseTo(held.line("Cable").qToMvar, 8);
    // At its limit, the voltage is no longer known before, so the curves count again.
    const limited = solve(network, { enforceReactiveLimits: true });
    expect(limited.generator("Battery").limitedBy).toBe(held.generator("Battery").qMvar < 0 ? "minQMvar" : "maxQMvar");
    network.generators.update("Battery", { inService: false });
    network.addStaticGenerator({ bus: "Mill", pMw: 0, qMvar: limited.generator("Battery").qMvar });
    expect(solve(network).bus("Mill").vmPu).toBeCloseTo(limited.bus("Mill").vmPu, 8);
  });
});

describe("an inverter that goes by its own power", () => {
  test.each([[0.02, 0], [0.05, 0], [0.075, TAN_95], [0.1, TAN_90], [0.12, TAN_90]])(
    'draws reactive power from half of its rated power on, here with %f MW of 0.1 and "cosPhi(P)"', (pMw, share) => {
      for (const vmPu of [0.95, 1.08]) expect(mvarAt(vmPu, { pMw, qCurve: "cosPhi(P)" })).toBeCloseTo(-pMw * share, 12);
    },
  );

  test("has a smaller range up to 4.6 kVA", () => {
    expect(mvarAt(1, { pMw: 0.0046, snMva: 0.0046, qCurve: "cosPhi(P)" })).toBeCloseTo(-0.0046 * TAN_95, 12);
  });
});

describe("the size of an inverter", () => {
  test("is what it feeds in if nobody has given it", () => {
    const unknown = { snMva: undefined };
    expect(mvarAt(1.1, { ...unknown, qCurve: "Q(V)" })).toBeCloseTo(-0.1 * SIN_90, 12);
    expect(mvarAt(1.1, { ...unknown, scaling: 3, qCurve: "Q(V)" })).toBeCloseTo(-0.3 * SIN_90, 12);
    // With less sun, it is still as large as before.
    expect(mvarAt(1.1, { ...unknown, scaling: 0.2, qCurve: "Q(V)" })).toBeCloseTo(-0.1 * SIN_90, 12);
    expect(mvarAt(1.1, { ...unknown, scaling: 0.75, qCurve: "cosPhi(P)" })).toBeCloseTo(-0.075 * TAN_95, 12);
  });

  test("does not depend on qMvar, which the curve replaces", () => {
    for (const qCurve of ["Q(V)", "cosPhi(P)", POINTS] as const) {
      expect(mvarAt(1.05, { snMva: undefined, qMvar: 5, qCurve })).toBe(mvarAt(1.05, { snMva: undefined, qCurve }));
    }
  });

  test("does not matter while it feeds in nothing", () => {
    for (const off of [{ pMw: 0 }, { scaling: 0 }, { inService: false }]) {
      for (const qCurve of ["Q(V)", "cosPhi(P)", POINTS] as const) expect(mvarAt(1.1, { ...off, qCurve })).toBe(0);
    }
    const network = street(1.1, { ...SOLAR, qCurve: "Q(V)" });
    network.lines.update("Cable", { inService: false });
    expect(solve(network, { checks: false }).staticGenerator("Solar")).toMatchObject({ pMw: 0, qMvar: 0 });
  });
});

describe("a solver", () => {
  const inverter = (points: readonly QCurvePoint[], size = 1): Inverter => ({ id: 0 as never, points, size });
  const steep = inverter([[0.98, 0.5], [0.99, 0], [1.01, 0], [1.02, -0.5]]);

  test("does not jump over a steep part of a curve", () => {
    expect(withoutLeap([steep], 0.97, 1.03)).toBeCloseTo(0.985, 12);
    expect(withoutLeap([steep], 1.03, 0.97)).toBeCloseTo(1.015, 12);
    expect(withoutLeap([steep], 1, 1.1)).toBeCloseTo(1.015, 12);
    expect(withoutLeap([inverter([[1.05, 0.1], [1.06, 0]]), steep], 0.9, 1.1)).toBeCloseTo(0.985, 12);
  });

  test("goes on as usual otherwise", () => {
    expect(withoutLeap(undefined, 0.9, 1.1)).toBe(1.1);
    // Into a steep part, out of one, or along a flat one.
    for (const [from, to] of [[0.97, 0.985], [0.985, 1.005], [1.03, 1.2], [1, 1.005]]) expect(withoutLeap([steep], from, to)).toBe(to);
    expect(withoutLeap([inverter(steep.points, 0)], 0.9, 1.1)).toBe(1.1);
  });

  test("needs few steps with a steep curve in a weak grid", () => {
    const network = street(1, { ...SOLAR, pMw: 0.02, snMva: 0.4, qCurve: [[1, 0.44], [1.01, 0], [1.02, 0], [1.03, -0.44]] });
    network.lines.update("Cable", { lengthKm: 4 });
    const { iterations, buses } = solve(network);
    expect(buses[1].vmPu).toBeCloseTo(1.0218, 4);
    // It takes 17 with jumps.
    expect(iterations).toBeLessThan(10);
  });
});

describe("a curve in a grid", () => {
  const withCurve = (qCurve: StaticGeneratorInput["qCurve"]): GridInput => ({ ...TOWN, staticGenerators: [{ ...TOWN.staticGenerators[0], qCurve }] });

  test("comes back out of JSON as it went in", () => {
    for (const qCurve of ["Q(V)", "cosPhi(P)", POINTS] as const) {
      const grid = withCurve(qCurve);
      expect(Network.fromJSON(grid).toJSON()).toEqual(grid);
      expect(Network.fromJSON(JSON.stringify(grid)).toJSON()).toEqual(grid);
    }
    expect(Network.fromJSON({ ...TOWN, staticGenerators: [{ ...SOLAR, qCurve: null }] } as never).staticGenerators.get("Solar").qCurve).toBeUndefined();
  });

  test("stays the same if somebody changes the list it came from, or the one that comes out", () => {
    const points = POINTS.map(([vmPu, share]) => [vmPu, share] as [number, number]);
    const network = Network.fromJSON(withCurve(points));
    points[0][1] = 1;
    const written = network.toJSON().staticGenerators![0].qCurve as unknown as Array<[number, number]>;
    expect(written).toEqual(POINTS);
    written[0][1] = 1;
    written.pop();
    expect(network.staticGenerators.get("Solar").qCurve).toEqual(POINTS);
    expect(network.toJSON()).toEqual(withCurve(POINTS));
  });

  test("can be changed, and taken away", () => {
    const { grid, notes } = changeGrid(TOWN, { staticGenerators: [{ name: "Sol*", qCurve: "Q(V)", snMva: 3.3 }] });
    expect(grid.staticGenerators).toEqual([{ ...TOWN.staticGenerators[0], qCurve: "Q(V)", snMva: 3.3 }]);
    expect(notes).toEqual(['Every static generator "Sol*" (1): qCurve unset -> "Q(V)", snMva unset -> 3.3.']);
    const again = changeGrid(grid, { staticGenerators: [{ name: "Solar", qCurve: null }] });
    expect(again.grid.staticGenerators).toEqual([{ ...TOWN.staticGenerators[0], snMva: 3.3 }]);
  });

  test.each([
    ["Q(U)", 'qCurve must be "Q(V)", "cosPhi(P)" or at least two points such as [[0.93, 0.44], [0.97, 0], [1.03, 0], [1.07, -0.44]], got "Q(U)".'],
    [[[1, 0]], "at least two points"],
    [[[0.93, 0.4], [1.07]], "at least two points"],
    [[[0.93, 0.4], [1.07, "0"]], "at least two points"],
    [[[93, 0.4], [107, -0.4]], "qCurve has a voltage of 93, but its voltages are in per unit, such as 0.93 for 93%."],
    [[[0.93, 44], [1.07, -44]], "qCurve has a reactive power of 44, but that is a share of snMva, such as 0.44 for 44%."],
    [[[0.93, 0.4], [1.03, 0], [1.03, -0.4]], "The voltages in qCurve have to rise, but 1.03 comes after 1.03."],
    [[[0.93, -0.4], [1.07, 0.4]], "The reactive power in qCurve must not rise with the voltage. Above 0, the inverter feeds it in, which raises the voltage."],
  ])("is refused as %j", (qCurve, message) => {
    expect(problemWith(qCurve)).toContain(message);
  });

  test("leaves short circuits as they are, apart from the size", () => {
    const currents = (solar: object) => runShortCircuit(Network.fromJSON({
      ...TOWN, externalGrids: [{ ...TOWN.externalGrids[0], sScMaxMva: 3000 }], generators: [], staticGenerators: [{ ...TOWN.staticGenerators[0], ...solar }],
    })).buses.map(({ ikssKa }) => ikssKa);
    expect(currents({ snMva: 3, qCurve: "Q(V)" })).toEqual(currents({ snMva: 3 }));
    expect(currents({ qCurve: "Q(V)", qMvar: 2 })).toEqual(currents({ snMva: 3 }));
  });
});

describe("the warnings", () => {
  const warningsFor = (solar: Partial<StaticGeneratorInput>, network = Network.fromJSON(TOWN)): readonly string[] => {
    network.staticGenerators.update("Solar", solar);
    return runPowerFlow(network).warnings;
  };

  test("name a rated power that cannot be right", () => {
    expect(warningsFor({ qCurve: "Q(V)", snMva: 3300 })).toEqual([
      expect.stringMatching(/^Static generator "Solar": snMva is 3300, .* (is in MVA|kVA)/),
    ]);
    expect(warningsFor({ qCurve: "Q(V)", snMva: 0.3 })).toEqual([
      'Static generator "Solar": snMva is 0.3, but it feeds in 3 MW. Its qCurve goes by snMva, the rated power.',
    ]);
    // Without a curve, it only matters for short circuits.
    expect(warningsFor({ snMva: 0.3 })).toEqual([]);
    expect(warningsFor({ qCurve: "cosPhi(P)", snMva: 2.8 })).toEqual([]);
  });

  test("say that the average of a year is no rated power", () => {
    const [warning] = warningsFor({ pMw: undefined, mwhPerYear: 3000, qCurve: "Q(V)" });
    expect(warning).toBe(
      'Static generator "Solar": it has no pMw, so its power is the average of a year, from mwhPerYear. The highest power is ' +
        "usually several times that, and so is the rated power. Give that as snMva, because the qCurve goes by it.",
    );
    expect(warningsFor({ pMw: undefined, mwhPerYear: 3000, qCurve: "Q(V)", snMva: 3 })[0]).toMatch(/usually several times that\.$/);
  });
});

describe("the summary", () => {
  const roofs = (count: number, qCurve?: "Q(V)"): Network =>
    street(1.04, ...Array.from({ length: count }, (_, i) => ({ name: `Roof ${i}`, bus: "Mill", pMw: 0.01, qCurve })));

  test("says what an inverter with a curve does", () => {
    const network = roofs(1, "Q(V)");
    const { qMvar } = solve(network).staticGenerator("Roof 0");
    expect(summarize(network, solve(network))).toContain(
      `\nStatic generator "Roof 0" supplies 0.01 MW and receives ${Number((-qMvar).toPrecision(3))} Mvar.`,
    );
    const many = roofs(7, "Q(V)");
    expect(summarize(many, solve(many))).toMatch(/\nAll 7 static generators with a qCurve together: supplies 0\.07 MW and receives [\d.]+ Mvar\./);
    expect(summarize(many, solve(many), { show: ["sources"] })).toMatch(/\nsource, MW and Mvar supplied\nGrid, [^]*\nRoof 0, 0\.01, -[\d.]+\nRoof 1, /);
    expect(summarize(many, solve(many), { show: ["Roof 3"] })).toMatch(/\nsource, MW and Mvar supplied\nRoof 3, 0\.01, -[\d.]+$/);
  });

  test("leaves out those with a fixed power", () => {
    const network = roofs(2);
    expect(summarize(network, solve(network), { show: ["sources"] })).not.toContain("Roof");
  });
});

describe("in outages and over time", () => {
  test("an outage gives the same as the grid without that line", () => {
    const grid: GridInput = { ...TOWN, staticGenerators: [{ ...TOWN.staticGenerators[0], qCurve: [[1, 0.4], [1.005, 0], [1.02, -0.4]] }] };
    const network = Network.fromJSON(grid);
    const outages = [...runOutages(network, ["lines", "transformers", "generators"])];
    expect(outages.map(({ name }) => name)).toContain("Solar");
    for (const { list, name, result } of outages) {
      const alone = solve(Network.fromJSON(changeGrid(grid, { [list]: [{ name, inService: false }] }).grid));
      if (!result.converged) throw new Error(result.reason);
      for (const [i, { vmPu }] of alone.buses.entries()) expect(result.buses[i].vmPu).toBeCloseTo(vmPu, 8);
      expect(result.staticGenerator("Solar").qMvar).toBeCloseTo(alone.staticGenerator("Solar").qMvar, 6);
    }
  });

  const DAY = { values: { sun: [0, 0, 0.1, 0.4, 0.8, 1, 0.9, 0.55, 0.3, 0.02, 0, 0], kilowatts: [0, 0, 9, 40, 80, 100, 90, 55, 30, 2, 0, 0] }, stepMinutes: 120 };
  const options = { profiles: DAY, checks: false } as const;

  /** Compares each moment with the same one calculated alone, and returns what the first inverter fed in. */
  function fedIn(network: Network, more: PowerFlowOptions = {}): number[] {
    const found: ConvergedPowerFlow[] = [];
    const { networkAt } = runTimeSeries(network, { ...options, ...more, onMoment: ({ result }) => void found.push(result as ConvergedPowerFlow) });
    expect(found).toHaveLength(12);
    for (const [step, result] of found.entries()) {
      const alone = solve(networkAt(step), { ...more, checks: false });
      expect(result.buses.map(({ vmPu }) => vmPu)).toEqual(alone.buses.map(({ vmPu }) => expect.closeTo(vmPu, 8)));
      expect(result.staticGenerators.map(({ qMvar }) => qMvar)).toEqual(alone.staticGenerators.map(({ qMvar }) => expect.closeTo(qMvar, 7)));
    }
    return found.map((result) => result.staticGenerators[0].qMvar);
  }

  test.each<[string, Partial<StaticGeneratorInput>]>([
    ["factors", { profile: "sun" }],
    ["values in kW", { profile: "kilowatts (kW)" }],
    ["the size of a year", { pMw: undefined, mwhPerYear: 300, profile: "sun" }],
    ["scaling", { pMw: 0.2, scaling: 0.5, profile: "sun" }],
  ])("every moment is the same as when calculated alone, with %s", (_case, solar) => {
    for (const qCurve of ["Q(V)", "cosPhi(P)", POINTS] as const) {
      const reactive = fedIn(street(1.03, { ...SOLAR, ...solar, qCurve }));
      // It is off at night, and draws most at noon.
      expect([reactive[0], reactive[11]]).toEqual([0, 0]);
      expect(Math.min(...reactive)).toBe(reactive[5]);
      expect(reactive[5]).toBeLessThan(-0.01);
    }
  });

  test("also next to tap changers and generators at their limits", () => {
    const grid: GridInput = {
      ...TOWN,
      transformers: TOWN.transformers.map((item) => ({ ...item, controlSide: "lv", vmLowerPu: 0.99, vmUpperPu: 1.025 })),
      generators: [{ ...TOWN.generators[0], minQMvar: -0.5, maxQMvar: 0.5 }],
      staticGenerators: [
        { ...TOWN.staticGenerators[0], pMw: 25, profile: "sun", qCurve: [[0.99, 0.4], [1, 0], [1.01, 0], [1.03, -0.4]] },
        { name: "Roofs", bus: "Mill", pMw: 0.08, profile: "sun", qCurve: "cosPhi(P)" },
        { name: "Wind", bus: "Market", pMw: 1, qCurve: "Q(V)" },
      ],
    };
    for (const moveTaps of [false, true]) {
      const reactive = fedIn(Network.fromJSON(grid), { enforceReactiveLimits: true, moveTaps });
      expect(new Set(reactive.map((q) => q.toFixed(6))).size).toBeGreaterThan(6);
    }
    const { networkAt } = runTimeSeries(Network.fromJSON(grid), { ...options, enforceReactiveLimits: true });
    const taps = Array.from({ length: 12 }, (_, step) => networkAt(step).transformers.get("Main transformer").tapPos);
    expect(taps).toEqual([0, 0, 0, 0, -1, -3, -3, -2, -1, 0, 0, 0]);
  });

  test("the highest power over time stands for an unknown size, and the results say so", () => {
    const { snMva: _, ...solar } = SOLAR;
    const run = (more: object) => runTimeSeries(street(1.03, { ...solar, ...more, qCurve: "Q(V)" }), options);
    const byEnergy = run({ pMw: undefined, mwhPerYear: 876, profile: "sun" });
    expect(byEnergy.networkAt("10:00").staticGenerators.get("Solar").snMva).toBeCloseTo((0.1 * 12) / 4.07, 9);
    expect(byEnergy.assumptions).toEqual([
      'There is no snMva for Static generator "Solar", so the qCurve goes by the highest power over time.',
    ]);
    // The power itself is known here, and never higher.
    const byPower = run({ profile: "sun" });
    expect(byPower.networkAt("06:00").staticGenerators.get("Solar").snMva).toBe(0.1);
    expect(byPower.assumptions).toEqual([]);
    const known = run({ pMw: undefined, mwhPerYear: 876, profile: "sun", snMva: 0.25 });
    expect(known.networkAt("10:00").staticGenerators.get("Solar").snMva).toBe(0.25);
    expect(known.assumptions).toEqual([]);
  });

  test("an engine of one's own gets the curve too", () => {
    const network = street(1.03, { ...SOLAR, qCurve: "Q(V)", profile: "sun" });
    const quick = runTimeSeries(network, options);
    const slow = runTimeSeries(network, { ...options, engine: { solve: (...given) => builtInEngine.solve(...given) } });
    expect(slow.buses[1].highest!.value).toBeCloseTo(quick.buses[1].highest!.value, 8);
    expect(slow.energy.lossesMwh).toBeCloseTo(quick.energy.lossesMwh, 8);
  });
});
