import { describe, expect, test } from "vitest";
import { type ConvergedPowerFlow, Network, runPowerFlow } from "../../src/index.ts";

const OVERHEAD = { rOhmPerKm: 0.03, xOhmPerKm: 0.26, cNfPerKm: 13.7 };
const CABLE = { rOhmPerKm: 0.122, xOhmPerKm: 0.112, cNfPerKm: 304 };

function solve(network: Network): ConvergedPowerFlow {
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  return result;
}

describe("lines with so little impedance that rounding exceeds the usual tolerance", () => {
  // Next to these, a power of 1 MW is the difference between numbers of a million MW and more.
  test.each([10, 1, 0.1])("%d m at 380 kV", (metres) => {
    const network = new Network({ frequencyHz: 50 });
    for (const name of ["Grid", "Station", "Busbar", "Town"]) network.addBus({ name, vnKv: 380 });
    network.addExternalGrid({ bus: "Grid" });
    network.addLine({ fromBus: "Grid", toBus: "Station", lengthKm: 50, ...OVERHEAD });
    const short = network.addLine({ fromBus: "Station", toBus: "Busbar", lengthKm: metres / 1000, ...OVERHEAD });
    network.addLine({ fromBus: "Busbar", toBus: "Town", lengthKm: 50, ...OVERHEAD });
    network.addLoad({ bus: "Town", pMw: 380, qMvar: 95 });
    const result = solve(network);

    // The same grid, with a closed switch in place of the short line.
    network.lines.update(short, { inService: false });
    network.addSwitch({ bus: "Station", toBus: "Busbar" });
    const joined = solve(network);
    for (const { id, vmPu, vaDegree } of result.buses) {
      expect(Math.abs(vmPu - joined.bus(id).vmPu)).toBeLessThan(1e-5);
      expect(Math.abs(vaDegree - joined.bus(id).vaDegree)).toBeLessThan(1e-3);
    }
    expect(result.iterations).toBeLessThan(6);
  });

  test("many of them at one bus", () => {
    const network = new Network({ frequencyHz: 50 });
    const [grid, hub] = [network.addBus({ vnKv: 380 }), network.addBus({ vnKv: 380 })];
    network.addExternalGrid({ bus: grid });
    network.addLine({ fromBus: grid, toBus: hub, lengthKm: 10, ...OVERHEAD });
    for (let i = 0; i < 5000; i++) {
      const bus = network.addBus({ vnKv: 380 });
      network.addLine({ fromBus: hub, toBus: bus, lengthKm: 0.1, ...OVERHEAD });
      network.addLoad({ bus, pMw: 0.1 });
    }
    expect(solve(network).iterations).toBeLessThan(6);
  });
});

// This takes a few seconds, and longer on a computer that has other work to do.
describe("a grid with 30,000 buses", { timeout: 60_000 }, () => {
  /** 500 cables with 60 villages each. */
  function country(villageMw: number): Network {
    const network = new Network({ frequencyHz: 50 });
    const station = network.addBus({ name: "Station", vnKv: 20 });
    network.addExternalGrid({ bus: station });
    for (let i = 0; i < 500; i++) {
      let last = station;
      for (let k = 1; k <= 60; k++) {
        const bus = network.addBus({ name: `Village ${i}-${k}`, vnKv: 20 });
        network.addLine({ fromBus: last, toBus: bus, lengthKm: 0.4, ...CABLE });
        network.addLoad({ bus, pMw: i === 0 ? villageMw : 0.05, qMvar: 0 });
        last = bus;
      }
    }
    return network;
  }

  test("is solved", () => {
    const result = solve(country(0.05));
    // All cables are the same, so the whole grid is as good as one of them.
    expect(result.bus("Village 0-60").vmPu).toBeCloseTo(result.bus("Village 499-60").vmPu, 10);
    expect(result.bus("Village 0-60").vmPu).toBeLessThan(1);
  });

  test("gets a reason if one cable has too much load", () => {
    const result = runPowerFlow(country(3));
    expect(result).toHaveProperty("reason", expect.stringMatching(/^The grid can carry only about \d+% of this load .* first at bus "Village 0-60"/));
  });
});
