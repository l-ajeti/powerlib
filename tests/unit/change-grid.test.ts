import { describe, expect, test } from "vitest";
import { changeGrid, type GridChanges, type GridInput, isSameGrid, lineTypes, Network, NetworkError, realChanges } from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";

const GRID: GridInput = TOWN;
const item = (grid: GridInput, list: keyof typeof TOWN, name: string) =>
  (grid[list] as unknown as Array<Record<string, unknown>>).find((candidate) => candidate.name === name);

const problemsWith = (changes: unknown): readonly string[] => problemsIn(GRID, changes);
function problemsIn(grid: GridInput, changes: unknown): readonly string[] {
  try {
    changeGrid(grid, changes as GridChanges);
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

  test("change everything with a name of some form", () => {
    const { grid, notes } = changeGrid(GRID, { loads: [{ name: "M*", scaling: 0.5 }] });
    const names = GRID.loads!.map(({ name }) => name!);
    const fitting = names.filter((name) => name.startsWith("M"));
    expect(fitting.length).toBeGreaterThan(0);
    expect(fitting.length).toBeLessThan(names.length);
    expect(notes).toEqual([`Every load "M*" (${fitting.length}): scaling unset -> 0.5.`]);
    for (const name of names) expect(item(grid, "loads", name)?.scaling).toBe(fitting.includes(name) ? 0.5 : undefined);
    // Without a "*" around them, other signs only stand for themselves.
    const odd = changeGrid({ ...GRID, loads: [{ name: "A.1", bus: "Mill", pMw: 1 }, { name: "AB1", bus: "Mill", pMw: 1 }] }, { loads: [{ name: "A.*", pMw: 2 }] });
    expect(odd.grid.loads!.map(({ pMw }) => pMw)).toEqual([2, 1]);
    // A name that really has a star in it comes first.
    const stars = changeGrid({ ...GRID, loads: [{ name: "A*", bus: "Mill", pMw: 1 }, { name: "A1", bus: "Mill", pMw: 1 }] }, { loads: [{ name: "A*", pMw: 2 }] });
    expect(stars.grid.loads!.map(({ pMw }) => pMw)).toEqual([2, 1]);
    expect(problemsWith({ loads: [{ name: "Heat pump *", pMw: 0.003 }] })).toEqual([
      expect.stringMatching(/^There is no load named "Heat pump \*"\. Closest names: .* To add one at each bus with a load, give every: 1 as well\.$/),
    ]);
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

  test("replace what says the same about the neutral of a line, and say so", () => {
    const known = { ...GRID, lines: GRID.lines!.map((line) => ({ ...line, r0OhmPerKm: 1.6, x0OhmPerKm: 1.5 })) };
    const thin = changeGrid(known, { lines: [{ name: "Street cable", neutralPercent: 50 }] });
    expect(thin.notes).toEqual(['Line "Street cable": neutralPercent unset -> 50, which unsets r0OhmPerKm.']);
    expect(Network.fromJSON(thin.grid).lines.get("Street cable")).toMatchObject({ neutralPercent: 50, r0OhmPerKm: undefined, x0OhmPerKm: 1.5 });
    const back = changeGrid(thin.grid, { lines: [{ name: "Street cable", r0OhmPerKm: 1.6 }] });
    expect(back.notes).toEqual(['Line "Street cable": r0OhmPerKm unset -> 1.6, which unsets neutralPercent.']);
    expect(back.grid).toEqual(known);
    // A value that is taken away replaces nothing.
    expect(changeGrid(known, { lines: [{ name: "*", neutralPercent: null }] }).notes).toEqual(["Every line (3): already like that."]);
    expect(changeGrid(thin.grid, { lines: [{ name: "Street cable", neutralPercent: "+10%" }] }).notes).toEqual(['Line "Street cable": neutralPercent 50 -> 55.']);
    expect(() => changeGrid(known, { lines: [{ name: "Street cable", neutralPercent: "+10%" }] })).toThrow(/neutralPercent is not set, so "\+10%" has nothing to start from/);
  });

  test("take a value away with null, and say when nothing changes", () => {
    const { grid, notes } = changeGrid(GRID, { lines: [{ name: "Solar cable", maxIKa: null }], buses: [{ name: "Mill", vnKv: 0.4 }] });
    expect(item(grid, "lines", "Solar cable")).not.toHaveProperty("maxIKa");
    expect(notes).toEqual(['Line "Solar cable": maxIKa 0.319 -> unset.', 'Bus "Mill": already like that.']);
    // What counts if a field is not set is no change either, but everything else is.
    const usual = { loads: [{ name: "*", scaling: 1 }], lines: [{ name: "*", parallel: 1, df: 1, inService: true }] };
    expect(changeGrid(GRID, usual).notes).toEqual(["Every load (2): already like that.", "Every line (3): already like that."]);
    expect(realChanges(changeGrid(GRID, usual).notes)).toEqual([]);
    const fifth = changeGrid(GRID, { loads: [{ name: "*", scaling: 0.2 }] }).notes;
    expect(fifth).toEqual(["Every load (2): scaling unset -> 0.2."]);
    expect(realChanges(fifth)).toEqual(fifth);
    expect([usual, { loads: [{ name: "*", scaling: 0.2 }] }].map((changes) => isSameGrid(GRID, changeGrid(GRID, changes).grid))).toEqual([true, false]);
    expect(changeGrid(GRID, { lines: [{ name: "Street cable", parallel: "+100%" }] }).notes).toEqual(['Line "Street cable": parallel unset -> 2.']);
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

  test("give everything a profile only if nothing loses another one by that", () => {
    const homes = [1, 2, 3].map((i) => ({ name: `Home ${i}`, bus: "Mill", pMw: 0.006 }));
    const chargers = [1, 2].map((i) => ({ name: `Charger ${i}`, bus: "Mill", pMw: 0.0037, profile: "single car" }));
    const village = [...homes, ...chargers];
    const home = { profile: "home", mwhPerYear: 3 };
    const problems = (loads: readonly object[], changes: readonly object[]) => problemsIn({ ...GRID, loads } as GridInput, { loads: changes });
    const profiles = (loads: readonly object[], changes: readonly object[]) =>
      changeGrid({ ...GRID, loads } as GridInput, { loads: changes } as GridChanges).grid.loads!.map(({ profile }) => profile);

    const toAll = "To change all of them, set profile to null first.";
    const why = `Every load: 2 of 5 have another profile already ("single car"), so it is not clear if they should get "home" too. "Home *" only changes the rest. ${toAll}`;
    expect(problems(village, [{ name: "*", ...home }])).toEqual([why]);
    expect(problems(homes, [...chargers, { name: "*", ...home }])).toEqual([why]);
    // Homes that only get another size have this profile already.
    const withHomes = [...homes.map((load) => ({ ...load, ...home })), ...chargers];
    expect(problems(withHomes, [{ name: "*", profile: "home", mwhPerYear: 4 }])).toEqual([why]);
    // What it says works, and so does the other order.
    const right = ["home", "home", "home", "single car", "single car"];
    expect(profiles(village, [{ name: "Home *", ...home }])).toEqual(right);
    expect(profiles(homes, [{ name: "*", ...home }, ...chargers])).toEqual(right);
    expect(profiles(village, [{ name: "*", profile: null }, { name: "*", ...home }])).toEqual(Array(5).fill("home"));

    // Values from a file, such as those of shops and farms, are easily lost as well.
    const measured = ["H0", "H0", "G1", "L2", "home"].map((profile, i) => ({ ...homes[0], name: `Load ${i}`, profile }));
    expect(problems(measured, [{ name: "*", ...home }])).toEqual([
      `Every load: 4 of 5 have another profile already ("H0", "G1" and "L2"), so it is not clear if they should get "home" too. "Load 4" only changes the rest. ${toAll}`,
    ]);
    expect(problems(measured.slice(0, 3), [{ name: "*", ...home }])).toEqual([
      `Every load: 3 of 3 have another profile already ("H0" and "G1"), so it is not clear if they should get "home" too. ${toAll}`,
    ]);
    const unlike = ["Miller", "Smith"].map((name) => ({ ...homes[0], name }));
    expect(problems([...unlike, ...chargers], [{ name: "*", ...home }])[0]).toContain('get "home" too. Give the names of the rest. To change');

    // Roofs are the same in every direction, so nothing else gets lost if all of them change to another one.
    const roofs = ["solar south", "solar east", "solar west", "solar", undefined].map((profile, i) => ({ ...homes[0], name: `Roof ${i}`, ...(profile && { profile }) }));
    for (const profile of ["solar", "solar south", "solar east", "solar west"]) {
      expect(profiles(roofs, [{ name: "*", profile }])).toEqual(Array(5).fill(profile));
    }
    for (const other of ["solar north", "German solar", "my solar"]) {
      expect(problems([...roofs, { ...homes[0], name: "Park", profile: other }], [{ name: "*", profile: "solar" }])).toEqual([
        `Every load: 1 of 6 have another profile already ("${other}"), so it is not clear if they should get "solar" too. "Roof *" only changes the rest. ${toAll}`,
      ]);
    }
    expect(problems(roofs, [{ name: "*", ...home }])[0]).toContain('4 of 5 have another profile already ("solar south", "solar east", "solar west" and "solar")');

    expect(profiles(chargers, [{ name: "*", profile: "electric car" }])).toEqual(["electric car", "electric car"]);
    expect(profiles([...homes, { ...homes[0], name: "Home 4", ...home }], [{ name: "*", ...home }])).toEqual(Array(4).fill("home"));
    expect(profiles(village, [{ name: "*", profile: "single car" }])).toEqual(Array(5).fill("single car"));
    expect(profiles(village, [{ name: "*", scaling: 2 }])).toEqual([undefined, undefined, undefined, "single car", "single car"]);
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

describe("one short line for something at many loads", () => {
  /** A street with one bus for each house. */
  const street = (houses: number, more: object[] = []): GridInput => ({
    buses: [{ name: "Station", vnKv: 0.4 }, ...Array.from({ length: houses }, (_, i) => ({ name: `House ${i + 1}`, vnKv: 0.4 }))],
    externalGrids: [{ name: "Grid", bus: "Station" }],
    loads: [...Array.from({ length: houses }, (_, i) => ({ name: `Home ${i + 1}`, bus: `House ${i + 1}`, pMw: 0.001 })), ...(more as never[])],
  });
  const added = (grid: GridInput, list: "loads" | "staticGenerators" = "loads"): string[] =>
    grid[list]!.filter(({ name }) => !name!.startsWith("Home")).map(({ bus }) => String(bus).split(" ")[1]);

  test.each<[number, string]>([[1, "1 2 3 4 5 6 7"], [2, "1 3 5 7"], [3, "1 4 7"], [2.5, "1 3 6"], [100, "1"]])("every %d", (every, houses) => {
    const { grid, notes } = changeGrid(street(7), { loads: [{ name: "Heat pump *", every, pMw: 0.003, profile: "heat pump" }] });
    expect(added(grid).join(" ")).toBe(houses);
    expect(grid.loads![7]).toEqual({ name: "Heat pump House 1", bus: "House 1", pMw: 0.003, profile: "heat pump" });
    const count = houses.split(" ").length;
    expect(notes).toEqual([`Loads "Heat pump *" added at ${count} of 7 buses with a load (pMw 0.003, profile "heat pump").`]);
    expect(Network.fromJSON(grid).loads.size).toBe(7 + count);
  });

  test("goes by buses, so that what is at a home already does not count as another home", () => {
    const more = [{ name: "Garage", bus: "House 2", pMw: 0.001 }, { name: "Empty", bus: "Station", pMw: 0.001, inService: false }];
    const { grid, notes } = changeGrid(street(5, more), {
      loads: [{ name: "Heat pump *", every: 2, pMw: 0.003 }, { name: "Car *", every: 1, pMw: 0.011 }],
      staticGenerators: [{ name: "Solar", every: 1, pMw: 0.01 }],
    });
    expect(notes).toEqual([
      'Loads "Heat pump *" added at 3 of 5 buses with a load (pMw 0.003).', 'Loads "Car *" added at 5 of 5 buses with a load (pMw 0.011).',
      'Static generators "Solar" added at 5 of 5 buses with a load (pMw 0.01).',
    ]);
    expect(added(grid, "staticGenerators")).toEqual(["1", "2", "3", "4", "5"]);
    expect(grid.staticGenerators![0].name).toBe("Solar House 1");
  });

  test("changes those that are there, and adds the others", () => {
    const { grid } = changeGrid(street(4), { loads: [{ name: "Heat pump *", every: 2, pMw: 0.003 }] });
    const { grid: more, notes } = changeGrid(grid, { loads: [{ name: "Heat pump *", every: 1, pMw: 0.004 }] });
    expect(notes).toEqual([
      'Loads "Heat pump *" added at 2 of 4 buses with a load (pMw 0.004).', 'Loads "Heat pump *" that were there already (2): pMw 0.003 -> 0.004.',
    ]);
    expect(more.loads!.filter(({ pMw }) => pMw === 0.004).map(({ name }) => name).sort()).toEqual([1, 2, 3, 4].map((i) => `Heat pump House ${i}`));
    expect(changeGrid(more, { loads: [{ name: "Heat pump *", pMw: "+50%" }] }).notes).toEqual(['Every load "Heat pump *" (4): pMw 0.004 -> 0.006.']);
  });

  test.each<[string, object, string]>([
    ["no number", { every: "2" }, 'every must be a number from 1 on, such as 2 for every second bus with a load, got "2".'],
    ["a share", { every: 0.5 }, "every must be a number from 1 on, such as 2 for every second bus with a load, got 0.5."],
    ["a bus of its own", { every: 2, bus: "House 1" }, "every chooses the buses, so leave bus out."],
    ["no size", { every: 2, pMw: undefined }, "to add these, give pMw as well."],
    ["every load", { every: 2, name: "*" }, 'every adds something new, so it needs a name such as "Heat pump *".'],
    ["a wrong field", { every: 2, power: 3 }, '"power" is not a field here.'],
  ])("explains %s", (_case, change, problem) => {
    expect(problemsIn(street(3), { loads: [{ name: "Heat pump *", pMw: 0.003, ...change }] })[0]).toContain(problem);
  });

  test("explains where it does not work", () => {
    expect(problemsIn(street(3), { lines: [{ name: "Line *", every: 2, fromBus: "Station", toBus: "House 1", lengthKm: 1 }] })).toEqual([
      'Line "Line *": every only works for what is at one bus, such as loads.',
    ]);
    expect(problemsIn({ ...street(3), loads: [] }, { staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.01 }] })).toEqual([
      'Static generator "Solar *": every goes by the buses with a load, but the grid has no loads.',
    ]);
  });
});
