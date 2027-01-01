import { describe, expect, test } from "vitest";
import { type LineInput, Network, type PowerFlowResult, runPowerFlow } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { solveNewtonRaphson } from "../../src/solver/newton-raphson.ts";
import { raiseLoad } from "../../src/solver/raise-load.ts";
import { TOWN } from "../checks/town.ts";

function twoBuses(kv: number, line: Omit<LineInput, "fromBus" | "toBus">): Network {
  const network = new Network();
  network.addBus({ name: "A", vnKv: kv });
  network.addBus({ name: "B", vnKv: kv });
  network.addExternalGrid({ bus: "A" });
  network.addLine({ name: "Line", fromBus: "A", toBus: "B", ...line });
  return network;
}

describe("the load that a line can carry matches the exact formula", () => {
  test.each([
    ["a cable, resistive load", 0.206, 0.116, 0],
    ["a cable, usual load", 0.206, 0.116, 0.33],
    ["an overhead line, usual load", 0.194, 0.337, 0.33],
    ["an overhead line, very inductive load", 0.194, 0.337, 1.2],
    ["an overhead line, capacitive load", 0.194, 0.337, -0.3],
  ])("%s", (_case, r, x, tan) => {
    const network = twoBuses(20, { lengthKm: 10, rOhmPerKm: r, xOhmPerKm: x, cNfPerKm: 0 });
    const cos = 1 / Math.hypot(1, tan);
    const highestMva = 20 ** 2 / (2 * 10 * (Math.hypot(r, x) + r * cos + x * cos * tan));

    // Up to the limit there is a solution, and beyond it the limit is what gets reported.
    for (const times of [0.98, 1.02, 1.5, 3, 40]) {
      const pMw = highestMva * times * cos;
      const { share } = raiseLoad(buildGridModel(withLoad(network, pMw, pMw * tan)), 1e-9, 15).at(-1)!;
      if (times < 1) expect(share).toBe(1);
      else expect(share * times).toBeGreaterThan(0.985);
      expect(share * times).toBeLessThanOrEqual(1);
    }
  });

  function withLoad(network: Network, pMw: number, qMvar: number): Network {
    const copy = Network.fromJSON(network.toJSON());
    copy.addLoad({ bus: "B", pMw, qMvar });
    return copy;
  }
});

describe("the solution that a real grid would never reach is not reported", () => {
  test("in an unloaded grid, where all voltages are 0", () => {
    // 425 km of overhead line feed 60 km of cable, which lifts the voltage far above normal. Solving directly ends at
    // 0 pu instead, which satisfies the equations as well, because no voltage means no power.
    const network = new Network({ frequencyHz: 60 });
    for (const name of ["A", "B", "C"]) network.addBus({ name, vnKv: 345 });
    network.addExternalGrid({ bus: "A" });
    network.addLine({ fromBus: "A", toBus: "B", lengthKm: 425, rOhmPerKm: 0.0085, xOhmPerKm: 0.324, cNfPerKm: 0 });
    network.addLine({ fromBus: "B", toBus: "C", lengthKm: 60, rOhmPerKm: 0.0113, xOhmPerKm: 0.228, cNfPerKm: 220 });
    const direct = solveNewtonRaphson(buildGridModel(network), 1e-9, 30);
    expect([direct.status, direct.vm[1] < 0.01]).toEqual(["converged", true]);

    const result = runPowerFlow(network);
    if (!result.converged) throw new Error(result.reason);
    // Without losses this is a voltage divider: a reactance feeding a line with one capacitor at each end.
    const [xFeeder, xCable] = [0.324 * 425, 0.228 * 60];
    const halfB = (2 * Math.PI * 60 * 220e-9 * 60) / 2;
    const bEnd = halfB / (1 - xCable * halfB);
    expect(result.bus("B").vmPu / (1 / (1 - xFeeder * (halfB + bEnd)))).toBeCloseTo(1, 2);
    expect(result.warnings.join()).toMatch(/Bus "C": 3\.\d+ pu is far above what a real grid runs at/);
  });

  // Two feeders at their second solution look like a usable one, because the signs of their determinants cancel out.
  test.each([
    ["when all its voltages look possible", 1, "unusable"],
    ["in two feeders at the same time", 2, "converged"],
  ])("%s", (_case, feeders, status) => {
    // Long overhead lines feed 70 km of cable, which lifts the voltage. pandapower confirms both solutions: a flat start
    // ends at 0.7011 pu at D, and raising the load in 100 steps ends at 1.4654 pu.
    const network = new Network({ frequencyHz: 50 });
    network.addBus({ name: "A", vnKv: 110 });
    network.addExternalGrid({ bus: "A" });
    const overhead = { rOhmPerKm: 0.1, xOhmPerKm: 0.46, cNfPerKm: 9 };
    for (let i = 0; i < feeders; i++) {
      const [b, c, d] = ["B", "C", "D"].map((name) => network.addBus({ name: `${name}${i || ""}`, vnKv: 110 }));
      network.addLine({ fromBus: "A", toBus: b, lengthKm: 30, ...overhead });
      network.addLine({ fromBus: b, toBus: c, lengthKm: 110, ...overhead });
      network.addLine({ fromBus: c, toBus: d, lengthKm: 70, rOhmPerKm: 0.02, xOhmPerKm: 0.1, cNfPerKm: 240 });
      network.addLoad({ bus: c, pMw: 70 });
      network.addLoad({ bus: d, pMw: 30 });
      network.addShunt({ bus: c, qMvar: -20 });
    }
    const inWords = (vm: Iterable<number>) => [...new Set(Array.from(vm, (value) => value.toFixed(4)))];
    const direct = solveNewtonRaphson(buildGridModel(network), 1e-9, 30);
    expect([direct.status, ...inWords(direct.vm)]).toEqual([status, "1.0000", "0.8782", "0.6936", "0.7011"]);

    const result = runPowerFlow(network);
    if (!result.converged) throw new Error(result.reason);
    expect(inWords(result.buses.map((bus) => bus.vmPu))).toEqual(["1.0000", "1.0648", "1.4408", "1.4654"]);
    expect(result.warnings.join()).toContain('Bus "D": 1.47 pu is far above what a real grid runs at. Also above 1.2 pu: ');
  });

  test("in a loaded grid", () => {
    // With x = 0.4 pu and P = 1 pu, v^4 - v^2 + 0.16 = 0. That gives 0.894 pu, or 0.447 pu for the other solution.
    const network = twoBuses(20, { lengthKm: 1, rOhmPerKm: 0, xOhmPerKm: 0.4, cNfPerKm: 0 });
    network.addLoad({ bus: "B", pMw: 400 });
    const model = buildGridModel(network);
    const from = (vm: number, va: number) => {
      const start = { ...model, vmStart: Float64Array.of(1, vm), vaStart: Float64Array.of(0, va) };
      return solveNewtonRaphson(start, 1e-9, 30);
    };
    const usable = from(1, 0);
    expect([usable.status, usable.vm[1].toFixed(3)]).toEqual(["converged", "0.894"]);
    const other = from(0.45, -1.1);
    expect([other.status, other.vm[1].toFixed(3)]).toEqual(["unusable", "0.447"]);
    // It is no better if the calculation starts right there.
    expect(from(other.vm[1], other.va[1]).status).toBe("unusable");
  });

  describe("on 650 to 760 km of 380 kV cable", () => {
    // Nobody would build this, but few other grids are as good at leading a calculation astray. pandapower confirms all
    // answers, raising the load in 2,000 steps from the voltages without load. It finds a solution up to 78% of the first
    // load, and all of the other two.
    type Cable = [from: number, lengthKm: number, pMw: number, qMvar: number];
    const build = (cables: Cable[], vmPu = 1.05, rOhmPerKm = 0.02): Network => {
      const network = new Network({ frequencyHz: 50 });
      const buses = [network.addBus({ vnKv: 380 })];
      network.addExternalGrid({ bus: buses[0], vmPu });
      for (const [from, lengthKm, pMw, qMvar] of cables) {
        const bus = network.addBus({ name: `End of cable ${buses.length}`, vnKv: 380 });
        network.addLine({ fromBus: buses[from], toBus: bus, lengthKm, rOhmPerKm, xOhmPerKm: 0.13, cNfPerKm: 180 });
        network.addLoad({ bus, pMw, qMvar });
        buses.push(bus);
      }
      return network;
    };
    const voltages = (network: Network): string[] => {
      const result = runPowerFlow(network);
      if (!result.converged) throw new Error(result.reason);
      return result.buses.map(({ vmPu }) => vmPu.toFixed(4));
    };

    test("where the full load has another solution, at 0.51 to 0.64 pu", () => {
      const network = build([[0, 250, 1500, 300], [1, 250, -800, 0], [2, 200, 1200, -300]]);
      expect(runPowerFlow(network)).toMatchObject({ converged: false, carriesPercent: 77 });
    });

    test("where the voltages change fast on the way to the right one", () => {
      const network = build([[0, 150, 1500, -200], [1, 250, 1000, 0], [2, 100, 400, -100], [3, 150, -400, 0]]);
      expect(voltages(network)).toEqual(["1.0500", "0.4740", "1.3295", "1.5738", "1.7210"]);
    });

    test("where the calculation first meets another solution, at 0.71 pu", () => {
      const cables: Cable[] = [[0, 36, 0, 0], [1, 220, 100, 80], [2, 200, 700, 400], [1, 200, 600, 400], [4, 100, 400, 300]];
      const network = build(cables, 1.06, 0.14);
      network.addGenerator({ bus: "End of cable 4", pMw: 0, vmPu: 1 });
      network.addShunt({ bus: "End of cable 3", pMw: 0, qMvar: -200 });
      expect(voltages(network)).toEqual(["1.0600", "1.0258", "1.0159", "0.9382", "1.0000", "0.9664"]);
    });
  });
});

describe("when there is no solution, the reason names", () => {
  const reasonFor = (changes: object): Extract<PowerFlowResult, { converged: false }> => {
    const result = runPowerFlow(Network.fromJSON({ ...TOWN, ...changes }));
    if (result.converged) throw new Error("should have no solution");
    return result;
  };

  test("how much load the grid can carry, and where it gives out", () => {
    const load = (pMw: number) => ({ loads: [{ name: "Town load", bus: "Market", pMw, qMvar: 0.3 * pMw }], staticGenerators: [] });
    const { reason, carriesPercent } = reasonFor(load(60));
    expect(reason).toMatch(
      /^The grid can carry only about \d+% of this load \(60 MW, 55 MW of it from external grids\)\. Above that the voltage collapses, first at bus "Solar park", where it is 0\.\d+ pu by then\. The largest voltage difference is across Line "Overhead line"\.$/,
    );
    // Just below that load there is a solution, and just above it there is none.
    const limit = 0.6 * carriesPercent;
    expect(runPowerFlow(Network.fromJSON({ ...TOWN, ...load(limit * 0.98) })).converged).toBe(true);
    expect(runPowerFlow(Network.fromJSON({ ...TOWN, ...load(limit * 1.03) })).converged).toBe(false);
  });

  test("generation if there is no load", () => {
    const { reason } = reasonFor({ loads: [], staticGenerators: [{ bus: "Solar park", pMw: 400 }] });
    expect(reason).toMatch(/^The grid can carry only about \d+% of this generation \(405 MW\)\. /);
  });

  test("generation if there is more of it than load", () => {
    const { reason } = reasonFor({ staticGenerators: [{ bus: "Solar park", pMw: 400 }] });
    expect(reason).toMatch(/ of this generation \(405 MW, 401 MW of it to external grids\)\. /);
  });

  const kwAsMw = [{ name: "Town load", bus: "Market", pMw: 4000, qMvar: 1200 }];
  test("the probable cause that the checks found", () => {
    const { reason, carriesPercent } = reasonFor({ loads: kwAsMw });
    expect(carriesPercent).toBeLessThan(2);
    expect(reason).toMatch(/Probable cause: Load "Town load": pMw is 4000, .* so 4000 kW is 4\.$/);
  });

  test("a wrong load before other values that look wrong", () => {
    const [main, local] = TOWN.transformers;
    const { reason, warnings } = reasonFor({ loads: kwAsMw, transformers: [main, { ...local, vkrPercent: 0.01425 }] });
    expect(reason).toMatch(/Probable cause: Load "Town load": /);
    expect(warnings.join()).toContain("vkrPercent is 0.01425");
  });

  test("no cause if only a limit looks wrong, because limits do not change the voltages", () => {
    const [overhead, solar, street] = TOWN.lines;
    const tooMuch = [{ bus: "Market", pMw: 60, qMvar: 18 }];
    const { reason, warnings } = reasonFor({ loads: tooMuch, lines: [overhead, { ...solar, maxIKa: 319 }, street] });
    expect(reason).not.toContain("Probable cause");
    expect(warnings.join()).toContain("maxIKa is 319");
  });

  test("the unit, if the grid carries next to nothing and has no limits that a load could exceed", () => {
    const network = twoBuses(20, { lengthKm: 60, rOhmPerKm: 0.594, xOhmPerKm: 0.372, cNfPerKm: 9.5 });
    network.addLoad({ bus: "B", pMw: 150 });
    const result = runPowerFlow(network);
    expect(result).toMatchObject({ converged: false, warnings: [] });
    expect(result).toHaveProperty("reason", expect.stringMatching(/ Probable cause: pMw and qMvar are in kW and kvar instead of MW and Mvar\.$/));
  });

  test("the load even if it is a million times too large", () => {
    const { reason } = reasonFor({ loads: [{ name: "Town load", bus: "Market", pMw: 4_000_000 }] });
    expect(reason).toMatch(/^The grid can carry only about 0\.00\d+% of this load \(4,000,000 MW, .* Probable cause: Load "Town load": pMw is 4000000, /);
  });

  test("held voltages that do not fit together", () => {
    // Without power, a generator behind a cable with little reactance cannot lift the voltage by 10 percent.
    const network = twoBuses(0.4, { lengthKm: 0.2, rOhmPerKm: 0.642, xOhmPerKm: 0.083, cNfPerKm: 0 });
    network.addGenerator({ bus: "B", pMw: 0, vmPu: 1.1 });
    expect(runPowerFlow(network)).toMatchObject({
      converged: false,
      carriesPercent: 0,
      reason: 'There is no solution even without load. Check vmPu, the voltage that each generator holds, first at bus "B".',
    });
  });
});
