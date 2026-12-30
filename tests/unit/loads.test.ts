import { describe, expect, test } from "vitest";
import {
  changeGrid, type ConvergedPowerFlow, type GridInput, type LoadInput, Network, type PowerFlowOptions, runOutages, runPowerFlow,
  summarize,
} from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";

const CABLE = { rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261, maxIKa: 0.27 };
const HEATERS = { name: "Heaters", bus: "Mill", pMw: 0.06, qMvar: 0.015 };
/** A quarter of the active power is the same at any voltage. */
const SHARES = { constZPPercent: 40, constIPPercent: 35, constZQPercent: 90, constIQPercent: 0 };

/** 300 m of cable from a transformer to a mill, with this voltage at the start. */
function street(vmPu: number, ...loads: LoadInput[]): Network {
  const network = new Network({ frequencyHz: 50 });
  for (const name of ["Station", "Mill"]) network.addBus({ name, vnKv: 0.4 });
  network.addExternalGrid({ name: "Grid", bus: "Station", vmPu });
  network.addLine({ name: "Cable", fromBus: "Station", toBus: "Mill", lengthKm: 0.3, ...CABLE });
  for (const load of loads) network.addLoad(load);
  return network;
}
function solve(network: Network, options?: PowerFlowOptions): ConvergedPowerFlow {
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  return result;
}

describe("a load that depends on the voltage", () => {
  test("draws what its shares say at the voltage of its bus", () => {
    const result = solve(street(0.95, { ...HEATERS, scaling: 0.8, ...SHARES }));
    const { vmPu, pMw, qMvar } = result.bus("Mill");
    expect(vmPu).toBeLessThan(0.93);
    expect(pMw).toBeCloseTo(0.8 * 0.06 * (0.25 + 0.35 * vmPu + 0.4 * vmPu ** 2), 12);
    expect(qMvar).toBeCloseTo(0.8 * 0.015 * (0.1 + 0.9 * vmPu ** 2), 12);
    expect(result.load("Heaters")).toEqual({ id: 0, name: "Heaters", pMw, qMvar });
    expect(result.totals.loadMw).toBe(pMw);
    const { generationMw, lossesMw } = result.totals;
    expect(generationMw - lossesMw).toBeCloseTo(pMw, 7);
  });

  test("is like a shunt with a constant impedance only", () => {
    const { name, ...power } = HEATERS;
    const asShunt = street(1.04);
    asShunt.addShunt(power);
    const asLoad = street(1.04, { ...HEATERS, constZPPercent: 100, constZQPercent: 100 });
    const [a, b] = [asLoad, asShunt].map((network) => solve(network));
    expect(a.bus("Mill").vmPu).toBeCloseTo(b.bus("Mill").vmPu, 12);
    expect(a.load(name).pMw).toBeCloseTo(b.shunts[0].pMw, 12);
    expect(a.load(name).qMvar).toBeCloseTo(b.shunts[0].qMvar, 12);
  });

  test("draws the same current at any voltage with a constant current only", () => {
    const currentAt = (vmPu: number): number => {
      const load = { ...HEATERS, constIPPercent: 100, constIQPercent: 100 };
      const network = street(vmPu, load);
      network.lines.update("Cable", { cNfPerKm: 0 });
      return solve(network).line("Cable").iToKa;
    };
    expect(currentAt(1)).toBeCloseTo(Math.hypot(0.06, 0.015) / (Math.sqrt(3) * 0.4), 8);
    expect(currentAt(0.9)).toBeCloseTo(currentAt(1), 8);
  });

  test("keeps its own shares next to other loads", () => {
    const steady = { name: "Pump", bus: "Mill", pMw: 0.03 };
    const result = solve(street(1, { ...HEATERS, ...SHARES }, steady));
    const { vmPu, pMw } = result.bus("Mill");
    expect(result.load("Pump").pMw).toBe(0.03);
    expect(pMw).toBeCloseTo(0.03 + 0.06 * (0.25 + 0.35 * vmPu + 0.4 * vmPu ** 2), 12);
  });

  test("also counts next to a generator or an external grid that holds the voltage", () => {
    const load = { ...HEATERS, bus: "Station", ...SHARES };
    const atGrid = solve(street(1.05, load));
    const drawn = 0.06 * (0.25 + 0.35 * 1.05 + 0.4 * 1.05 ** 2);
    expect(atGrid.externalGrid("Grid").pMw).toBeCloseTo(drawn + atGrid.totals.lossesMw, 7);

    const network = street(1, { ...HEATERS, ...SHARES });
    network.addGenerator({ name: "Battery", bus: "Mill", pMw: 0.02, vmPu: 1.02, minQMvar: -0.1, maxQMvar: 0.002 });
    const free = solve(network);
    const reactive = 0.015 * (0.1 + 0.9 * 1.02 ** 2);
    expect(free.generator("Battery").qMvar - free.line("Cable").qToMvar).toBeCloseTo(reactive, 7);
    // At its limit, it is a source with that reactive power.
    const limited = solve(network, { enforceReactiveLimits: true });
    expect(limited.generator("Battery").limitedBy).toBe("maxQMvar");
    network.addStaticGenerator({ bus: "Mill", pMw: 0.02, qMvar: 0.002 });
    network.generators.update("Battery", { inService: false });
    expect(limited.bus("Mill").vmPu).toBeCloseTo(solve(network).bus("Mill").vmPu, 7);
  });

  test("draws less at a low voltage, so a grid can carry more of it", () => {
    const load = (shares: object) => runPowerFlow(street(1, { ...HEATERS, pMw: 3, qMvar: 0.6, ...shares }));
    // Without the capacitance of the cable, this is a quadratic equation for the voltage.
    const z = 0.3 * Math.hypot(0.208, 0.08);
    const drop = (0.3 * (0.208 * 3 + 0.08 * 0.6)) / 0.4 ** 2;
    expect(load({})).toMatchObject({ converged: false, carriesPercent: 20 });
    expect(0.5 / (drop + (z * Math.hypot(3, 0.6)) / 0.4 ** 2)).toBeCloseTo(0.2, 2);

    // With a constant current, the voltage falls in proportion to the load until there is none left. The equations also
    // have a solution for more than that, with 0 pu, because no voltage means no power.
    const current = load({ constIPPercent: 100, constIQPercent: 100 });
    expect(current).toMatchObject({ converged: false, carriesPercent: 78 });
    expect(0.4 ** 2 / (z * Math.hypot(3, 0.6))).toBeCloseTo(0.78, 2);
    expect(current).toHaveProperty("reason", expect.stringMatching(/ of this load \(3 MW\)\. Above that the voltage collapses, first at bus "Mill"/));

    // With a constant impedance, there is no limit.
    const impedance = load({ constZPPercent: 100, constZQPercent: 100 });
    if (!impedance.converged) throw new Error(impedance.reason);
    expect(impedance.bus("Mill").vmPu).toBeCloseTo(1 / Math.sqrt(1 + 2 * drop + ((z * Math.hypot(3, 0.6)) / 0.4 ** 2) ** 2), 3);
  });

  test("counts with its power at 1 pu if it has no supply", () => {
    const network = street(1, { ...HEATERS, ...SHARES }, { name: "Off", bus: "Station", pMw: 1, inService: false });
    network.lines.update("Cable", { inService: false });
    const result = solve(network);
    expect(result.loads.map(({ pMw, qMvar }) => [pMw, qMvar])).toEqual([[0, 0], [0, 0]]);
    expect(result.totals).toMatchObject({ loadMw: 0, unsuppliedLoadMw: 0.06 });
  });

  test("changes with the voltage in outages too", () => {
    const loads = [{ ...TOWN.loads[0], constZPPercent: 100, constZQPercent: 100 }, TOWN.loads[1]];
    const network = Network.fromJSON({ ...TOWN, loads });
    network.generators.update("Power plant", { inService: false });
    const [outage] = [...runOutages(network, ["transformers"])].filter(({ name }) => name === "Local transformer");
    if (!outage.result.converged) throw new Error(outage.result.reason);
    const { vmPu, pMw } = outage.result.bus("Market");
    expect(pMw).toBeCloseTo(4 * vmPu ** 2, 9);
    expect(vmPu).not.toBeCloseTo(1, 3);
  });

  test("shows in the summary", () => {
    const network = street(0.95, { ...HEATERS, ...SHARES }, { bus: "Station", pMw: 0.02 });
    expect(summarize(network, solve(network))).toContain(" Loads draw 0.0749 MW, instead of 0.08 MW at 1 pu.\n");
    const steady = street(0.95, HEATERS);
    expect(summarize(steady, solve(steady))).toContain(" Loads draw 0.06 MW.\n");
  });

  test("comes back out of JSON as it went in, and can be changed", () => {
    const grid: GridInput = { ...TOWN, loads: [{ ...TOWN.loads[0], ...SHARES, constIQPercent: 5 }] };
    expect(Network.fromJSON(grid).toJSON()).toEqual(grid);
    const { grid: changed, notes } = changeGrid(grid, { loads: [{ name: "Town load", constZPPercent: 50 }] });
    expect(changed.loads).toMatchObject([{ constZPPercent: 50, constIPPercent: 35 }]);
    expect(notes).toEqual(['Load "Town load": constZPPercent 40 -> 50.']);
  });
});

describe("mistakes with these shares", () => {
  const warningsFor = (shares: Partial<LoadInput>): readonly string[] => runPowerFlow(street(1, { ...HEATERS, ...shares })).warnings;

  test("get a warning", () => {
    expect(warningsFor({ constZPPercent: 0.4, constIQPercent: 1 })).toEqual([
      'Load "Heaters": constZPPercent is 0.4. It is in percent, so a share of 0.4 is 40.',
      'Load "Heaters": constIQPercent is 1. It is in percent, so a share of 1 is 100.',
    ]);
    expect(warningsFor({ constZPPercent: 60, constIPPercent: 60 })).toEqual([
      'Load "Heaters": constZPPercent is 60 and constIPPercent 60, which leaves -20% for constant power. Only shares that ' +
        "somebody has measured can be below 0 or above 100.",
    ]);
    // The shares of households that a well-known study has measured.
    expect(warningsFor({ constZPPercent: 85, constIPPercent: -112 })).toEqual([
      expect.stringContaining("constZPPercent is 85 and constIPPercent -112, which leaves 127% for constant power."),
    ]);
  });

  test("do not include shares that are fine", () => {
    for (const shares of [SHARES, { constZPPercent: 14.9, constIPPercent: 85.1 }, { constZPPercent: 100, constIQPercent: 100 }]) {
      expect(warningsFor(shares)).toEqual([]);
    }
  });

  test("are refused if they are no numbers", () => {
    expect(() => street(1, { ...HEATERS, constZPPercent: "40%" as never })).toThrow('constZPPercent must be a number, got "40%".');
  });
});
