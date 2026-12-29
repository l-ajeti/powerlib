import { describe, expect, test } from "vitest";
import { changeGrid, type GridChanges, type GridInput, lineTypes, Network, NetworkError } from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";

const GRID: GridInput = TOWN;
const item = (grid: GridInput, list: keyof typeof TOWN, name: string) =>
  (grid[list] as unknown as Array<Record<string, unknown>>).find((candidate) => candidate.name === name);

function problemsWith(changes: unknown): readonly string[] {
  try {
    changeGrid(GRID, changes as GridChanges);
  } catch (error) {
    if (error instanceof NetworkError) return error.problems;
    throw error;
  }
  return [];
}

describe("changes to a grid", () => {
  test("keep what is not mentioned, and leave the original alone", () => {
    const before = structuredClone(GRID);
    const { grid, notes } = changeGrid(GRID, { loads: [{ name: "Mill load", pMw: 0.2 }], frequencyHz: 60 });
    expect(item(grid, "loads", "Mill load")).toEqual({ name: "Mill load", bus: "Mill", pMw: 0.2, qMvar: 0.01 });
    expect(notes).toEqual(['Load "Mill load": pMw 0.05 -> 0.2.', "frequencyHz is now 60."]);
    expect(GRID).toEqual(before);
    expect({ ...grid, loads: GRID.loads, frequencyHz: 50 }).toEqual(before);
  });

  test("add equipment with a new name, also to a list that was empty", () => {
    const { shunts: _shunts, ...withoutShunts } = GRID;
    const { grid, notes } = changeGrid(withoutShunts, {
      buses: [{ name: "Farm", vnKv: 0.4 }],
      lines: [{ name: "Farm cable", fromBus: "Station", toBus: "Farm", lengthKm: 0.3, stdType: "NAYY 4x150 SE" }],
      shunts: [{ name: "Reactor", bus: "Farm", qMvar: 0.01 }],
    });
    expect(notes).toEqual([
      'Bus "Farm" added (vnKv 0.4).',
      'Line "Farm cable" added (fromBus "Station", toBus "Farm", lengthKm 0.3, stdType "NAYY 4x150 SE").',
      'Shunt "Reactor" added (bus "Farm", qMvar 0.01).',
    ]);
    expect(Network.fromJSON(grid).lines.size).toBe(4);
  });

  test("open and add switches", () => {
    const tie = { name: "Tie", bus: "Market", toBus: "Solar park", closed: false };
    const { grid, notes } = changeGrid(GRID, { switches: [{ name: "Solar switch", closed: false }, tie] });
    expect(notes).toEqual([
      'Switch "Solar switch": closed true -> false.', 'Switch "Tie" added (bus "Market", toBus "Solar park", closed false).',
    ]);
    expect([...Network.fromJSON(grid).switches].map(({ name, closed }) => [name, closed])).toEqual([["Solar switch", false], ["Tie", false]]);
    expect(problemsWith({ switches: [{ name: "Solar swich", closed: false }] })).toEqual([
      'There is no switch named "Solar swich". Closest names: "Solar switch". To add a new one, give bus as well.',
    ]);
  });

  test("mention a similar name, because the new item may have been meant to change the old one", () => {
    const { notes } = changeGrid(GRID, { loads: [{ name: "Mill Load 1", bus: "Mill", pMw: 0.2 }] });
    expect(notes).toEqual(['Load "Mill Load 1" added (bus "Mill", pMw 0.2), although there is "Mill load" already.']);
    // Another number is another item.
    const more = changeGrid(GRID, { buses: [{ name: "Bus 7", vnKv: 20 }, { name: "Bus 8", vnKv: 20 }] });
    expect(more.notes).toEqual(['Bus "Bus 7" added (vnKv 20).', 'Bus "Bus 8" added (vnKv 20).']);
  });

  test("find generators and transformers in the other list for them", () => {
    const three = {
      name: "Three windings", hvBus: "National grid", mvBus: "Substation", lvBus: "Solar park", stdType: "63/25/38 MVA 110/20/10 kV",
    } as const;
    const { grid, notes } = changeGrid({ ...GRID, threeWindingTransformers: [three] }, {
      generators: [{ name: "Solar", inService: false }], staticGenerators: [{ name: "Power plant", vmPu: "+1%" }],
      transformers: [{ name: "Three windings", tapPos: -2 }], threeWindingTransformers: [{ name: "Local transformer", tapPos: 1 }],
    } as unknown as GridChanges);
    expect(notes).toEqual([
      'Static generator "Solar": inService true -> false.', 'Generator "Power plant": vmPu 1.01 -> 1.0201.',
      'Three-winding transformer "Three windings": tapPos unset -> -2.', 'Transformer "Local transformer": tapPos 0 -> 1.',
    ]);
    expect(grid).toEqual({
      ...GRID,
      staticGenerators: [{ ...GRID.staticGenerators![0], inService: false }],
      generators: [{ ...GRID.generators![0], vmPu: 1.0201 }],
      transformers: [GRID.transformers![0], { ...GRID.transformers![1], tapPos: 1 }],
      threeWindingTransformers: [{ ...three, tapPos: -2 }],
    });
    // With all that a new one needs, it is a new one.
    const added = changeGrid(GRID, { generators: [{ name: "Solar", bus: "Solar park", pMw: 1, vmPu: 1 }] });
    expect(added.notes).toEqual(['Generator "Solar" added (bus "Solar park", pMw 1, vmPu 1).']);
    expect(added.grid.staticGenerators).toEqual(GRID.staticGenerators);
  });

  test("replace all values that a standard type sets when the type changes", () => {
    const { grid, notes } = changeGrid(GRID, { lines: [{ name: "Street cable", stdType: "NAYY 4x50 SE" }] });
    expect(item(grid, "lines", "Street cable")).toEqual({
      name: "Street cable", fromBus: "Station", toBus: "Mill", lengthKm: 0.2, stdType: "NAYY 4x50 SE",
    });
    expect(notes).toEqual([
      'Line "Street cable": stdType unset -> "NAYY 4x50 SE", which also sets rOhmPerKm, xOhmPerKm, cNfPerKm and maxIKa.',
    ]);
    // Values that come with the new type stay.
    const again = changeGrid(grid, { lines: [{ name: "Street cable", stdType: "NAYY 4x150 SE", maxIKa: 0.2 }] });
    expect(item(again.grid, "lines", "Street cable")).toMatchObject({ stdType: "NAYY 4x150 SE", maxIKa: 0.2 });
    expect(again.notes).toEqual(['Line "Street cable": stdType "NAYY 4x50 SE" -> "NAYY 4x150 SE", maxIKa unset -> 0.2.']);
  });

  test("take away what belongs to the old type, but not how the windings are connected", () => {
    const old = { vectorGroup: "YNyn0", rnLvOhm: 12, vk0Percent: 10, vkr0Percent: 0.4, mag0Percent: 500 };
    const grid = {
      ...GRID, lines: GRID.lines!.map((line) => ({ ...line, r0OhmPerKm: 1.6, x0OhmPerKm: 1.5, c0NfPerKm: 200, endtempDegree: 160 })),
      transformers: [{ ...GRID.transformers![0], ...old }],
    };
    const [{ name }] = grid.transformers;
    const changed = changeGrid(grid, {
      lines: [{ name: "Street cable", stdType: "NAYY 4x50 SE" }], transformers: [{ name: name!, stdType: "63 MVA 110/20 kV" }],
    });
    expect(changed.notes[0]).toBe(
      'Line "Street cable": stdType unset -> "NAYY 4x50 SE", which also sets rOhmPerKm, xOhmPerKm, cNfPerKm and maxIKa and ' +
        "unsets r0OhmPerKm, x0OhmPerKm and c0NfPerKm.",
    );
    expect(changed.notes[1]).toMatch(/ and unsets vk0Percent, vkr0Percent and mag0Percent\.$/);
    expect(item(changed.grid, "lines", "Street cable")).toMatchObject({ endtempDegree: 160 });
    const { transformers } = Network.fromJSON(changed.grid);
    expect(transformers.get(name!)).toMatchObject({ snMva: 63, vectorGroup: "YNyn0", rnLvOhm: 12, vk0Percent: undefined });
  });

  test("take a value away with null, and say when nothing changes", () => {
    const { grid, notes } = changeGrid(GRID, { lines: [{ name: "Solar cable", maxIKa: null }], buses: [{ name: "Mill", vnKv: 0.4 }] });
    expect(item(grid, "lines", "Solar cable")).not.toHaveProperty("maxIKa");
    expect(notes).toEqual(['Line "Solar cable": maxIKa 0.319 -> unset.', 'Bus "Mill": already like that.']);
  });

  test("change everything in a list with the name *", () => {
    const { grid, notes } = changeGrid(GRID, {
      loads: [{ name: "*", scaling: 1.2 }, { name: "Mill load", scaling: 0.5 }], lines: [{ name: "*", stdType: "NAYY 4x50 SE" }],
    });
    expect(grid.loads).toEqual([{ ...GRID.loads![0], scaling: 1.2 }, { ...GRID.loads![1], scaling: 0.5 }]);
    expect(grid.lines!.map(({ name, stdType, maxIKa }) => [name, stdType, maxIKa])).toEqual(
      ["Overhead line", "Solar cable", "Street cable"].map((name) => [name, "NAYY 4x50 SE", undefined]),
    );
    const byType = 'stdType unset -> "NAYY 4x50 SE", which also sets rOhmPerKm, xOhmPerKm, cNfPerKm';
    expect(notes).toEqual([
      "Every load (2): scaling unset -> 1.2.", 'Load "Mill load": scaling 1.2 -> 0.5.',
      `Every line (3): ${byType} and maxIKa.`,
    ]);
    expect(GRID).toEqual(TOWN);

    // What was different before is told apart.
    const loads = [1, 2, 2, 3].map((pMw, i) => ({ name: `L${i}`, bus: "Mill", pMw }));
    expect(changeGrid({ ...GRID, loads }, { loads: [{ name: "*", pMw: 3 }] }).notes).toEqual([
      "Every load (4): pMw 2 -> 3 (2 of them), pMw 1 -> 3 (1 of them) and already like that (1 of them).",
    ]);
    expect(changeGrid(GRID, { switches: [{ name: "*", closed: true }] }).notes).toEqual(["Every switch (1): already like that."]);
    // Unless something really has that name.
    const starred = changeGrid({ ...GRID, loads: [{ ...loads[0], name: "*" }, loads[1]] }, { loads: [{ name: "*", pMw: 9 }] });
    expect(starred.grid.loads!.map(({ pMw }) => pMw)).toEqual([9, 2]);
    expect(problemsWith({ threeWindingTransformers: [{ name: "*", tapPos: 1 }] })).toEqual([
      "There is nothing in threeWindingTransformers to change.",
    ]);
  });

  test("can be relative to what a number is now", () => {
    const loads = [0.6, 0.6, 0.85].map((scaling, i) => ({ name: `L${i}`, bus: "Mill", pMw: 0.1, scaling }));
    const more = changeGrid({ ...GRID, loads }, { loads: [{ name: "*", scaling: "+20%" }] });
    expect(more.grid.loads!.map(({ scaling }) => scaling)).toEqual([0.72, 0.72, 1.02]);
    expect(more.notes).toEqual(["Every load (3): scaling 0.6 -> 0.72 (2 of them) and scaling 0.85 -> 1.02 (1 of them)."]);
    const less = changeGrid(more.grid, { loads: [{ name: "L2", scaling: "- 50 %", pMw: 0.2 }] });
    expect(less.notes).toEqual(['Load "L2": pMw 0.1 -> 0.2, scaling 1.02 -> 0.51.']);

    // With many different results, one example says enough.
    const many = [1, 2, 3, 4, 5].map((pMw) => ({ name: `M${pMw}`, bus: "Mill", pMw, qMvar: pMw / 4 }));
    expect(changeGrid({ ...GRID, loads: many }, { loads: [{ name: "*", pMw: "+10%", qMvar: "+10%" }] }).notes).toEqual([
      "Every load (5): pMw +10% and qMvar +10%, such as pMw 1 -> 1.1, qMvar 0.25 -> 0.275.",
    ]);
  });

  test("relative to a default or a standard type, but not to nothing", () => {
    // Neither load says what its scaling is, so it is 1.
    expect(changeGrid(GRID, { loads: [{ name: "*", scaling: "+20%" }] }).notes).toEqual(["Every load (2): scaling unset -> 1.2."]);
    const typed = changeGrid(GRID, { lines: [{ name: "Street cable", stdType: "NAYY 4x150 SE" }] }).grid;
    const summer = changeGrid(typed, { lines: [{ name: "Street cable", maxIKa: "-10%" }] }).grid;
    expect(Network.fromJSON(summer).lines.get("Street cable")).toMatchObject({ stdType: "NAYY 4x150 SE", maxIKa: 0.243 });
    // Together with another type, it starts from the value of the new one.
    const other = changeGrid(typed, { lines: [{ name: "Street cable", stdType: "NAYY 4x50 SE", maxIKa: "-10%" }] }).grid;
    expect(Network.fromJSON(other).lines.get("Street cable").maxIKa).toBeCloseTo(lineTypes["NAYY 4x50 SE"].maxIKa * 0.9, 12);

    const { maxIKa: _, ...street } = GRID.lines![2];
    const without = { ...GRID, lines: [GRID.lines![0], street] };
    const change = (name: string, maxIKa: string) => () => changeGrid(without, { lines: [{ name, maxIKa }] } as GridChanges);
    expect(change("Street cable", "-20%")).toThrow('Line "Street cable": maxIKa is not set, so "-20%" has nothing to start from. Give a number.');
    const { maxIKa: before } = GRID.lines![0];
    expect(change("*", "-20%")().notes).toEqual([
      `Every line (2): maxIKa ${before} -> ${Number((before! * 0.8).toFixed(6))} (1 of them) and maxIKa stays unset (1 of them).`,
    ]);
    expect(change("Overhead line", "80 %")).toThrow(
      'Line "Overhead line": maxIKa "80 %" is not clear. "+10%" means a tenth more than now, and "-10%" a tenth less.',
    );
    // A new item has nothing to start from either.
    const added = changeGrid(GRID, { loads: [{ name: "Farm", bus: "Mill", pMw: "+20%" }] }).grid;
    expect(() => Network.fromJSON(added)).toThrow('Load "Farm": pMw must be a number, got "+20%"');
  });

  test("read numbers as names", () => {
    const grid = { buses: [{ name: 1, vnKv: 20 }], externalGrids: [{ name: "Grid", bus: 1 }] } as unknown as GridInput;
    expect(Network.fromJSON(grid).buses.get("1").vnKv).toBe(20);
    expect(changeGrid(grid, { buses: [{ name: 1, vnKv: 10 }] } as unknown as GridChanges).notes).toEqual(['Bus "1": vnKv 20 -> 10.']);
  });

  test("can correct a grid that has mistakes, also in the names of fields", () => {
    const load = { name: "Mill load", bus: "Mil", pMW: 0.05, colour: "red" };
    const broken = { ...TOWN, loads: [load] } as unknown as GridInput;
    expect(() => Network.fromJSON(broken)).toThrow(NetworkError);
    const { grid, notes } = changeGrid(broken, { loads: [{ name: "Mill load", bus: "Mill", pMw: 0.05 }] });
    expect(item(grid, "loads", "Mill load")).toEqual({ name: "Mill load", bus: "Mill", pMw: 0.05, colour: "red" });
    expect(notes).toEqual(['Load "Mill load": bus "Mil" -> "Mill", pMW 0.05 -> unset, pMw unset -> 0.05.']);
    // Nothing was meant by this one, so it has to be taken away.
    const again = changeGrid(grid, { loads: [{ name: "Mill load", colour: null }] } as unknown as GridChanges);
    expect(Network.fromJSON(again.grid).loads.get("Mill load").pMw).toBe(0.05);
  });
});

describe("mistakes in the changes", () => {
  test("are all reported", () => {
    expect(
      problemsWith({
        load: [], lines: { name: "Solar cable" }, buses: ["Mill"], transformers: [{ tapPos: 1 }],
        loads: [{ name: "Mil load", pMw: 1 }], staticGenerators: [{ name: "Roof", pMw: 0.01 }],
        generators: [{ name: "Power plant", p_mw: 5, vm: 1 }],
      }),
    ).toEqual([
      '"load" is not a field of the grid. Did you mean "loads"?',
      "lines must be a list.",
      "buses[0] needs a name. An existing one changes that bus, a new one adds it.",
      "transformers[0] needs a name. An existing one changes that transformer, a new one adds it.",
      'There is no load named "Mil load". Closest names: "Mill load", "Town load". To add a new one, give bus as well.',
      'There is no static generator named "Roof". Closest names: "Solar". To add a new one, give bus as well.',
      'Generator "Power plant": "p_mw" is not a field here. Did you mean "pMw"? "vm" is not a field here. Did you mean "vmPu"?',
    ]);
  });

  test("say which list a name is in", () => {
    expect(
      problemsWith({
        lines: [{ name: "Main transformer", inService: false }], loads: [{ name: "Mill", inService: false }],
        generators: [{ name: "Solar", maxQMvar: 1 }], staticGenerators: [{ name: "Solarr", inService: false }],
      }),
    ).toEqual([
      'There is no line named "Main transformer". There is one in transformers, so put this change there.',
      // There is a bus with this name. But without it, more than the load would be gone.
      'There is no load named "Mill". Closest names: "Mill load", "Town load". To add a new one, give bus and pMw as well.',
      // A static generator does not have such a limit.
      'There is no generator named "Solar". Closest names: "Power plant". To add a new one, give bus and pMw as well.',
      'There is no static generator named "Solarr". Closest names: "Solar". To add a new one, give bus and pMw as well.',
    ]);
  });

  test("in values are left to Network.fromJSON", () => {
    const { grid } = changeGrid(GRID, { loads: [{ name: "Mill load", bus: "Mil" }] });
    expect(() => Network.fromJSON(grid)).toThrow('Load "Mill load": bus must be an existing bus, got "Mil". Closest names: "Mill"');
  });
});
