import { describe, expect, test } from "vitest";
import {
  type ExternalGridInput, type GeneratorInput, type LineInput, type MotorInput, Network, NetworkError, runShortCircuit,
  type ShortCircuitOptions, type StaticGeneratorInput, type TransformerInput,
} from "../../src/index.ts";

const CABLE = { lengthKm: 5, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 };
const STRONG = { sScMaxMva: 500, sScMinMva: 300, rxMax: 0.1 };
const GENERATOR = { pMw: 6, snMva: 8, vnKv: 21, xdssPu: 0.15, rdssOhm: 0.5, cosPhi: 0.85 };
const MOTOR = { pnMechMw: 2, cosPhi: 0.88, efficiencyNPercent: 96, vnKv: 20, lrcPu: 5.5, rx: 0.3 };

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

  test("are the highest or lowest ones unless the fault is given", () => {
    const network = village(STRONG, { endtempDegree: 80 });
    expect(runShortCircuit(network)).toMatchObject({ case: "max", fault: "3ph" });
    const lowest = runShortCircuit(network, { case: "min" });
    expect(lowest).toMatchObject({ case: "min", fault: "2ph" });
    expect(lowest.buses).toEqual(runShortCircuit(network, { case: "min", fault: "2ph" }).buses);
    expect(lowest.bus("Village").ikssKa).toBeLessThan(runShortCircuit(network, { case: "min", fault: "3ph" }).bus("Village").ikssKa);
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

  const second: Record<string, (network: Network, bus: string) => void> = {
    "external grid": (network, bus) => network.addExternalGrid({ bus, sScMaxMva: 200, sScMinMva: 100, rxMax: 1.5 }),
    generator: (network, bus) => network.addGenerator({ bus, ...GENERATOR }),
    "motor with a small generator": (network, bus) => {
      network.addMotor({ bus, ...MOTOR });
      network.addGenerator({ bus, ...GENERATOR, snMva: 3, pMw: 1, rdssOhm: 6, pgPercent: 5 });
    },
  };
  test.each(Object.keys(second))("count each source at a bus on its own: an external grid and a %s", (kind) => {
    // A very short cable between them changes next to nothing.
    const [together, apart] = [village(), village()];
    second[kind](together, "Station");
    apart.addBus({ name: "Next door", vnKv: 20 });
    apart.addLine({ fromBus: "Station", toBus: "Next door", ...CABLE, lengthKm: 1e-6 });
    second[kind](apart, "Next door");
    for (const which of ["max", "min"] as const) {
      const [a, b] = [together, apart].map((network) => runShortCircuit(network, { case: which, checks: false }));
      for (const name of ["Station", "Village"]) {
        for (const field of ["ikssKa", "ipKa", "ithKa"] as const) expect(a.bus(name)[field]).toBeCloseTo(b.bus(name)[field], 4);
      }
    }
  });

  test("are also known at the open end of a line, where they can be the lowest", () => {
    const network = village(STRONG, { endtempDegree: 80 });
    const back = { ...CABLE, lengthKm: 12, endtempDegree: 160, parallel: 2 };
    network.addLine({ name: "Way back", fromBus: "Village", toBus: "Station", ...back });
    expect(runShortCircuit(network).openEnds).toEqual([]);
    network.addSwitch({ name: "Tie", bus: "Station", line: "Way back", closed: false });

    const { openEnds, bus } = runShortCircuit(network, { case: "min" });
    expect(openEnds).toHaveLength(1);
    const [end] = openEnds;
    expect(end).toMatchObject({ name: "Way back", bus: bus("Station").id });
    // Behind the cable to the village, two hot ones in parallel.
    expect(end.rkOhm).toBeCloseTo(bus("Village").rkOhm + (12 * 0.16 * (1 + 0.004 * 140)) / 2, 12);
    expect(end.xkOhm).toBeCloseTo(bus("Village").xkOhm + (12 * 0.12) / 2, 12);
    expect(end.ikssKa).toBeCloseTo(20 / 2 / Math.hypot(end.rkOhm, end.xkOhm), 12);

    // A bus out of service is like an open switch, but a line without any voltage has no such end.
    network.switches.update("Tie", { closed: true });
    network.buses.update("Village", { inService: false });
    expect(runShortCircuit(network).openEnds.map(({ name }) => name)).toEqual(["Cable", "Way back"]);
    network.switches.update("Tie", { closed: false });
    network.lines.update("Cable", { inService: false });
    expect(runShortCircuit(network).openEnds).toEqual([]);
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
      const { ikssKa, rkOhm, xkOhm } = runShortCircuit(network, { fault: "3ph", ...options }).buses[0];
      return (ikssKa * Math.sqrt(3) * Math.hypot(rkOhm, xkOhm)) / vnKv;
    };
    expect(factor({ case: "max" })).toBeCloseTo(max, 12);
    expect(factor({ case: "max", lvTolPercent: 6 })).toBeCloseTo(narrowMax, 12);
    expect(factor({ case: "min" })).toBeCloseTo(min, 12);
    expect(factor({ case: "min", lvTolPercent: 6 })).toBeCloseTo(narrowMin, 12);
  });
});

describe("generators, motors and inverters", () => {
  const currentAt = (network: Network, options: ShortCircuitOptions = {}, name = "Village"): number =>
    runShortCircuit(network, options).bus(name).ikssKa;
  /** What something adds to the current at the village. */
  const added = (add: (network: Network) => unknown, options: ShortCircuitOptions = {}): number => {
    const network = village();
    add(network);
    return currentAt(network, options) - currentAt(village(), options);
  };

  test("feed a fault, but only the generator counts for the lowest current", () => {
    const lowest: ShortCircuitOptions = { case: "min" };
    const add = {
      generator: (network: Network) => network.addGenerator({ bus: "Village", ...GENERATOR }),
      motor: (network: Network) => network.addMotor({ bus: "Village", ...MOTOR }),
      inverter: (network: Network) => network.addStaticGenerator({ bus: "Village", pMw: 3, snMva: 4, k: 1.1 }),
    };
    // Behind the usual voltage of 1.1 times 20 kV, corrected by K_G.
    const x = (0.15 * 21 ** 2) / 8;
    const correction = ((20 / 21) * 1.1) / (1 + 0.15 * Math.sqrt(1 - 0.85 ** 2));
    const alone = (1.1 * 20) / (Math.sqrt(3) * correction * Math.hypot(0.5, x));
    expect(added(add.generator)).toBeGreaterThan(0.9 * alone);
    expect(added(add.generator)).toBeLessThan(alone);
    expect(added(add.generator, lowest)).toBeGreaterThan(0.5);
    // The starting current of the motor at 1.1 times its voltage.
    const rated = 2 / (Math.sqrt(3) * 20 * 0.96 * 0.88);
    expect(added(add.motor)).toBeGreaterThan(0.9 * 1.1 * 5.5 * rated);
    expect(added(add.motor)).toBeLessThan(1.1 * 5.5 * rated);
    expect(added(add.motor, lowest)).toBe(0);
    expect(added(add.inverter)).toBeCloseTo((1.1 * 4) / (Math.sqrt(3) * 20), 12);
    expect(added(add.inverter, lowest)).toBe(0);
  });

  test("keep a part of the grid alive after a fault only if there is a generator", () => {
    const network = village();
    for (const name of ["Mill", "Dam", "Roof"]) network.addBus({ name, vnKv: 20 });
    network.addMotor({ bus: "Mill", ...MOTOR });
    network.addGenerator({ bus: "Dam", ...GENERATOR });
    network.addStaticGenerator({ bus: "Roof", pMw: 1 });
    const { bus } = runShortCircuit(network);
    expect(["Mill", "Dam", "Roof"].map((name) => bus(name).energised)).toEqual([false, true, false]);
    network.externalGrids.update("Grid", { inService: false });
    expect(runShortCircuit(network).buses.map(({ energised }) => energised)).toEqual([false, false, false, true, false]);
    network.generators.update(0 as never, { inService: false });
    expect(() => runShortCircuit(network)).toThrow(
      new NetworkError(
        "The network needs at least one external grid or synchronous generator in service, on a bus that is in service.",
      ),
    );
  });

  test("an inverter keeps its current from the first moment on", () => {
    const network = village();
    const before = runShortCircuit(network).bus("Village");
    network.addStaticGenerator({ bus: "Village", pMw: 3, snMva: 4, k: 1.1 });
    const after = runShortCircuit(network).bus("Village");
    expect(after.ipKa - before.ipKa).toBeCloseTo(Math.SQRT2 * (after.ikssKa - before.ikssKa), 12);
    const [two, twoBefore] = [network, village()].map((item) => runShortCircuit(item, { fault: "2ph" }).bus("Village"));
    expect((two.ikssKa - twoBefore.ikssKa) / (after.ikssKa - before.ikssKa)).toBeCloseTo(Math.sqrt(3) / 2, 12);
  });

  test.each<[string, Partial<StaticGeneratorInput>, number]>([
    ["the power it feeds in", { pMw: 3, qMvar: -4 }, 5],
    ["more if that is scaled up", { pMw: 3, scaling: 2 }, 6],
    ["but not less if it is scaled down", { pMw: 3, scaling: 0.1 }, 3],
    ["its rating if given", { pMw: 3, qMvar: -4, snMva: 7 }, 7],
  ])("an inverter is rated for %s", (_case, input, mva) => {
    expect(added((network) => network.addStaticGenerator({ bus: "Village", pMw: 0, ...input }))).toBeCloseTo(
      (1.2 * mva) / (Math.sqrt(3) * 20), 12,
    );
  });

  test("an inverter can also hold the voltage, or feed no short circuit at all", () => {
    const at = (input: Partial<GeneratorInput>, options: ShortCircuitOptions = {}) =>
      added((network) => network.addGenerator({ bus: "Village", pMw: 3, ...input }), options);
    expect(at({ k: 1.1, snMva: 4 })).toBeCloseTo((1.1 * 4) / (Math.sqrt(3) * 20), 12);
    expect(at({ k: 1.1 })).toBeCloseTo((1.1 * 3) / (Math.sqrt(3) * 20), 12);
    expect(at({ k: 0 })).toBe(0);
    expect(at({ k: 1.1, snMva: 4 }, { case: "min" })).toBe(0);
    const network = village();
    network.addGenerator({ name: "Battery", bus: "Village", pMw: 3, k: 1.1 });
    network.addGenerator({ bus: "Village", pMw: -3, k: 0 });
    network.addStaticGenerator({ bus: "Village", pMw: 3, k: 0 });
    expect(runShortCircuit(network).assumptions).toEqual([
      'the power it feeds in as snMva, the rated power, for Generator "Battery".',
    ]);
    // Nothing else is there for its current to add to.
    network.externalGrids.update("Grid", { inService: false });
    expect(() => runShortCircuit(network)).toThrow("at least one external grid or synchronous generator");
  });

  test("the present load of a motor does not matter", () => {
    const at = (input: Partial<MotorInput>) => added((network) => network.addMotor({ bus: "Village", ...MOTOR, ...input }));
    expect(at({ loadingPercent: 10, scaling: 0.5 })).toBe(at({}));
    expect(at({ cosPhi: 0.5, efficiencyPercent: 60, cosPhiN: 0.88 })).toBe(at({}));
    expect(at({ cosPhiN: 0.8 })).toBeGreaterThan(at({}));
    expect(at({ efficiencyNPercent: undefined, efficiencyPercent: 96 })).toBe(at({}));
  });
});

describe("asynchronous generators, as in wind turbines", () => {
  const ASYNC = { bus: "Village", pMw: 2, snMva: 2.5, generatorType: "async", lrcPu: 5, rx: 0.2 } as const;
  const DOUBLY_FED = { bus: "Village", pMw: 2, generatorType: "async_doubly_fed", maxIkKa: 0.388, kappa: 1.6, rx: 0.1 } as const;
  const withWind = (generator: StaticGeneratorInput): Network => {
    const network = village();
    network.addStaticGenerator({ name: "Wind", ...generator });
    return network;
  };

  test.each(["3ph", "2ph"] as const)("feed a fault (%s) like a motor of the same size", (fault) => {
    const withMotor = village();
    withMotor.addMotor({ bus: "Village", pnMechMw: 2.5, cosPhi: 1, lrcPu: 5, rx: 0.2 });
    const [motor, wind] = [withMotor, withWind(ASYNC)].map((network) => runShortCircuit(network, { fault, checks: false }));
    motor.buses.forEach(({ ikssKa, ipKa, ithKa }, i) => {
      for (const [field, value] of Object.entries({ ikssKa, ipKa, ithKa })) {
        expect(wind.buses[i][field as "ikssKa"], field).toBeCloseTo(value, 12);
      }
    });
    expect(wind.bus("Village").ikssKa).toBeGreaterThan(runShortCircuit(village(), { fault }).bus("Village").ikssKa + 0.3);
  });

  test("feed in what their maker says if an inverter carries a part of their power", () => {
    // Next to a source with the same ratio of resistance to reactance, the currents just add up.
    const [before, after] = [village(), withWind({ ...DOUBLY_FED, bus: "Station" })].map((network) => runShortCircuit(network).bus("Station"));
    expect(after.ikssKa - before.ikssKa).toBeCloseTo((1.1 * 0.388) / (Math.SQRT2 * 1.6), 12);
  });

  test.each([ASYNC, DOUBLY_FED])("do not count for the lowest current, or while they are off ($generatorType)", (generator) => {
    const [lowest, highest] = (["min", "max"] as const).map((extreme) => runShortCircuit(village(), { case: extreme }).buses);
    expect(runShortCircuit(withWind({ ...generator, lrcPu: undefined, maxIkKa: undefined }), { case: "min" }).buses).toEqual(lowest);
    expect(runShortCircuit(withWind({ ...generator, inService: false })).buses).toEqual(highest);
    // Neither does it matter how strong the wind is.
    const [calm, strong] = [0, 2.5].map((pMw) => runShortCircuit(withWind({ ...generator, snMva: 2.5, pMw })).buses);
    expect(calm).toEqual(strong);
  });

  test("need values that only their data sheet or their maker knows", () => {
    const network = withWind({ bus: "Village", pMw: 2, generatorType: "async" });
    network.addStaticGenerator({ name: "Offshore", bus: "Village", pMw: 3, generatorType: "async_doubly_fed" });
    network.addStaticGenerator({ name: "Spare", bus: "Village", pMw: 0, generatorType: "async", lrcPu: 6 });
    expect(() => runShortCircuit(network)).toThrow(
      new NetworkError([
        'Static generator "Wind": lrcPu is missing, its current with a locked rotor divided by its rated current, which is usually 4 to 8. Its data sheet has it.',
        'Static generator "Offshore": maxIkKa is missing, the highest value of its current at any moment of a short circuit at its bus (20 kV), in kA. Its maker knows it.',
        'Static generator "Spare": snMva is missing, its rated power in MVA. Its nameplate has it.',
      ]),
    );
  });

  test("can have usual values for the rest", () => {
    const { snMva: _, rx: _rx, ...async } = ASYNC;
    const network = withWind(async);
    const { rx: _ratio, kappa: _kappa, ...doublyFed } = DOUBLY_FED;
    network.addStaticGenerator({ name: "Offshore", ...doublyFed });
    const { assumptions, buses } = runShortCircuit(network);
    expect(assumptions).toEqual([
      'the power it feeds in as snMva, the rated power, for Static generator "Wind".',
      '0.1 as rx, the resistance divided by the reactance, which mostly matters for the peak, for Static generator "Wind" and Static generator "Offshore".',
      '1.7 as kappa, maxIkKa divided by the peaks later on, for Static generator "Offshore".',
    ]);
    const given = withWind({ ...ASYNC, snMva: 2, rx: 0.1 });
    given.addStaticGenerator({ ...DOUBLY_FED, kappa: 1.7 });
    expect(runShortCircuit(given).assumptions).toEqual([]);
    buses.forEach(({ ikssKa }, i) => expect(ikssKa).toBeCloseTo(runShortCircuit(given).buses[i].ikssKa, 12));
  });

  test.each<[string, StaticGeneratorInput, RegExp]>([
    ["a current in A", { ...DOUBLY_FED, maxIkKa: 388 }, /maxIkKa is 388, 6,720 times its rated current at 20 kV, where 4 to 10 is normal\. It is in kA, so 388 A is 0\.388\.$/],
    ["a current for the low-voltage side", { ...DOUBLY_FED, maxIkKa: 11 }, /maxIkKa is 11, 191 times its rated current .* It belongs to the voltage of its bus\.$/],
    ["a current in percent", { ...ASYNC, lrcPu: 500 }, /lrcPu is 500\. It is a ratio, so 500% is 5\.$/],
    ["a power in kW", { ...ASYNC, snMva: 2500 }, /snMva is 2500, a current of 72\.2 kA at 20 kV\. snMva is in MVA, so 2500 kVA is 2\.5\.$/],
    ["a ratio in percent", { ...DOUBLY_FED, rx: 10 }, /rx is 10\. It is a ratio, so 10% is 0\.1\.$/],
  ])("get a warning for %s", (_case, generator, message) => {
    expect(runShortCircuit(withWind(generator)).warnings).toEqual([expect.stringMatching(message)]);
  });

  test("refuse values that belong to another type, because they would have no effect", () => {
    const inverter = { bus: "Village", pMw: 2 };
    expect(() => withWind({ ...inverter, lrcPu: 5, rx: 0.1 })).toThrow(
      new NetworkError(
        'Static generator "Wind": lrcPu has no effect without generatorType "async". rx has no effect without generatorType "async" or "async_doubly_fed".',
      ),
    );
    expect(() => withWind({ ...ASYNC, maxIkKa: 0.4, kappa: 1.7 })).toThrow('maxIkKa has no effect without generatorType "async_doubly_fed".');
    expect(() => withWind({ ...DOUBLY_FED, kappa: 0.17 })).toThrow("kappa must be from 1 to 2, got 0.17.");
  });
});

describe("a generator with a transformer of its own", () => {
  const STEP_UP = {
    name: "Step-up", hvBus: "Village", lvBus: "Terminals", snMva: 12, vnHvKv: 21, vnLvKv: 10.5, vkPercent: 8, vkrPercent: 0.5,
    oltc: false, ptPercent: 0,
  };
  const TURBINE = {
    name: "Turbine", bus: "Terminals", pMw: 8, snMva: 10, vnKv: 10.5, xdssPu: 0.16, rdssOhm: 0.05, cosPhi: 0.8,
    powerStationTrafo: "Step-up",
  };
  function powerStation(generator: Partial<GeneratorInput> = {}, transformer: Partial<TransformerInput> = {}): Network {
    const network = village();
    for (const name of ["Terminals", "Busbar"]) network.addBus({ name, vnKv: 10 });
    network.addTransformer({ ...STEP_UP, ...transformer });
    network.addGenerator({ ...TURBINE, ...generator });
    return network;
  }
  const BUSES = ["Station", "Village", "Terminals"];
  const currents = (network: Network, options: ShortCircuitOptions = { checks: false }) => {
    const { bus } = runShortCircuit(network, options);
    return BUSES.map((name) => [bus(name).ikssKa, bus(name).ipKa]);
  };
  const separate = { powerStationTrafo: undefined };

  test("counts as one unit with it, also behind closed switches", () => {
    const unit = currents(powerStation());
    expect(unit).not.toEqual(currents(powerStation(separate)));
    const behindSwitch = powerStation({ bus: "Busbar" });
    behindSwitch.addSwitch({ name: "Breaker", bus: "Busbar", toBus: "Terminals" });
    expect(currents(behindSwitch)).toEqual(unit);
    expect(runShortCircuit(behindSwitch).bus("Busbar")).toMatchObject({ ikssKa: unit[2][0], ipKa: unit[2][1] });
  });

  test("is like any other generator while that one is switched off", () => {
    const off: Array<(network: Network) => unknown> = [
      (network) => network.addSwitch({ bus: "Terminals", transformer: "Step-up", closed: false }),
      (network) => network.addSwitch({ bus: "Village", transformer: "Step-up", closed: false }),
      (network) => network.transformers.update("Step-up", { inService: false }),
    ];
    for (const switchOff of off) {
      const [unit, apart] = [powerStation(), powerStation(separate)];
      for (const network of [unit, apart]) switchOff(network);
      expect(currents(unit)).toEqual(currents(apart));
    }
    const elsewhere = [powerStation({ bus: "Busbar" }), powerStation({ bus: "Busbar", ...separate })];
    for (const network of elsewhere) network.addSwitch({ bus: "Busbar", toBus: "Terminals", closed: false });
    expect(currents(elsewhere[0])).toEqual(currents(elsewhere[1]));
  });

  test("can share its bus with other sources", () => {
    const [together, apart] = [powerStation(), powerStation()];
    apart.addLine({ fromBus: "Terminals", toBus: "Busbar", ...CABLE, lengthKm: 1e-7 });
    for (const [network, bus] of [[together, "Terminals"], [apart, "Busbar"]] as const) {
      network.addGenerator({ bus, ...GENERATOR, snMva: 2, vnKv: 10, pMw: 1 });
      network.addMotor({ bus, ...MOTOR, vnKv: 10 });
      network.addStaticGenerator({ bus, pMw: 1 });
    }
    const [a, b] = [currents(together), currents(apart)];
    a.forEach((values, i) => values.forEach((value, k) => expect(value).toBeCloseTo(b[i][k], 4)));
  });

  test("raises the current with taps that are lower for good, unless they change under load", () => {
    const atVillage = (transformer: Partial<TransformerInput>) => currents(powerStation({}, transformer))[1][0];
    expect(atVillage({ ptPercent: 10 })).toBeGreaterThan(atVillage({}));
    expect(atVillage({ oltc: true, ptPercent: 10 })).toBe(atVillage({ oltc: true }));
  });

  test("needs the real rating of the transformer if its taps change under load", () => {
    const standIn = { snMva: 9900, vkPercent: 6600, vkrPercent: 412.5 };
    expect(() => runShortCircuit(powerStation({}, { ...standIn, oltc: true }))).toThrow(
      new NetworkError(
        'Transformer "Step-up": snMva is 9900, which only says that its rated power is unknown. With oltc it has to be known.',
      ),
    );
    const [unknown, known] = [powerStation({}, standIn), powerStation()].map((network) => currents(network));
    unknown.forEach((values, i) => values.forEach((value, k) => expect(value).toBeCloseTo(known[i][k], 10)));
  });

  test("is refused if both cannot belong together", () => {
    expect(() => runShortCircuit(powerStation({ bus: "Village" }))).toThrow(
      new NetworkError(
        'Generator "Turbine": bus is Village, but its powerStationTrafo, Transformer "Step-up", has lvBus Terminals.',
      ),
    );
    const two = powerStation();
    two.addGenerator({ ...TURBINE, name: "Second turbine" });
    expect(() => runShortCircuit(two)).toThrow(
      new NetworkError(
        'Generator "Turbine" and Generator "Second turbine" share a bus, so neither has a transformer of its own. Leave out powerStationTrafo.',
      ),
    );
    two.generators.update("Second turbine", { inService: false });
    expect(currents(two)).toEqual(currents(powerStation()));
  });
});

describe("the correction of a transformer", () => {
  /** How far the reactance at the low voltage is above that of the grid behind the transformer. */
  const reactance = (network: Network, options: ShortCircuitOptions = {}): number => {
    const { bus } = runShortCircuit(network, options);
    return bus("Low").xkOhm - bus("Village").xkOhm * (10 / 20) ** 2;
  };

  test("is left out if its rating only says that none is known, as in many grids from MATPOWER", () => {
    /** 12% at 25 MVA, or as much at another rating. */
    const withRating = (snMva: number): Network => {
      const network = village(STRONG, { endtempDegree: 80 });
      network.addBus({ name: "Low", vnKv: 10 });
      const vkPercent = (12 * snMva) / 25;
      network.addTransformer({ name: "T", hvBus: "Village", lvBus: "Low", snMva, vnHvKv: 20, vnLvKv: 10, vkPercent, vkrPercent: 0 });
      return network;
    };
    const own = (0.12 * 10 ** 2) / 25;
    const [known, unknown] = [withRating(25), withRating(9900)];
    expect(reactance(known)).toBeCloseTo((own * 0.95 * 1.1) / (1 + 0.6 * 0.12), 12);
    expect(reactance(unknown)).toBeCloseTo(own, 12);
    expect(runShortCircuit(known).assumptions).toEqual([]);
    expect(runShortCircuit(unknown).assumptions).toEqual([
      '1 as the correction factor K_T, because the rated power is unknown, for Transformer "T".',
    ]);
    // The lowest current does without it anyway.
    for (const network of [known, unknown]) {
      expect(reactance(network, { case: "min" })).toBeCloseTo(own, 12);
      expect(runShortCircuit(network, { case: "min" }).assumptions).toEqual([]);
    }
  });

  test("is left out in the same way with three windings", () => {
    const withRating = (mva: number): Network => {
      const network = village(STRONG, { endtempDegree: 80 });
      network.addBus({ name: "Low", vnKv: 10 });
      network.addBus({ name: "Third", vnKv: 6 });
      const vk = (12 * mva) / 25;
      network.addThreeWindingTransformer({
        name: "T", hvBus: "Village", mvBus: "Low", lvBus: "Third", snHvMva: mva, snMvMva: mva, snLvMva: mva, vnHvKv: 20,
        vnMvKv: 10, vnLvKv: 6, vkHvPercent: vk, vkMvPercent: vk, vkLvPercent: vk, vkrHvPercent: 0, vkrMvPercent: 0, vkrLvPercent: 0,
      });
      return network;
    };
    const own = (0.12 * 10 ** 2) / 25;
    expect(reactance(withRating(25))).toBeCloseTo((own * 0.95 * 1.1) / (1 + 0.6 * 0.12), 12);
    expect(reactance(withRating(9999))).toBeCloseTo(own, 12);
    expect(runShortCircuit(withRating(9999)).assumptions).toEqual([
      '1 as the correction factor K_T, because the rated power is unknown, for Three-winding transformer "T".',
    ]);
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
    expect(() => runShortCircuit(network, { case: "min" })).toThrow(
      new NetworkError(
        'External grid "Grid": sScMinMva is missing, the lowest short-circuit power of that grid in MVA. Its operator ' +
          'knows it. The same goes for External grid "Second grid".',
      ),
    );
  });

  test("with a usual value is assumed, and listed", () => {
    const network = village({ sScMaxMva: 500, sScMinMva: 300 });
    const rx = '0.1 as rxMax, the resistance divided by the reactance, which mostly matters for the peak, for External grid "Grid".';
    expect(runShortCircuit(network).assumptions).toEqual([rx]);
    expect(runShortCircuit(network, { case: "min" }).assumptions).toEqual([
      rx, '80 as endtempDegree, the temperature of the conductor at the end of the fault, for Line "Cable".',
    ]);
    const complete = village(STRONG, { endtempDegree: 160 });
    for (const which of ["max", "min"] as const) expect(runShortCircuit(complete, { case: which }).assumptions).toEqual([]);
    const { rkOhm, xkOhm } = runShortCircuit(complete, { case: "min" }).bus("Station");
    expect(rkOhm / xkOhm, "rxMax without rxMin").toBeCloseTo(0.1, 12);
  });

  /** A village with one of everything. */
  function factory(
    generator: Partial<GeneratorInput>, transformer: Partial<TransformerInput>, motor: Partial<MotorInput>,
    inverter: Partial<StaticGeneratorInput>,
  ): Network {
    const network = village(STRONG, { endtempDegree: 80 });
    network.addBus({ name: "Terminals", vnKv: 10 });
    network.addTransformer({
      name: "T", hvBus: "Village", lvBus: "Terminals", snMva: 12, vnHvKv: 21, vnLvKv: 10.5, vkPercent: 8, vkrPercent: 0.5,
      tapStepPercent: 2.5, ...transformer,
    });
    network.addGenerator({ name: "G", bus: "Terminals", pMw: 8, powerStationTrafo: "T", ...generator });
    network.addMotor({ name: "M", bus: "Village", pnMechMw: 2, cosPhi: 0.88, ...motor });
    network.addStaticGenerator({ name: "Sun", bus: "Village", pMw: 3, ...inverter });
    return network;
  }

  test("of generators and motors is asked for, all of it at once", () => {
    const [generator, motor] = [
      'Generator "G": snMva and xdssPu are missing, its rated power in MVA and its subtransient reactance in per unit, such as 0.2. Its nameplate and data sheet have them.',
      'Motor "M": lrcPu is missing, its starting current divided by its rated current, which is usually 4 to 8. Its data sheet has it.',
    ];
    expect(() => runShortCircuit(factory({}, {}, {}, {}))).toThrow(new NetworkError([generator, motor]));
    // The lowest current does without motors.
    expect(() => runShortCircuit(factory({}, {}, {}, {}), { case: "min" })).toThrow(new NetworkError(generator));
    expect(() => runShortCircuit(factory({ snMva: 10 }, {}, { lrcPu: 5 }, {}))).toThrow(
      new NetworkError('Generator "G": xdssPu is missing, its subtransient reactance in per unit, such as 0.2. Its data sheet has it.'),
    );
    expect(() => runShortCircuit(factory({ xdssPu: 0.2 }, {}, { lrcPu: 5 }, {}))).toThrow(
      new NetworkError('Generator "G": snMva is missing, its rated power in MVA. Its nameplate has it.'),
    );
    const off = factory({ inService: false }, {}, { inService: false }, {});
    expect(runShortCircuit(off).assumptions).toHaveLength(2);
  });

  test("of generators, motors and inverters can have a usual value", () => {
    const ratings = { snMva: 10, xdssPu: 0.16 };
    const assumed = factory(ratings, {}, { lrcPu: 5 }, {});
    const own = '0 as ptPercent, how far its taps are off tapNeutral for good, for Transformer "T".';
    const forGenerator = [
      'the nominal voltage of its bus as vnKv, the rated voltage, for Generator "G".',
      '0.8 as cosPhi, the rated power factor, for Generator "G".',
      'the usual share of its reactance as rdssOhm, the resistance, for Generator "G".',
      'false as oltc, which means no on-load tap changer, for Transformer "T".',
    ];
    expect(runShortCircuit(assumed, { case: "min" }).assumptions).toEqual([...forGenerator, own]);
    expect(runShortCircuit(assumed).assumptions).toEqual([
      'the nominal voltage of its bus as vnKv, the rated voltage, for Generator "G" and Motor "M".',
      ...forGenerator.slice(1),
      own,
      '0.1 as rx, the resistance divided by the reactance, which mostly matters for the peak, for Motor "M".',
      '100 as efficiencyNPercent, the rated efficiency, for Motor "M".',
      'the power it feeds in as snMva, the rated power, for Static generator "Sun".',
      '1.2 as k, the short-circuit current divided by the rated one, for Static generator "Sun".',
    ]);
    const given = factory(
      { ...ratings, vnKv: 10, cosPhi: 0.8, rdssOhm: 0.07 * 0.16 * 10 }, { oltc: false, ptPercent: 0 },
      { lrcPu: 5, vnKv: 20, rx: 0.1, efficiencyNPercent: 100 }, { snMva: 3, k: 1.2 },
    );
    for (const which of ["max", "min"] as const) {
      const [a, b] = [assumed, given].map((network) => runShortCircuit(network, { case: which }));
      expect(b.assumptions).toEqual([]);
      a.buses.forEach(({ ikssKa, ipKa }, i) => {
        expect(ikssKa).toBeCloseTo(b.buses[i].ikssKa, 12);
        expect(ipKa).toBeCloseTo(b.buses[i].ipKa, 12);
      });
    }
  });

  test.each([[0.4, 0.15, 0.42], [1, 0.15, 0.42], [6, 0.07, 0.1]])("has other usual values at %s kV", (vnKv, ofGenerator, ofMotor) => {
    const network = new Network();
    network.addBus({ name: "A", vnKv });
    network.addGenerator({ bus: "A", pMw: 0.1, snMva: 0.2, xdssPu: 0.2 });
    const { rkOhm, xkOhm } = runShortCircuit(network).buses[0];
    expect(rkOhm / xkOhm).toBeCloseTo(ofGenerator, 12);
    network.addMotor({ bus: "A", pnMechMw: 0.1, cosPhi: 0.9, lrcPu: 5 });
    expect(runShortCircuit(network).assumptions).toContain(
      `${ofMotor} as rx, the resistance divided by the reactance, which mostly matters for the peak, for Motor 0 (at A).`,
    );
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

test.each<[string, Partial<GeneratorInput>, Partial<MotorInput>, Partial<StaticGeneratorInput>, RegExp]>([
  ["a generator in kVA", { snMva: 8000 }, {}, {}, /snMva is 8000, a current of 220 kA at 21 kV\. snMva is in MVA, so 8000 kVA is 8\./],
  ["a reactance in percent", { xdssPu: 15, rdssOhm: 0.5 }, {}, {}, /xdssPu is 15\. It is in per unit, so 15% is 0\.15\./],
  ["a reactance in ohm of a large generator", { xdssPu: 0.01, rdssOhm: 0.01 }, {}, {}, /xdssPu is 0\.01, where 0\.1 to 0\.35 is normal\./],
  ["a generator voltage in V", { vnKv: 21_000, snMva: 8 }, {}, {}, /vnKv is 21000, but Village has 20 kV\. It is in kV, so 21000 V is 21\./],
  ["a generator for another voltage", { vnKv: 10.5 }, {}, {}, /vnKv is 10\.5, but Village has 20 kV\.$/],
  ["more power than the rating", { pMw: 80 }, {}, {}, /snMva is 8, but it feeds in 80 MW\./],
  ["a resistance above the reactance", { rdssOhm: 12 }, {}, {}, /rdssOhm is 12, next to a reactance of 8\.27 ohm\./],
  ["a generator voltage in percent", { pgPercent: 105 }, {}, {}, /pgPercent is 105, where 0 to 10 is normal\./],
  ["a motor in kW", {}, { pnMechMw: 2000 }, {}, /pnMechMw is 2000, a current of 68\.3 kA at 20 kV\. pnMechMw is in MW, so 2000 kW is 2\./],
  ["a starting current in percent", {}, { lrcPu: 550 }, {}, /lrcPu is 550\. It is a ratio, so 550% is 5\.5\./],
  ["no starting current", {}, { lrcPu: 0.5 }, {}, /lrcPu is 0\.5, where 4 to 8 is normal\./],
  ["an efficiency as a share", {}, { efficiencyNPercent: 0.96 }, {}, /efficiencyNPercent is 0\.96\. It is in percent, so a share of 0\.96 is 96\./],
  ["the present efficiency as a share", {}, { efficiencyNPercent: undefined, efficiencyPercent: 0.9 }, {}, /efficiencyPercent is 0\.9\. It is/],
  ["a ratio in percent", {}, { rx: 42 }, {}, /rx is 42\. It is a ratio, so 42% is 0\.42\./],
  ["an inverter in kVA", {}, {}, { snMva: 4000 }, /snMva is 4000, a current of 115 kA at 20 kV\. snMva is in MVA, so 4000 kVA is 4\./],
  ["an inverter in kW", {}, {}, { pMw: 3000, snMva: undefined }, /pMw is 3000, a current of 86\.6 kA at 20 kV\. pMw is in MW, so 3000 kW is 3\./],
  ["its short-circuit current in percent", {}, {}, { k: 120 }, /k is 120\. It is a ratio, so 120% is 1\.2\./],
])("warns about %s", (_case, generator, motor, inverter, message) => {
  const network = village();
  network.addGenerator({ name: "G", bus: "Village", ...GENERATOR, ...generator });
  network.addMotor({ name: "M", bus: "Village", ...MOTOR, ...motor });
  network.addStaticGenerator({ name: "Sun", bus: "Village", pMw: 3, snMva: 4, k: 1.1, ...inverter });
  expect(runShortCircuit(network).warnings).toEqual([expect.stringMatching(message)]);
  expect(runShortCircuit(network, { checks: false }).warnings).toEqual([]);
});

test("refuses what cannot be right", () => {
  const network = village({});
  network.addBus({ name: "Mill", vnKv: 0.4 });
  network.addLine({ name: "Wrong", fromBus: "Village", toBus: "Mill", ...CABLE });
  expect(() => runShortCircuit(network)).toThrow(/"Wrong": it joins Village \(20 kV\) and Mill \(0.4 kV\).*\n.*sScMaxMva is missing/);
  const swapped = village({ sScMaxMva: 100, sScMinMva: 200 });
  expect(() => runShortCircuit(swapped)).toThrow('External grid "Grid": sScMinMva is 200, above sScMaxMva with 100.');
});

test.each<[string, object, string]>([
  ["other faults", { fault: "3p" }, 'The options: fault must be "3ph" or "2ph" or "2ph-earth" or "1ph", got "3p".'],
  ["other cases", { case: "maximum" }, 'The options: case must be "max" or "min", got "maximum".'],
  ["no time", { tkS: 0 }, "The options: tkS must be greater than 0, got 0."],
  ["other tolerances", { lvTolPercent: 5 }, "The options: lvTolPercent must be 6 or 10, got 5."],
])("refuses %s in the options", (_case, options, message) => {
  expect(() => runShortCircuit(village(), options as ShortCircuitOptions)).toThrow(new NetworkError(message));
});
