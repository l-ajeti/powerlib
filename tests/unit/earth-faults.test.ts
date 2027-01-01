import { describe, expect, test } from "vitest";
import {
  type EarthingTransformerInput, type ExternalGridInput, type LineInput, Network, NetworkError, runShortCircuit,
  type ShortCircuitOptions, type ThreeWindingTransformerInput, type TransformerInput,
} from "../../src/index.ts";

/*
 * The hand calculations use the usual formulas. z1 is the impedance that every short circuit meets, and z0 the one for
 * currents that return through the earth. A fault from one line to earth gets the root of 3 times the voltage over 2 z1 + z0.
 */
const ROOT3 = Math.sqrt(3);
const ONE: ShortCircuitOptions = { fault: "1ph" };
const TWO: ShortCircuitOptions = { fault: "2ph-earth" };

const STRONG = { sScMaxMva: 5000, sScMinMva: 3000, rxMax: 0.1 };
const CABLE = { rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250, r0OhmPerKm: 0.6, x0OhmPerKm: 0.3, c0NfPerKm: 250 };
const RATING = { snMva: 40, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.4 };
/** Capacitance of all cables behind the substation in farad. */
const CAPACITANCE = 30 * 250e-9;

/** A substation with two cables at 20 kV, 30 km together. */
function substation(
  transformer: Partial<TransformerInput> = {}, cable: Partial<LineInput> = {}, grid: Partial<ExternalGridInput> = {},
): Network {
  const network = new Network();
  for (const [name, vnKv] of [["High", 110], ["Busbar", 20], ["Village", 20], ["Mill", 20]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "High", ...STRONG, x0xMax: 2, r0x0Max: 0.2, ...grid });
  network.addTransformer({
    name: "T", hvBus: "High", lvBus: "Busbar", ...RATING, vectorGroup: "Dyn5", vk0Percent: 11, vkr0Percent: 0.4, ...transformer,
  });
  network.addLine({ name: "To the village", fromBus: "Busbar", toBus: "Village", lengthKm: 10, ...CABLE, ...cable });
  network.addLine({ name: "To the mill", fromBus: "Busbar", toBus: "Mill", lengthKm: 20, ...CABLE, ...cable });
  return network;
}

const at = (network: Network, bus: string, options: ShortCircuitOptions = ONE) => runShortCircuit(network, options).bus(bus);
const NO_CAPACITANCE = { c0NfPerKm: 0 };

describe("currents to earth", () => {
  /** K_T of the standard, which goes with both impedances of the transformer. */
  const correction = (0.95 * 1.1) / (1 + 0.6 * Math.sqrt(0.12 ** 2 - 0.004 ** 2));
  const ohm = 20 ** 2 / 40;

  test("follow from the impedances of the transformer, its star point and the line", () => {
    const network = substation({ rnLvOhm: 2, xnLvOhm: 1.5 }, NO_CAPACITANCE);
    const { ikssKa, rkOhm, xkOhm, rk0Ohm, xk0Ohm } = at(network, "Village");
    expect(rk0Ohm).toBeCloseTo(correction * 0.004 * ohm + 3 * 2 + 10 * 0.6, 10);
    expect(xk0Ohm).toBeCloseTo(correction * Math.sqrt(0.11 ** 2 - 0.004 ** 2) * ohm + 3 * 1.5 + 10 * 0.3, 10);
    expect(ikssKa).toBeCloseTo((ROOT3 * 1.1 * 20) / Math.hypot(2 * rkOhm + rk0Ohm!, 2 * xkOhm + xk0Ohm!), 12);
    expect([rkOhm, xkOhm]).toEqual([at(network, "Village", {}).rkOhm, at(network, "Village", {}).xkOhm]);
  });

  test("can meet a negative reactance in the transformer, as some equivalents of others have", () => {
    const reactance = (transformer: Partial<TransformerInput>): number =>
      at(substation(transformer, NO_CAPACITANCE), "Village").xk0Ohm! - 10 * 0.3;
    const usual = reactance({});
    expect(usual).toBeGreaterThan(0);
    expect(reactance({ vk0Percent: -11 })).toBeCloseTo(-usual, 10);
    // Each of the two has its own sign. Without a value, it is that of the usual one.
    expect(reactance({ vk0Percent: 11, vkPercent: -12 })).toBeGreaterThan(0);
    expect(reactance({ vk0Percent: undefined, vkPercent: -12 })).toBeLessThan(0);
    const [plus, minus] = [11, -11].map((vk0Percent) => at(substation({ vk0Percent, vkr0Percent: undefined }), "Village").rk0Ohm);
    expect(minus).toBeCloseTo(plus!, 1);
  });

  test.each(["max", "min"] as const)("are those of the real voltages of all three lines (%s)", (which) => {
    const network = substation({ rnLvOhm: 0.5 }, { ...NO_CAPACITANCE, endtempDegree: 160 });
    const [one, two] = [ONE, TWO].map((options) => at(network, "Village", { ...options, case: which }));
    // What a current in one line does to that line, and to each of the others.
    const { rkOhm: r1, xkOhm: x1, rk0Ohm: r0, xk0Ohm: x0 } = one;
    const [own, other] = [[(r0! + 2 * r1) / 3, (x0! + 2 * x1) / 3], [(r0! - r1) / 3, (x0! - x1) / 3]];
    const volt = ((which === "max" ? 1.1 : 1) * 20) / ROOT3;
    expect(one.ikssKa).toBeCloseTo(volt / Math.hypot(...own), 12);
    // Both lines at earth: own * a + other * b = u, other * a + own * b = v. Their sum and difference are easy to solve.
    const [sum, difference] = [volt, volt * ROOT3];
    const [plus, minus] = [1, -1].map((sign) => [own[0] + sign * other[0], own[1] + sign * other[1]]);
    const [total, between] = [sum / Math.hypot(...plus), difference / Math.hypot(...minus)];
    // Seen from their sum, their difference is a quarter turn ahead, less the angles of both impedances.
    const angle = Math.PI / 2 + Math.atan2(plus[1], plus[0]) - Math.atan2(minus[1], minus[0]);
    const lines = [1, -1].map((sign) => Math.hypot(total + sign * between * Math.cos(angle), between * Math.sin(angle)) / 2);
    expect(two.ikssKa).toBeCloseTo(Math.max(...lines), 12);
    expect(two.ikEarthKa).toBeCloseTo(total, 12);
  });

  test("take the hot conductors for the lowest current, and no correction of the transformer", () => {
    const { rk0Ohm, xk0Ohm } = at(substation({}, { ...NO_CAPACITANCE, endtempDegree: 160 }), "Village", { ...ONE, case: "min" });
    expect(rk0Ohm).toBeCloseTo(0.004 * ohm + 10 * 0.6 * (1 + 0.004 * 140), 10);
    expect(xk0Ohm).toBeCloseTo(Math.sqrt(0.11 ** 2 - 0.004 ** 2) * ohm + 10 * 0.3, 10);
  });

  test("have the first peak and the heat of the other faults, in proportion", () => {
    const network = substation({}, NO_CAPACITANCE);
    const usual = at(network, "Village", {});
    for (const options of [ONE, TWO]) {
      const { ikssKa, ipKa, ithKa, skssMva } = at(network, "Village", options);
      expect(ipKa / ikssKa).toBeCloseTo(usual.ipKa / usual.ikssKa, 12);
      expect(ithKa / ikssKa).toBeCloseTo(usual.ithKa / usual.ikssKa, 12);
      expect(skssMva).toBeUndefined();
    }
    expect(at(network, "Village").ikEarthKa).toBeUndefined();
    expect(usual).toMatchObject({ ikEarthKa: undefined, rk0Ohm: undefined, xk0Ohm: undefined, isUnearthed: undefined });
  });

  test("are higher than between three phases right behind a transformer whose star point is earthed", () => {
    const network = substation();
    expect(at(network, "Busbar").ikssKa).toBeGreaterThan(at(network, "Busbar", {}).ikssKa);
    expect(at(network, "Mill").ikssKa).toBeLessThan(at(network, "Mill", {}).ikssKa);
  });

  test("get more from inverters nearby, which raise the voltage at the fault", () => {
    const [without, inverters] = [substation({}, NO_CAPACITANCE), substation({}, NO_CAPACITANCE)];
    inverters.addStaticGenerator({ bus: "Village", pMw: 5, k: 1.2 });
    const { ikssKa, rkOhm, xkOhm, rk0Ohm, xk0Ohm } = at(without, "Village");
    const more = (3 * Math.hypot(rkOhm, xkOhm)) / Math.hypot(2 * rkOhm + rk0Ohm!, 2 * xkOhm + xk0Ohm!);
    expect(at(inverters, "Village").ikssKa - ikssKa).toBeCloseTo((more * 1.2 * 5) / (ROOT3 * 20), 12);
  });

  test("are also known at the open end of a line", () => {
    const network = substation();
    network.addSwitch({ bus: "Mill", line: "To the mill", closed: false });
    const { openEnds } = runShortCircuit(network, ONE);
    expect(openEnds).toMatchObject([{ name: "To the mill" }]);
    const { bus } = runShortCircuit(substation(), ONE);
    for (const field of ["ikssKa", "ipKa", "rk0Ohm"] as const) expect(openEnds[0][field]).toBeCloseTo(bus("Mill")[field]!, 9);
  });

  test("are 0 at a bus without supply", () => {
    const network = substation();
    network.addBus({ name: "Island", vnKv: 20 });
    const without = { energised: false, ikssKa: 0, ipKa: 0, ithKa: 0, rk0Ohm: Infinity, xk0Ohm: Infinity, isUnearthed: false };
    expect(at(network, "Island")).toMatchObject({ ...without, ikEarthKa: undefined });
    expect(at(network, "Island", TWO)).toMatchObject({ ...without, ikEarthKa: 0 });
  });
});

describe("without an earthed star point", () => {
  /** What the capacitance of all cables lets through. */
  const capacitiveKa = 1.1 * 20 * ROOT3 * 2 * Math.PI * 50 * CAPACITANCE;
  /** A coil with this reactance at the star point takes all of it away. */
  const resonance = 1 / (3 * 2 * Math.PI * 50 * CAPACITANCE);

  test("only the capacitance of the cables leads to earth", () => {
    const network = substation({ vectorGroup: "YNd5" });
    const { ikssKa, isUnearthed } = at(network, "Busbar");
    expect(isUnearthed).toBe(true);
    expect(ikssKa / capacitiveKa).toBeCloseTo(1, 1);
    expect(ikssKa).toBeGreaterThan(0.085);
    // The other side of the transformer is earthed.
    expect(at(network, "High")).toMatchObject({ isUnearthed: false });
    const two = at(network, "Busbar", TWO);
    expect(two.ikssKa / at(network, "Busbar", { fault: "2ph" }).ikssKa).toBeCloseTo(1, 1);
    expect(two.ikEarthKa! / capacitiveKa).toBeCloseTo(0.5, 1);
  });

  test("nothing flows without any capacitance", () => {
    const network = substation({ vectorGroup: "YNd5" }, NO_CAPACITANCE);
    const nothing = { rk0Ohm: Infinity, xk0Ohm: Infinity, isUnearthed: true };
    expect(at(network, "Mill")).toMatchObject({ ...nothing, ikssKa: 0, ipKa: 0, ithKa: 0 });
    const two = at(network, "Mill", TWO);
    expect(two).toMatchObject({ ...nothing, ikEarthKa: 0 });
    expect(two.ikssKa).toBe(at(network, "Mill", { fault: "2ph" }).ikssKa);
  });

  test("a coil at the star point takes most of the current away", () => {
    for (const [share, left] of [[0.9, 0.1], [1.2, 0.2], [2.5, 1.5]]) {
      const { ikssKa, isUnearthed } = at(substation({ xnLvOhm: resonance / share }), "Busbar");
      expect(ikssKa / capacitiveKa, `a coil for ${share} times the current`).toBeCloseTo(left, 1);
      expect(isUnearthed).toBe(true);
    }
    // The same as an earthing transformer, where the grid has no star point of its own.
    const network = substation({ vectorGroup: "YNd5" });
    network.addEarthingTransformer({ name: "Coil", bus: "Busbar", x0Ohm: 20, xnOhm: resonance / 0.9 - 20 / 3 });
    expect(at(network, "Busbar").ikssKa / at(substation({ xnLvOhm: resonance / 0.9 }), "Busbar").ikssKa).toBeCloseTo(1, 1);
    expect(at(network, "Busbar").isUnearthed).toBe(true);
    network.earthingTransformers.update("Coil", { inService: false });
    expect(at(network, "Busbar").ikssKa / capacitiveKa).toBeCloseTo(1, 1);
  });

  test("a resistor or a much smaller coil makes it a short circuit", () => {
    // 1000 A at 1.1 times 11.55 kV.
    const resistor = at(substation({ rnLvOhm: 12.7 }), "Busbar");
    expect(resistor).toMatchObject({ isUnearthed: false });
    expect(resistor.ikssKa).toBeCloseTo(1, 2);
    expect(at(substation({ xnLvOhm: 12.7 }), "Busbar").isUnearthed).toBe(false);
    // Even one that only lets as much through as the cables.
    expect(at(substation({ rnLvOhm: 12_700 / 95 }), "Busbar").isUnearthed).toBe(false);
  });

  /** What an inverter in the village adds at 110 kV, at the busbar, in the village, and at the open end of a line, in kA. */
  function addedByInverter(
    transformer: Partial<TransformerInput>, options: ShortCircuitOptions, field: "ikssKa" | "ipKa" | "ithKa",
  ): number[] {
    const [without, inverter] = [false, true].map((inService) => {
      const network = substation(transformer);
      network.addStaticGenerator({ bus: "Village", pMw: 5, k: 1.2, inService });
      network.addSwitch({ bus: "Mill", line: "To the mill", closed: false });
      const { bus, openEnds } = runShortCircuit(network, options);
      return [bus("High"), bus("Busbar"), bus("Village"), ...openEnds].map((place) => place[field]);
    });
    return inverter.map((ka, i) => ka - without[i]);
  }

  test.each(["ikssKa", "ipKa", "ithKa"] as const)("inverters do not notice one line at earth (%s)", (field) => {
    for (const transformer of [{ vectorGroup: "YNd5" }, { xnLvOhm: resonance / 0.9 }]) {
      const [high, ...others] = addedByInverter(transformer, ONE, field);
      expect(others).toEqual([0, 0, 0]);
      // The star point at 110 kV is earthed.
      expect(high).toBeGreaterThan(0);
      // They notice two lines at earth, because no voltage is left between those.
      for (const fault of ["2ph", "2ph-earth"] as const) {
        expect(Math.min(...addedByInverter(transformer, { fault }, field)), fault).toBeGreaterThan(0);
      }
    }
    // With a resistor, it is a short circuit, and they count as in any other.
    expect(Math.min(...addedByInverter({ rnLvOhm: 12.7 }, ONE, field))).toBeGreaterThan(0);
  });

  test("an earthing transformer leads to earth", () => {
    const network = substation({ vectorGroup: "YNd5" }, NO_CAPACITANCE);
    network.addEarthingTransformer({ bus: "Busbar", x0Ohm: 30, r0Ohm: 5, rnOhm: 4, xnOhm: 2 });
    const { rk0Ohm, xk0Ohm, isUnearthed } = at(network, "Busbar");
    expect(rk0Ohm).toBeCloseTo(5 + 3 * 4, 10);
    expect(xk0Ohm).toBeCloseTo(30 + 3 * 2, 10);
    expect(isUnearthed).toBe(false);
  });
});

describe("the way through transformers", () => {
  const impedance = (network: Network, bus: string): number[] => {
    const { rk0Ohm, xk0Ohm } = at(network, bus);
    return [rk0Ohm!, xk0Ohm!];
  };

  test("each unit in parallel has a star point of its own", () => {
    const [two, one] = [
      substation({ parallel: 2, rnLvOhm: 4 }, NO_CAPACITANCE), substation({ snMva: 80, rnLvOhm: 2 }, NO_CAPACITANCE),
    ];
    impedance(two, "Busbar").forEach((value, i) => expect(value).toBeCloseTo(impedance(one, "Busbar")[i], 10));
  });

  test("a delta winding inside lets the current in without a bus of its own", () => {
    const group = (vectorGroup: string) => ({ vectorGroup, mag0Percent: 100 });
    const inner = substation(group("YNyn0+d"), NO_CAPACITANCE, { ik1MaxKa: 0, x0xMax: undefined });
    // Half of the impedance is on each side, and the delta winding as large as the whole is between them.
    const correction = (0.95 * 1.1) / (1 + 0.6 * Math.sqrt(0.12 ** 2 - 0.004 ** 2));
    const [r, x] = [0.004, Math.sqrt(0.11 ** 2 - 0.004 ** 2)].map((part) => (part * 20 ** 2) / 40);
    const [r0, x0] = impedance(inner, "Busbar");
    expect(r0).toBeCloseTo((r / 2) * correction, 10);
    expect(x0).toBeCloseTo((x / 2) * correction + Math.hypot(r, x), 10);
  });

  test("a transformer that is open at one end still earths the other one through its delta winding", () => {
    const open = (vectorGroup: string): Network => {
      const network = substation({ vectorGroup, mag0Percent: 1e9 }, NO_CAPACITANCE);
      network.addSwitch({ bus: "Busbar", transformer: "T", closed: false });
      return network;
    };
    const grid = Math.hypot(...impedance(open("Dyn5"), "High"));
    expect(Math.hypot(...impedance(open("YNd5"), "High"))).toBeLessThan(0.9 * grid);
    for (const group of ["YNyn0", "YNy0"]) expect(Math.hypot(...impedance(open(group), "High"))).toBeCloseTo(grid, 5);
  });

  test("a zigzag winding earths its side on its own", () => {
    const network = substation({ vectorGroup: "Yzn5", vk0Percent: undefined, vkr0Percent: undefined }, NO_CAPACITANCE);
    const [r0, x0] = impedance(network, "Busbar");
    const [r1, x1] = [0.004, Math.sqrt(0.12 ** 2 - 0.004 ** 2)].map((part) => (part * 20 ** 2) / 40);
    expect(x0 / r0).toBeCloseTo(x1 / r1, 10);
    expect(r0 / r1).toBeCloseTo(0.1 * ((0.95 * 1.1) / (1 + 0.6 * Math.sqrt(0.12 ** 2 - 0.004 ** 2))), 10);
  });

  test("an earthing transformer with a zigzag winding at high voltage has all of its impedance there", () => {
    const station = (input: Partial<TransformerInput>): Network => {
      const network = new Network();
      for (const [name, vnKv] of [["Busbar", 20], ["Own supply", 0.4]] as const) network.addBus({ name, vnKv });
      network.addExternalGrid({ bus: "Busbar", ...STRONG, ik1MaxKa: 0 });
      network.addTransformer({
        hvBus: "Busbar", lvBus: "Own supply", snMva: 0.16, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 5, vkrPercent: 1.8, vectorGroup: "ZNyn11",
        vk0Percent: 1.4, vkr0Percent: 0.6, rnHvOhm: 8, ...input,
      });
      return network;
    };
    const correction = (0.95 * 1.1) / (1 + 0.6 * Math.sqrt(0.05 ** 2 - 0.018 ** 2));
    const [r, x] = [0.006, Math.sqrt(0.014 ** 2 - 0.006 ** 2)].map((part) => (correction * part * 20 ** 2) / 0.16);
    for (const [share, network] of [[1, station({})], [0.7, station({ si0HvPartial: 0.7 })]] as const) {
      const [r0, x0] = impedance(network, "Busbar");
      expect(r0).toBeCloseTo(share * r + 3 * 8, 10);
      expect(x0).toBeCloseTo(share * x, 10);
    }
    // The other side depends on the core, and only that one.
    const { missing, bus } = runShortCircuit(station({}), ONE);
    expect(missing).toEqual([expect.stringContaining("mag0Percent is missing")]);
    expect([bus("Busbar"), bus("Own supply")].map(({ ikssKa }) => Number.isNaN(ikssKa))).toEqual([false, true]);
  });

  test("a part without a way to earth changes nothing in the others", () => {
    const [alone, network] = [substation(), substation()];
    for (const name of ["Second busbar", "Farm"]) network.addBus({ name, vnKv: 20 });
    network.addTransformer({ hvBus: "High", lvBus: "Second busbar", ...RATING, vectorGroup: "Dd0" });
    network.addLine({ fromBus: "Second busbar", toBus: "Farm", lengthKm: 5, ...CABLE, c0NfPerKm: 0 });
    for (const bus of ["High", "Busbar", "Mill"]) expect(at(network, bus).ikssKa).toBeCloseTo(at(alone, bus).ikssKa, 10);
    expect(at(network, "Farm")).toMatchObject({ ikssKa: 0, isUnearthed: true });
  });
});

describe("the external grid", () => {
  const only = (grid: Partial<ExternalGridInput>): Network => {
    const network = new Network();
    network.addBus({ name: "Station", vnKv: 20 });
    network.addExternalGrid({ name: "Grid", bus: "Station", sScMaxMva: 500, sScMinMva: 300, rxMax: 0.1, ...grid });
    return network;
  };

  test("gives the current from one line to earth that its operator states", () => {
    const given = only({ ik1MaxKa: 9, ik1MinKa: 4, r0x0Max: 0.3 });
    expect(at(given, "Station").ikssKa).toBeCloseTo(9, 10);
    expect(at(given, "Station", { ...ONE, case: "min" }).ikssKa).toBeCloseTo(4, 10);
    const { rk0Ohm, xk0Ohm } = at(given, "Station");
    expect(rk0Ohm! / xk0Ohm!).toBeCloseTo(0.3, 12);
    // Without the lowest one, the ratio of the reactances counts for both.
    const ratio = (options: ShortCircuitOptions): number => {
      const { xkOhm, xk0Ohm } = at(only({ ik1MaxKa: 9 }), "Station", options);
      return xk0Ohm! / xkOhm;
    };
    expect(ratio({ ...ONE, case: "min" })).toBeCloseTo(ratio(ONE), 12);
    expect(at(only({ ik1MaxKa: 0 }), "Station")).toMatchObject({ ikssKa: 0, isUnearthed: true });
  });

  test("can have ratios of its own for the lowest current", () => {
    const network = only({ x0xMax: 2, r0x0Max: 0.2, x0xMin: 3, r0x0Min: 0.4 });
    const { xkOhm, rk0Ohm, xk0Ohm } = at(network, "Station", { ...ONE, case: "min" });
    expect([xk0Ohm! / xkOhm, rk0Ohm! / xk0Ohm!].map((value) => Number(value.toFixed(10)))).toEqual([3, 0.4]);
  });

  test("takes the ratio or the current, not both", () => {
    expect(() => only({ x0xMax: 2, ik1MaxKa: 9 })).toThrow(
      new NetworkError('External grid "Grid": x0xMax and ik1MaxKa say the same, so give only one.'),
    );
  });
});

describe("missing data", () => {
  const missing = (network: Network, options: ShortCircuitOptions = ONE): readonly string[] => runShortCircuit(network, options).missing;
  const VECTOR_GROUP = 'Transformer "T": vectorGroup is missing, how its windings are connected, such as "Dyn5". Its nameplate has it.';
  const EXTERNAL_GRID =
    'External grid "Grid": x0xMax is missing, the reactance of that grid for currents to earth divided by the usual one. ' +
    "Its operator knows it. The highest current from one line to earth there, ik1MaxKa, does as well.";
  const LINES =
    'Line "To the village": r0OhmPerKm and x0OhmPerKm are missing, its impedance per km for currents that return through the ' +
    'earth. Its data sheet or operator has them. The same goes for Line "To the mill".';

  test("on how a transformer is connected leaves nothing to calculate", () => {
    expect(() => runShortCircuit(substation({ vectorGroup: undefined }), ONE)).toThrow(new NetworkError(VECTOR_GROUP));
    expect(() => runShortCircuit(substation({ vectorGroup: undefined }), TWO)).toThrow(new NetworkError(VECTOR_GROUP));
    // Other faults do without it.
    expect(missing(substation({ vectorGroup: undefined }), {})).toEqual([]);
  });

  test("only matters where the current gets there", () => {
    const network = substation({}, {}, { x0xMax: undefined });
    const { bus, buses } = runShortCircuit(network, ONE);
    expect(missing(network)).toEqual([EXTERNAL_GRID]);
    expect(buses.map(({ ikssKa }) => Number.isNaN(ikssKa))).toEqual([true, false, false, false]);
    expect(bus("High").rkOhm).toBeGreaterThan(0);
    expect(bus("Mill").ikssKa).toBe(at(substation(), "Mill").ikssKa);
    expect(missing(network, { fault: "2ph" })).toEqual([]);
    // Through two earthed star points, it gets to the other side.
    expect(() => runShortCircuit(substation({ vectorGroup: "YNyn0", mag0Percent: 1e4 }, {}, { x0xMax: undefined }), ONE)).toThrow(EXTERNAL_GRID);
  });

  const unknownLines = { r0OhmPerKm: undefined, x0OhmPerKm: undefined };
  test("on lines above 1 kV matters if the star point is earthed", () => {
    const names = 'for Line "To the village" and Line "To the mill".';
    for (const earthing of [{}, { rnLvOhm: 12 }]) {
      const network = substation(earthing, unknownLines);
      const { buses, assumptions } = runShortCircuit(network, ONE);
      expect(missing(network)).toEqual([LINES]);
      // Right at the substation, the current does not get into the lines.
      expect(buses.map(({ ikssKa }) => Number.isNaN(ikssKa))).toEqual([false, false, true, true]);
      expect(buses[1].ikssKa / at(substation(earthing), "Busbar").ikssKa).toBeCloseTo(1, 2);
      expect(assumptions).toContain(
        `4 times rOhmPerKm and xOhmPerKm as r0OhmPerKm and x0OhmPerKm, which changes the given currents by less than 5%, ${names}`,
      );
    }
    const isolated = substation({ vectorGroup: "YNd5" }, unknownLines);
    const compensated = substation({ xnLvOhm: 1 / (3 * 2 * Math.PI * 50 * CAPACITANCE) }, unknownLines);
    expect(at(isolated, "Mill").ikssKa / at(substation({ vectorGroup: "YNd5" }), "Mill").ikssKa).toBeCloseTo(1, 1);
    expect(at(compensated, "Mill").ikssKa).toBeLessThan(0.01);
    // Some grids have a neutral at such a voltage too, as in North America.
    const withNeutral = substation({}, { ...unknownLines, neutralPercent: 75 });
    expect(missing(withNeutral)).toEqual([]);
    expect(runShortCircuit(withNeutral, ONE).assumptions.join()).not.toContain("PerKm");
    expect(at(withNeutral, "Mill").ikssKa).toBeCloseTo(at(substation({}, { r0OhmPerKm: 5 * 0.16, x0OhmPerKm: 4 * 0.12 }), "Mill").ikssKa, 12);
    for (const network of [isolated, compensated]) {
      expect(missing(network)).toEqual([]);
      expect(runShortCircuit(network, ONE).assumptions).toContain(
        `4 times rOhmPerKm and xOhmPerKm as r0OhmPerKm and x0OhmPerKm, which hardly matters without an earthed star point, ${names}`,
      );
    }
  });

  test("on a core matters without a delta winding", () => {
    const core = "mag0Percent is missing, its magnetising impedance for currents to earth in percent of vk0Percent.";
    expect(missing(substation({ vectorGroup: "Yyn0" }))).toEqual([
      `Transformer "T": ${core} 300 to 1000 is normal with a core of three limbs, and its test report has it.`,
    ]);
    expect(() => runShortCircuit(substation({ vectorGroup: "YNyn0d5" }), ONE)).toThrow(
      new NetworkError(`Transformer "T": ${core} Its test report has it. Or add it with three windings.`),
    );
    // On the other side, there is only the external grid, so the core does not matter for that.
    expect(runShortCircuit(substation({ vectorGroup: "Yyn0" }), ONE).buses.map(({ ikssKa }) => Number.isNaN(ikssKa))).toEqual([
      false, true, true, true,
    ]);
    expect(missing(substation({ vectorGroup: "YNyn0d5", mag0Percent: 150 }))).toEqual([]);
    expect(missing(substation({ vectorGroup: "Dyn5" }))).toEqual([]);
    // Between two grids that are both earthed well, it hardly matters.
    const between = substation({ vectorGroup: "YNyn0" }, { lengthKm: 1 });
    between.addExternalGrid({ bus: "Busbar", ...STRONG, x0xMax: 1, r0x0Max: 0.1 });
    expect(runShortCircuit(between, ONE)).toMatchObject({
      missing: [],
      assumptions: [
        'a direct connection between star point and earth on the high-voltage and low-voltage side, because of the N in vectorGroup, for Transformer "T".',
        'no current through its core for the unknown mag0Percent, which changes the given currents by less than 5%, for Transformer "T".',
      ],
    });
  });

  test("gets usual values at low voltage, and all of them are listed", () => {
    const network = new Network();
    for (const [name, vnKv] of [["Station", 20], ["Busbar", 0.4], ["House", 0.4]] as const) network.addBus({ name, vnKv });
    network.addExternalGrid({ name: "Grid", bus: "Station", sScMaxMva: 250, sScMinMva: 250, rxMax: 0.1, ik1MaxKa: 0 });
    const nameplate = { snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.425 };
    network.addTransformer({ name: "T", hvBus: "Station", lvBus: "Busbar", ...nameplate, vectorGroup: "Dyn5" });
    const line = { rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261, endtempDegree: 80 };
    network.addLine({ name: "Street", fromBus: "Busbar", toBus: "House", lengthKm: 0.32, ...line });
    const { assumptions, bus } = runShortCircuit(network, { ...ONE, case: "min" });
    expect(assumptions).toEqual([
      '100 as neutralPercent, a neutral as thick as the phases, for Line "Street". With a thinner one, such as 50, less current flows.',
      '0.95 times the usual reactance as vk0Percent, the short-circuit voltage for currents to earth, for Transformer "T".',
    ]);
    const [r, x] = [0.01425, Math.sqrt(0.06 ** 2 - 0.01425 ** 2)].map((part) => (part * 0.4 ** 2) / 0.4);
    const { rk0Ohm, xk0Ohm, ikssKa } = bus("House");
    // The capacitance of the cable hardly changes anything.
    expect(rk0Ohm).toBeCloseTo(r + 4 * 0.32 * 0.208 * (1 + 0.004 * 60), 5);
    expect(xk0Ohm).toBeCloseTo(0.95 * x + 4 * 0.32 * 0.08, 5);
    expect(ikssKa).toBeCloseTo(1.115, 3);

    // A current to earth has 1 ohm on the way out and 2 on the way back if the neutral is half as thick. r0 counts the way back three times.
    network.lines.update("Street", { neutralPercent: 50 });
    const thin = runShortCircuit(network, { ...ONE, case: "min" });
    expect(thin.assumptions).toEqual(assumptions.slice(1));
    expect(thin.bus("House").rk0Ohm).toBeCloseTo(r + 7 * 0.32 * 0.208 * (1 + 0.004 * 60), 5);
    expect(thin.bus("House").xk0Ohm).toBeCloseTo(xk0Ohm!, 5);
    expect(thin.bus("House").ikssKa).toBeLessThan(0.75 * ikssKa);
    network.lines.update("Street", { neutralPercent: 100 });
    expect(runShortCircuit(network, { ...ONE, case: "min" })).toMatchObject({ assumptions: assumptions.slice(1), buses: [{}, {}, { ikssKa, rk0Ohm, xk0Ohm }] });
  });

  test("on the windings of a standard transformer comes from its type, and is listed", () => {
    const network = substation();
    const types = { a: "40 MVA 110/20 kV", b: "25 MVA 110/20 kV", c: "0.4 MVA 20/0.4 kV" } as const;
    network.addBus({ name: "House", vnKv: 0.4 });
    network.addTransformer({ name: "a", hvBus: "High", lvBus: "Busbar", stdType: types.a });
    network.addTransformer({ name: "b", hvBus: "High", lvBus: "Busbar", stdType: types.b, vectorGroup: "Dyn5" });
    network.addTransformer({ name: "c", hvBus: "Busbar", lvBus: "House", stdType: types.c, shiftDegree: 330 });
    expect(runShortCircuit(network, ONE).assumptions).toEqual(expect.arrayContaining([
      '"YNd5" as vectorGroup, how the windings are connected, because of the stdType, for Transformer "a".',
      '"Dyn" as vectorGroup, how the windings are connected, because of the stdType, for Transformer "c".',
    ]));
    expect(runShortCircuit(network, ONE).assumptions.join()).not.toMatch(/vectorGroup, how[^.]*"b"/);

    // pandapower says Yy0 for this one, which would let no current to earth through.
    const large = substation();
    large.addBus({ name: "National grid", vnKv: 380 });
    large.addTransformer({ name: "d", hvBus: "National grid", lvBus: "High", stdType: "160 MVA 380/110 kV" });
    expect(missing(large)).toEqual([
      'Transformer "d": vectorGroup is missing, how its windings are connected, such as "Dyn5". Its nameplate has it.',
    ]);
  });

  test("has other usual values for overhead lines, zigzag windings, three windings and generators", () => {
    const network = substation({ vectorGroup: "Yzn5", vk0Percent: undefined }, { cNfPerKm: 10, c0NfPerKm: undefined });
    network.addGenerator({ name: "Turbine", bus: "Mill", pMw: 1, snMva: 2, vnKv: 20, xdssPu: 0.15, rdssOhm: 2, cosPhi: 0.8 });
    const { assumptions } = runShortCircuit(network, ONE);
    expect(assumptions).toEqual([
      'a tenth of vkPercent as vk0Percent, the short-circuit voltage for currents to earth, for Transformer "T".',
      'a direct connection between star point and earth on the low-voltage side, because of the N in vectorGroup, for Transformer "T".',
      'a star point without a connection to earth for Generator "Turbine".',
    ]);
    network.transformers.update("T", { vectorGroup: "Yd5" });
    expect(runShortCircuit(network, ONE).assumptions).toEqual([
      'half of cNfPerKm as c0NfPerKm, the capacitance to earth, for Line "To the village" and Line "To the mill".',
      'a star point without a connection to earth for Generator "Turbine".',
    ]);
    const three = threeWindings({ vectorGroup: "YNyn0d5", rnHvOhm: 0 });
    expect(runShortCircuit(three, ONE).assumptions).toContain(
      'a direct connection between star point and earth on the medium-voltage side, because of the N in vectorGroup, for Three-winding transformer "T".',
    );
    three.threeWindingTransformers.update("T", { rnMvOhm: 0 });
    expect(runShortCircuit(three, ONE).assumptions).toEqual([
      "0.95 times the usual reactances as vk0HvPercent, vk0MvPercent and vk0LvPercent, the short-circuit voltage for currents " +
        'to earth, for Three-winding transformer "T".',
    ]);
    expect(runShortCircuit(threeWindings({}), {}).assumptions).toEqual([]);
    expect(() => runShortCircuit(threeWindings({}), ONE)).toThrow(
      'Three-winding transformer "T": vectorGroup is missing, how its windings are connected, such as "YNyn0d5". Its nameplate has it.',
    );
  });

  test("on the ratio of an external grid is listed", () => {
    const network = substation({}, {}, { r0x0Max: undefined });
    expect(runShortCircuit(network, ONE).assumptions).toContain(
      '0.1 as r0x0Max, the resistance divided by the reactance for currents to earth, for External grid "Grid".',
    );
  });
});

function threeWindings(input: Partial<ThreeWindingTransformerInput>): Network {
  const network = new Network();
  for (const [name, vnKv] of [["High", 110], ["Medium", 20], ["Low", 10]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "High", ...STRONG, x0xMax: 2, r0x0Max: 0.2 });
  network.addThreeWindingTransformer({
    name: "T", hvBus: "High", mvBus: "Medium", lvBus: "Low", snHvMva: 40, snMvMva: 25, snLvMva: 15, vnHvKv: 110, vnMvKv: 20,
    vnLvKv: 10, vkHvPercent: 10, vkMvPercent: 6, vkLvPercent: 17, vkrHvPercent: 0.3, vkrMvPercent: 0.2, vkrLvPercent: 0.4, ...input,
  });
  return network;
}

test.each<[string, Partial<TransformerInput>, Partial<LineInput>, Partial<ExternalGridInput>, RegExp]>([
  ["a ratio in percent", {}, {}, { x0xMax: 200 }, /x0xMax is 200\. It is a ratio, so 200% is 2\./],
  ["another ratio in percent", {}, {}, { r0x0Max: 20 }, /r0x0Max is 20\. It is a ratio, so 20% is 0\.2\./],
  ["a line with less resistance than usual", {}, { r0OhmPerKm: 0.1 }, {}, /r0OhmPerKm is 0\.1, below rOhmPerKm with 0\.16\. The way back always adds/],
  ["too much capacitance", {}, { c0NfPerKm: 400 }, {}, /c0NfPerKm is 400, above cNfPerKm with 250\. It is only the part/],
  ["uF instead of nF", {}, { c0NfPerKm: 0.25 }, {}, /c0NfPerKm is 0\.25, next to nothing beside cNfPerKm with 250\. It is in nF, so 0\.25 uF is 250\./],
  ["a share instead of percent", { vk0Percent: 0.11, vkr0Percent: 0.004 }, {}, {}, /vk0Percent is 0\.11, far from vkPercent with 12\. It is in percent, so a share of 0\.11 is 11\./],
  ["far too much", { vk0Percent: 1100 }, {}, {}, /vk0Percent is 1100, far from vkPercent with 12\.$/],
  ["a sign that nothing else has", { vk0Percent: -11 }, {}, {}, /vk0Percent is -11, negative unlike vkPercent with 12\.$/],
  ["a negative capacitance", {}, { c0NfPerKm: -250 }, {}, /c0NfPerKm is -250, negative unlike cNfPerKm with 250\./],
  ["a ratio for the core", { vectorGroup: "YNyn0", mag0Percent: 100 }, {}, {}, /mag0Percent is 100, less than transformers have\. It is in percent of vk0Percent, so 100 times as much is 10000\./],
  ["a ratio for a winding inside", { vectorGroup: "YNyn0d5", mag0Percent: 2 }, {}, {}, /mag0Percent is 2, less than transformers have\./],
])("warns about %s", (_case, transformer, line, grid, message) => {
  const network = substation(transformer, line, grid);
  expect(runShortCircuit(network, ONE).warnings).toEqual([expect.stringMatching(message)]);
  expect(runShortCircuit(network, { ...ONE, checks: false }).warnings).toEqual([]);
  // The other faults do without these values.
  expect(runShortCircuit(network).warnings).toEqual([]);
});

test("does not warn about the core where it makes no difference, or about usual values", () => {
  const usual = [["Dyn5", 100], ["YNd5", 1], ["YNyn0", 300], ["YNyn0d5", 60], ["Yyn0", 1e5]] as const;
  for (const [vectorGroup, mag0Percent] of usual) {
    expect(runShortCircuit(substation({ vectorGroup, mag0Percent }), ONE).warnings, vectorGroup).toEqual([]);
  }
});

test("warns about an earth electrode at low voltage", () => {
  const network = new Network();
  for (const [name, vnKv] of [["Station", 20], ["Busbar", 0.4]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ bus: "Station", ...STRONG, x0xMax: 1 });
  const nameplate = { snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.425 };
  network.addTransformer({ name: "T", hvBus: "Station", lvBus: "Busbar", ...nameplate, vectorGroup: "Dyn5", rnLvOhm: 2 });
  expect(runShortCircuit(network, ONE).warnings).toEqual([
    'Transformer "T": rnLvOhm is 2, which leaves next to no current. With a fourth conductor, the current returns through it, ' +
      "and the resistance of the earth electrode does not count.",
  ]);
});

test("refuses a current to earth that no grid can have", () => {
  // Three phases have 26.2 kA, and one line to earth less than 1.5 times as much.
  expect(() => runShortCircuit(substation({}, {}, { x0xMax: undefined, ik1MaxKa: 40 }), ONE)).toThrow(
    new NetworkError(
      'External grid "Grid": ik1MaxKa is 40, but sScMaxMva 5000 means 26.2 kA for three phases, and one line to earth gives ' +
        "less than 1.5 times that. It is in kA, so 40 A is 0.04.",
    ),
  );
  expect(() => runShortCircuit(substation({}, {}, { x0xMax: undefined, ik1MaxKa: 90_000 }), ONE)).toThrow(/1\.5 times that\.$/);
});

test.each<[string, (network: Network) => unknown, string]>([
  ["a resistive part above the whole", (network) => network.transformers.update("T", { vkr0Percent: 12 }), 'Transformer "T": vkr0Percent (12) cannot be larger than vk0Percent (11).'],
  ["no impedance at all", (network) => network.transformers.update("T", { vk0Percent: 0, vkr0Percent: 0 }), 'Transformer "T": vk0Percent cannot be 0.'],
  [
    "an impedance at a star point that does not exist", (network) => network.transformers.update("T", { rnHvOhm: 5 }),
    'Transformer "T": rnHvOhm has no effect, because vectorGroup "Dyn5" has no earthed star point at high voltage. That takes an N.',
  ],
  ["a share above 1", (network) => network.transformers.update("T", { si0HvPartial: 50 }), 'Transformer "T": si0HvPartial must be from 0 to 1, got 50.'],
  [
    "a line without impedance", (network) => network.lines.update("To the mill", { r0OhmPerKm: 0, x0OhmPerKm: 0 }),
    'Line "To the mill": r0OhmPerKm and x0OhmPerKm cannot both be 0.',
  ],
  [
    "a neutral of no size", (network) => network.lines.update("To the mill", { neutralPercent: 0 }),
    'Line "To the mill": neutralPercent must be greater than 0, got 0.',
  ],
  [
    "an earthing transformer without impedance",
    (network) => network.addEarthingTransformer({ name: "E", bus: "Busbar" } satisfies EarthingTransformerInput),
    'Earthing transformer "E": x0Ohm is missing, its reactance per phase for currents to earth. Its nameplate has it.',
  ],
])("refuses %s", (_case, change, message) => {
  expect(() => change(substation())).toThrow(new NetworkError(message));
});
