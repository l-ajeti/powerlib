import { describe, expect, test } from "vitest";
import {
  type GridInput, gridSchema, type LineInput, lineTypes, Network, NetworkError, runPowerFlow, type TransformerInput,
  transformerTypes,
} from "../../src/index.ts";
import { readSchema, readTypes, writeSchema } from "../../tools/grid-schema.ts";

const VILLAGE: GridInput = {
  name: "Village",
  frequencyHz: 50,
  buses: [
    { name: "Substation", vnKv: 20 },
    { name: "Village", vnKv: 20 },
    { name: "Houses", vnKv: 0.4 },
  ],
  externalGrids: [{ bus: "Substation", vmPu: 1.02 }],
  lines: [{ name: "Cable", fromBus: "Substation", toBus: "Village", lengthKm: 4, stdType: "NA2XS2Y 1x150 RM/25 12/20 kV" }],
  transformers: [{ hvBus: "Village", lvBus: "Houses", stdType: "0.4 MVA 20/0.4 kV" }],
  loads: [{ bus: "Houses", pMw: 0.2, qMvar: 0.05 }],
};

/** Every mistake in a grid that differs from the village in some lists or fields. */
function problemsWith(changes: Record<string, unknown>): readonly string[] {
  try {
    Network.fromJSON({ ...VILLAGE, ...changes } as GridInput);
  } catch (error) {
    if (error instanceof NetworkError) return error.problems;
    throw error;
  }
  return [];
}

describe("a grid as JSON", () => {
  test("gives the same results as adding everything by hand", () => {
    const network = new Network();
    const from = network.addBus({ vnKv: 20 });
    const to = network.addBus({ vnKv: 20 });
    const low = network.addBus({ vnKv: 0.4 });
    network.addExternalGrid({ bus: from, vmPu: 1.02 });
    network.addLine({ fromBus: from, toBus: to, lengthKm: 4, rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 });
    network.addTransformer({
      hvBus: to, lvBus: low, snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.425, pfeKw: 1.35,
      i0Percent: 0.3375, shiftDegree: 150, tapSide: "hv", tapMin: -2, tapMax: 2, tapStepPercent: 2.5,
    });
    network.addLoad({ bus: low, pMw: 0.2, qMvar: 0.05 });
    const byHand = runPowerFlow(network);
    const fromJson = runPowerFlow(Network.fromJSON(JSON.stringify(VILLAGE)));
    if (!byHand.converged || !fromJson.converged) throw new Error("should converge");
    expect(fromJson.buses.map(({ vmPu, vaDegree }) => [vmPu, vaDegree])).toEqual(
      byHand.buses.map(({ vmPu, vaDegree }) => [vmPu, vaDegree]),
    );
    expect(fromJson.lines[0].loadingPercent).toBe(byHand.lines[0].loadingPercent);
  });

  test("comes back out as it went in", () => {
    expect(Network.fromJSON(VILLAGE).toJSON()).toEqual(VILLAGE);
    expect(JSON.parse(JSON.stringify(Network.fromJSON(VILLAGE)))).toEqual(VILLAGE);
  });

  test("contains later changes, with new names", () => {
    const network = Network.fromJSON(VILLAGE);
    network.buses.update("Houses", { name: "Mill" });
    network.lines.update("Cable", { lengthKm: 5, inService: false });
    expect(network.toJSON()).toEqual({
      ...VILLAGE,
      buses: [VILLAGE.buses[0], VILLAGE.buses[1], { name: "Mill", vnKv: 0.4 }],
      lines: [{ ...VILLAGE.lines![0], lengthKm: 5, inService: false }],
      transformers: [{ ...VILLAGE.transformers![0], lvBus: "Mill" }],
      loads: [{ ...VILLAGE.loads![0], bus: "Mill" }],
    });
  });

  test("names the transformer of a power station, also when that comes later or has no name", () => {
    const grid: GridInput = {
      ...VILLAGE,
      transformers: [{ name: "Step-up", hvBus: "Village", lvBus: "Houses", stdType: "0.4 MVA 20/0.4 kV" }],
      generators: [{ name: "Turbine", bus: "Houses", pMw: 0.1, powerStationTrafo: "Step-up" }],
    };
    const network = Network.fromJSON(grid);
    expect(network.generators.get("Turbine").powerStationTrafo).toBe(network.transformers.get("Step-up").id);
    expect(network.toJSON()).toEqual(grid);
    network.transformers.update("Step-up", { name: "Unit transformer" });
    expect(network.toJSON().generators![0].powerStationTrafo).toBe("Unit transformer");
    network.transformers.update("Unit transformer", { name: undefined });
    const [{ name }] = network.toJSON().transformers!;
    expect(network.toJSON().generators![0].powerStationTrafo).toBe(name);
    expect(Network.fromJSON(network.toJSON()).generators.get("Turbine").powerStationTrafo).toBe(0);
    expect(problemsWith({ generators: [{ bus: "Houses", pMw: 1, powerStationTrafo: "Setup" }], transformers: grid.transformers })).toEqual([
      'generators[0]: powerStationTrafo must be an existing transformer, got "Setup". Closest names: "Step-up".',
    ]);
  });

  test("names buses that have no name", () => {
    const network = new Network();
    const first = network.addBus({ vnKv: 20 });
    const second = network.addBus({ vnKv: 20 });
    network.addBus({ name: "Bus 1", vnKv: 20 });
    network.addExternalGrid({ bus: first });
    network.addLoad({ bus: second, pMw: 1 });
    const grid = network.toJSON();
    expect(grid.buses.map((bus) => bus.name)).toEqual(["Bus 0", "Bus 1*", "Bus 1"]);
    expect(grid.loads).toEqual([{ bus: "Bus 1*", pMw: 1 }]);
  });

  test("reads a number as a name, never as a position", () => {
    const network = Network.fromJSON({
      buses: [{ name: "1", vnKv: 20 }, { name: "2", vnKv: 20 }],
      externalGrids: [{ bus: 1 }],
      loads: [{ bus: 2, pMw: 1 }],
    } as unknown as GridInput);
    expect([network.externalGrids.get(0 as never).bus, network.loads.get(0 as never).bus]).toEqual([0, 1]);
    expect(problemsWith({ loads: [{ bus: 2, pMw: 1 }] })).toEqual([
      'loads[0]: bus must be an existing bus, got "2". Closest names: "Houses", "Village", "Substation".',
    ]);
  });

  test("treats null as not given", () => {
    const grid = { ...VILLAGE, generators: null, loads: [{ name: null, bus: "Houses", pMw: 0.2, qMvar: 0.05 }] };
    expect(Network.fromJSON(grid as unknown as GridInput).toJSON()).toEqual(VILLAGE);
  });
});

describe("mistakes in JSON", () => {
  test("are all reported at once", () => {
    const problems = problemsWith({
      frequencyHz: "50",
      busses: [],
      buses: [{ name: "Substation", vnKv: "20 kV" }, { vnKv: 20 }, { name: "Village", vn_kv: 20 }, { name: "Houses", vnKv: 0.4 }, { name: "Houses", vnKv: 0.4 }],
      lines: [
        { fromBus: "Substation", toBus: "Vilage", length_km: 4, stdType: "NA2XS2Y 1x150" },
        { name: "Second", fromBus: "Substation", toBus: "Village", lengthKm: 2 },
      ],
      loads: [{ name: "Shop", bus: "Houses", p: 0.2 }, "Houses"],
      shunts: {},
    });
    expect(problems).toEqual([
      'The network: frequencyHz must be greater than 0, got "50".',
      '"busses" is not a field of the grid. Did you mean "buses"?',
      'Bus "Substation": vnKv must be greater than 0, got "20 kV".',
      "buses[1]: name is missing.",
      'Bus "Village": vnKv is missing. "vn_kv" is not a field here. Did you mean "vnKv"?',
      'Bus "Houses": another bus already has this name.',
      'lines[0]: lengthKm is missing. "length_km" is not a field here. Did you mean "lengthKm"? stdType "NA2XS2Y 1x150" does not exist. Closest names: "NA2XS2Y 1x150 RM/25 12/20 kV", "NA2XS2Y 1x150 RM/25 6/10 kV", "NAYY 4x150 SE". toBus must be an existing bus, got "Vilage". Closest names: "Village", "Houses", "Substation".',
      'Line "Second": rOhmPerKm, xOhmPerKm and cNfPerKm are missing, and there is no stdType to fill them in.',
      'Load "Shop": pMw is missing. "p" is not a field here. Did you mean "pMw"?',
      'loads[1] must be an object, got "Houses".',
      "shunts must be a list.",
    ]);
  });

  test("are named once for all fields that make no sense, and only the first ones if it is not a grid at all", () => {
    const [bus] = problemsWith({ buses: [{ name: "A", vnKv: 20, driver: 1, colour: "red", vn_kv: 20 }], externalGrids: [] });
    expect(bus).toBe(
      'Bus "A": "vn_kv" is not a field here. Did you mean "vnKv"? "driver" and "colour" are not fields here. ' +
        "The fields are name, inService and vnKv.",
    );
    const timetable = { name: "B", vnKv: ["x".repeat(500)], ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`stop${i}`, i])) };
    const [other] = problemsWith({ buses: [timetable, "y".repeat(500)], externalGrids: [] });
    expect(other).toContain(`vnKv must be greater than 0, got ["${"x".repeat(98)}....`);
    expect(other).toContain('"stop9" and 20 more are not fields here.');
    expect(problemsWith({ buses: ["y".repeat(500)] })[0]).toBe(`buses[0] must be an object, got "${"y".repeat(99)}....`);
  });

  test("shorten a very long message, but keep every problem", () => {
    const loads = Array.from({ length: 50 }, () => ({ bus: "Houses" }));
    const problems = problemsWith({ loads });
    expect(problems).toHaveLength(50);
    expect(new NetworkError(problems).message.split("\n")).toHaveLength(21);
    expect(new NetworkError(problems).message).toMatch(/There are 30 more problems\.$/);
  });

  test.each([
    ["broken text", '{"buses": [', /^The grid is not valid JSON: /],
    ["a list", "[]", /^The grid must be an object/],
    ["nothing", "{}", /^The grid has no buses\.\nThe grid has no externalGrids\.$/],
  ])("%s", (_case, text, message) => {
    expect(() => Network.fromJSON(text)).toThrow(message);
  });
});

describe("the neutral of a line", () => {
  const network = Network.fromJSON(VILLAGE);
  const ends = { fromBus: "Substation", toBus: "Village", lengthKm: 1 };
  const values = { rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 200 };

  test("has its thickness or r0OhmPerKm, and the new one replaces the other", () => {
    expect(() => network.addLine({ ...ends, ...values, name: "Cable", neutralPercent: 50, r0OhmPerKm: 0.8 })).toThrow(
      new NetworkError('Line "Cable": neutralPercent and r0OhmPerKm say the same, so give only one.'),
    );
    const line = network.addLine({ ...ends, ...values, r0OhmPerKm: 0.8, x0OhmPerKm: 0.3 });
    network.lines.update(line, { neutralPercent: 50 });
    expect(network.lines.get(line)).toMatchObject({ neutralPercent: 50, r0OhmPerKm: undefined, x0OhmPerKm: 0.3 });
    // A thicker cable keeps its share, so r0 follows by itself.
    network.lines.update(line, { rOhmPerKm: 0.1 });
    expect(network.lines.get(line)).toMatchObject({ rOhmPerKm: 0.1, neutralPercent: 50 });
    network.lines.update(line, { r0OhmPerKm: 0.9 });
    expect(network.lines.get(line)).toMatchObject({ neutralPercent: undefined, r0OhmPerKm: 0.9, x0OhmPerKm: 0.3 });
    // Taking one away leaves the other as it is.
    network.lines.update(line, { neutralPercent: undefined });
    expect(network.lines.get(line).r0OhmPerKm).toBe(0.9);
  });

  test("comes with a standard cable if its name says so, and given values come first", () => {
    const typed = (more: object) => network.lines.get(network.addLine({ ...ends, stdType: "NAYY 4x150 SE", ...more }));
    expect(typed({})).toMatchObject({ neutralPercent: 100, r0OhmPerKm: undefined });
    expect(typed({ neutralPercent: 50 })).toMatchObject({ neutralPercent: 50 });
    expect(typed({ r0OhmPerKm: 0.9 })).toMatchObject({ r0OhmPerKm: 0.9 });
    const line = network.addLine({ ...ends, stdType: "NAYY 4x150 SE", neutralPercent: 50 });
    network.lines.update(line, { stdType: "94-AL1/15-ST1A 0.4" });
    expect(network.lines.get(line).neutralPercent).toBeUndefined();
  });
});

describe("standard types", () => {
  const network = Network.fromJSON(VILLAGE);
  const ends = { fromBus: "Substation", toBus: "Village", lengthKm: 1 };

  test("fill in the values, and given values come first", () => {
    const cable = "NAYY 4x150 SE";
    const { kind: _kind, vnKv: _vnKv, ...values } = lineTypes[cable];
    expect(network.lines.get(network.addLine({ ...ends, stdType: cable }))).toMatchObject(values);
    expect(network.lines.get(network.addLine({ ...ends, stdType: cable, maxIKa: 0.2 }))).toMatchObject({ ...values, maxIKa: 0.2 });
    const transformer = network.transformers.get(network.addTransformer({ hvBus: "Village", lvBus: "Houses", stdType: "0.25 MVA 20/0.4 kV" }));
    expect(transformer).toMatchObject({ ...transformerTypes["0.25 MVA 20/0.4 kV"], tapPos: 0 });
  });

  test("can be changed later", () => {
    const line = network.addLine({ ...ends, stdType: "NAYY 4x50 SE", maxIKa: 0.1 });
    network.lines.update(line, { stdType: "NAYY 4x50 SE", lengthKm: 2 });
    expect(network.lines.get(line)).toMatchObject({ rOhmPerKm: 0.642, maxIKa: 0.1 });
    // A thicker cable has another limit too, so the old one goes with the old type.
    network.lines.update(line, { stdType: "NAYY 4x150 SE" });
    expect(network.lines.get(line)).toMatchObject({ rOhmPerKm: 0.208, maxIKa: 0.27, lengthKm: 2 });
    network.lines.update(line, { maxIKa: 0.2 });
    network.lines.update(line, { maxIKa: undefined });
    expect(network.lines.get(line).maxIKa).toBe(0.27);
  });

  test("all work, and a name that does not exist gets suggestions", () => {
    const types = [
      ...Object.keys(lineTypes).map((stdType) => () => network.addLine({ ...ends, stdType } as LineInput)),
      ...Object.keys(transformerTypes).map((stdType) => () => network.addTransformer({ hvBus: "Village", lvBus: "Houses", stdType } as TransformerInput)),
    ];
    expect(types).toHaveLength(65);
    for (const add of types) add();
    expect(() => network.addTransformer({ name: "T", hvBus: "Village", lvBus: "Houses", stdType: "0.4 MVA 20/0.4" } as never)).toThrow(
      new NetworkError('Transformer "T": stdType "0.4 MVA 20/0.4" does not exist. Closest names: "0.4 MVA 20/0.4 kV", "0.4 MVA 10/0.4 kV", "0.25 MVA 20/0.4 kV".'),
    );
    expect(() => network.addLine({ ...ends, stdType: "toString" } as never)).toThrow('stdType "toString" does not exist.');
    expect(() => network.addLine({ ...ends, stdType: "490-AL1/64-ST1A 380.0" } as never)).toThrow(
      'stdType "490-AL1/64-ST1A 380.0" does not exist. In pandapower, it mixes the data of one conductor and of a bundle. ' +
        'Use "490-AL1/64-ST1A 4-bundle 380.0", which has those of the bundle.',
    );
  });
});

describe("the JSON Schema", () => {
  test("is up to date with the types", () => {
    expect(readSchema()).toBe(writeSchema(readTypes()));
  });

  test("describes everything that can be given", () => {
    const { lines, transformers, buses } = gridSchema.properties;
    expect(buses.items.required).toEqual(["name", "vnKv"]);
    expect(lines.items.required).toEqual(["fromBus", "toBus", "lengthKm"]);
    expect(lines.items.properties.fromBus).toEqual({ type: "string", description: "Name of a bus." });
    expect(transformers.items.properties.tapSide).toEqual({ type: "string", enum: ["hv", "lv"], description: "Which side has the tap changer." });
    expect(Object.keys(transformers.items.properties)).toHaveLength(38);
  });
});
