import { describe, expect, test } from "vitest";
import {
  type ExternalGridInput, type LineInput, Network, NetworkError, runShortCircuit, type ShortCircuitOptions,
} from "../../src/index.ts";

const CABLE = { lengthKm: 5, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 };
const STRONG = { sScMaxMva: 500, sScMinMva: 300, rxMax: 0.1 };

/** A cable from a station to a village. */
function village(grid: Partial<ExternalGridInput> = STRONG, line: Partial<LineInput> = {}, frequencyHz = 50): Network {
  const network = new Network({ frequencyHz });
  network.addBus({ name: "Station", vnKv: 20 });
  network.addBus({ name: "Village", vnKv: 20 });
  network.addExternalGrid({ name: "Grid", bus: "Station", ...grid });
  network.addLine({ name: "Cable", fromBus: "Station", toBus: "Village", ...CABLE, ...line });
  return network;
}

describe("currents", () => {
  test("follow from the short-circuit power of the grid and the impedance on the way", () => {
    const { buses, bus } = runShortCircuit(village());
    const station = bus("Station");
    expect(station.ikssKa).toBeCloseTo(500 / (Math.sqrt(3) * 20), 12);
    expect(station.skssMva).toBeCloseTo(500, 10);
    // 1.1 * 20 kV squared / 500 MVA is 0.88 ohm. R/X is 0.1.
    const x = 0.88 / Math.sqrt(1.01);
    const [r, xAll] = [0.1 * x + 5 * 0.16, x + 5 * 0.12];
    expect(buses[1]).toMatchObject({ name: "Village", energised: true });
    expect(bus("Village").rkOhm).toBeCloseTo(r, 12);
    expect(bus("Village").xkOhm).toBeCloseTo(xAll, 12);
    expect(bus("Village").ikssKa).toBeCloseTo((1.1 * 20) / (Math.sqrt(3) * Math.hypot(r, xAll)), 12);
  });

  test("between two phases are lower by the root of 3, over 2", () => {
    const [three, two] = [runShortCircuit(village()), runShortCircuit(village(), { fault: "2ph" })];
    for (const field of ["ikssKa", "ipKa", "ithKa"] as const) {
      expect(two.bus("Village")[field] / three.bus("Village")[field]).toBeCloseTo(Math.sqrt(3) / 2, 12);
    }
    expect(two.bus("Village").skssMva).toBeUndefined();
  });

  test.each([[50, 1], [60, 0.3], [60, 0.05]])("heat as much as the real one at %s Hz in %s s", (frequencyHz, tkS) => {
    const { ikssKa, ipKa, ithKa } = runShortCircuit(village(STRONG, {}, frequencyHz), { tkS }).bus("Station");
    // The current is a wave plus a part that fades. Half a period after the fault, that part has the size that the peak
    // shows. Here both are squared and added up over the time of the fault, leaving out what the wave does to the other.
    const left = ipKa / (Math.SQRT2 * ikssKa) - 1;
    const steps = 100_000;
    let heat = 0;
    for (let k = 0; k < steps; k++) {
      const periods = ((k + 0.5) / steps) * tkS * frequencyHz;
      heat += ((ikssKa ** 2 + (Math.SQRT2 * ikssKa * left ** (2 * periods)) ** 2) * tkS) / steps;
    }
    expect(ithKa).toBeCloseTo(Math.sqrt(heat / tkS), 6);
  });

  test("do not fade without resistance", () => {
    const { ikssKa, ipKa, ithKa } = runShortCircuit(village({ ...STRONG, rxMax: 0 })).bus("Station");
    expect(ipKa / ikssKa).toBeCloseTo(2 * Math.SQRT2, 12);
    expect(ithKa / ikssKa).toBeCloseTo(Math.sqrt(3), 12);
  });

  test("have a first peak of at most twice the height, even with a negative resistance", () => {
    const { ikssKa, ipKa, ithKa } = runShortCircuit(village(STRONG, { rOhmPerKm: -0.1 }), { checks: false }).bus("Village");
    expect(ipKa / ikssKa).toBeCloseTo(2 * Math.SQRT2, 12);
    expect(ithKa / ikssKa).toBeCloseTo(Math.sqrt(3), 12);
  });

  test("count each source at a bus on its own", () => {
    const together = village();
    together.addExternalGrid({ bus: "Station", sScMaxMva: 200, rxMax: 1.5 });
    const apart = village();
    apart.addBus({ name: "Next door", vnKv: 20 });
    apart.addExternalGrid({ bus: "Next door", sScMaxMva: 200, rxMax: 1.5 });
    apart.addLine({ fromBus: "Station", toBus: "Next door", ...CABLE, lengthKm: 1e-6 });
    const [a, b] = [runShortCircuit(together), runShortCircuit(apart, { checks: false })];
    for (const name of ["Station", "Village"]) {
      for (const field of ["ikssKa", "ipKa", "ithKa"] as const) expect(a.bus(name)[field]).toBeCloseTo(b.bus(name)[field], 4);
    }
  });

  test("are 0 where nothing feeds a fault", () => {
    const network = village();
    network.addBus({ name: "Island", vnKv: 20 });
    network.buses.update("Village", { inService: false });
    const { bus } = runShortCircuit(network);
    for (const name of ["Island", "Village"]) {
      expect(bus(name)).toMatchObject({ energised: false, ikssKa: 0, ipKa: 0, ithKa: 0, rkOhm: Infinity });
    }
  });

  test.each([
    [0.4, 1.1, 1.05, 0.9, 0.95],
    [1, 1.1, 1.05, 0.9, 0.95],
    [1.1, 1.1, 1.1, 1, 1],
    [110, 1.1, 1.1, 1, 1],
  ])("take the voltage factors of the standard at %s kV", (vnKv, max, narrowMax, min, narrowMin) => {
    const network = new Network();
    network.addBus({ name: "A", vnKv });
    network.addExternalGrid({ bus: "A", sScMaxMva: vnKv * 10, sScMinMva: vnKv * 10 });
    const factor = (options: ShortCircuitOptions): number => {
      const { ikssKa, rkOhm, xkOhm } = runShortCircuit(network, options).buses[0];
      return (ikssKa * Math.sqrt(3) * Math.hypot(rkOhm, xkOhm)) / vnKv;
    };
    expect(factor({ case: "max" })).toBeCloseTo(max, 12);
    expect(factor({ case: "max", lvTolPercent: 6 })).toBeCloseTo(narrowMax, 12);
    expect(factor({ case: "min" })).toBeCloseTo(min, 12);
    expect(factor({ case: "min", lvTolPercent: 6 })).toBeCloseTo(narrowMin, 12);
  });
});

describe("missing data", () => {
  test("that all currents depend on is never made up", () => {
    const network = village({});
    network.addExternalGrid({ name: "Second grid", bus: "Village", sScMaxMva: 100 });
    network.addExternalGrid({ name: "Off", bus: "Village", inService: false });
    expect(() => runShortCircuit(network)).toThrow(
      new NetworkError(
        'External grid "Grid": sScMaxMva is missing, the highest short-circuit power of that grid in MVA. Its operator knows it.',
      ),
    );
    expect(() => runShortCircuit(network, { case: "min" })).toThrow(/"Grid": sScMinMva is missing.*\n.*"Second grid": sScMinMva/);
  });

  test("with a usual value is assumed, and listed", () => {
    const network = village({ sScMaxMva: 500, sScMinMva: 300 });
    const rx = '0.1 as rxMax, the resistance divided by the reactance, for External grid "Grid".';
    expect(runShortCircuit(network).assumptions).toEqual([rx]);
    expect(runShortCircuit(network, { case: "min" }).assumptions).toEqual([
      rx, '80 as endtempDegree, the temperature of the conductor at the end of the fault, for Line "Cable".',
    ]);
    const complete = village(STRONG, { endtempDegree: 160 });
    for (const which of ["max", "min"] as const) expect(runShortCircuit(complete, { case: which }).assumptions).toEqual([]);
    const { rkOhm, xkOhm } = runShortCircuit(complete, { case: "min" }).bus("Station");
    expect(rkOhm / xkOhm, "rxMax without rxMin").toBeCloseTo(0.1, 12);
  });
});

test.each<[string, Partial<ExternalGridInput>, Partial<LineInput>, RegExp]>([
  ["kA instead of MVA", { sScMaxMva: 13, sScMinMva: undefined }, {}, /sScMaxMva is 13, which means 0\.375 kA at 20 kV.*so 13 kA is 450\./],
  ["kVA instead of MVA", { sScMaxMva: 500_000 }, {}, /sScMaxMva is 500000, which means 14,400 kA.*so 500000 kVA is 500\./],
  ["percent instead of a ratio", { rxMax: 10 }, {}, /rxMax is 10\. It is a ratio, so 10% is 0\.1\./],
  ["kelvin", {}, { endtempDegree: 353 }, /endtempDegree is 353, where 80 to 250 is normal/],
  ["ohm of a whole line", {}, { rOhmPerKm: 40 }, /rOhmPerKm is 40/],
])("warns about %s", (_case, grid, line, message) => {
  const network = village({ ...STRONG, ...grid }, line);
  const { warnings } = runShortCircuit(network, { case: line.endtempDegree === undefined ? "max" : "min" });
  expect(warnings).toEqual([expect.stringMatching(message)]);
});

test("refuses what cannot be right", () => {
  const network = village({});
  network.addBus({ name: "Mill", vnKv: 0.4 });
  network.addLine({ name: "Wrong", fromBus: "Village", toBus: "Mill", ...CABLE });
  expect(() => runShortCircuit(network)).toThrow(/"Wrong": it joins Village \(20 kV\) and Mill \(0.4 kV\).*\n.*sScMaxMva is missing/);
  expect(() => village({ sScMaxMva: 100, sScMinMva: 200 })).toThrow('External grid "Grid": sScMinMva (200) is above sScMaxMva (100).');
});

test.each<[string, object, string]>([
  ["faults to earth", { fault: "1ph" }, 'The options: faults to earth are not possible yet, only fault "3ph" and "2ph".'],
  ["other faults", { fault: "3p" }, 'The options: fault must be "3ph" or "2ph", got "3p".'],
  ["other cases", { case: "maximum" }, 'The options: case must be "max" or "min", got "maximum".'],
  ["no time", { tkS: 0 }, "The options: tkS must be greater than 0, got 0."],
  ["other tolerances", { lvTolPercent: 5 }, "The options: lvTolPercent must be 6 or 10, got 5."],
])("refuses %s in the options", (_case, options, message) => {
  expect(() => runShortCircuit(village(), options as ShortCircuitOptions)).toThrow(new NetworkError(message));
});
