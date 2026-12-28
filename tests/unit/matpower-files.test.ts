import { describe, expect, test } from "vitest";
import { Network, NetworkError, readGridFile, runPowerFlow } from "../../src/index.ts";

const BUS = [
  "1 3 0 0 0 0 1 1 0 110 1 1.1 0.9;",
  "2 1 20 5 0 0 1 1 0 110 1 1.1 0.9;",
  "3 1 10 2 0 0 1 1 0 20 1 1.1 0.9;",
];
const GEN = ["1 0 0 50 -50 1.02 100 1 100 0;"];
const BRANCH = ["1 2 0.01 0.05 0.02 100 0 0 0 0 1 -360 360;", "2 3 0.005 0.1 0 40 0 0 0.97 0 1 -360 360;"];

/** A case file with these rows, and more lines after them. The first row of a table is in the line after its name. */
function caseFile({ bus = BUS, gen = GEN, branch = BRANCH, more = [] as string[] } = {}): string {
  const table = (name: string, rows: string[]) => [`mpc.${name} = [`, ...rows, "];"];
  const tables = [...table("bus", bus), ...table("gen", gen), ...table("branch", branch)];
  return ["function mpc = small", "mpc.version = '2';", "mpc.baseMVA = 100;", ...tables, ...more].join("\n");
}

const problemWith = (text: string): string => {
  try {
    readGridFile(text);
  } catch (error) {
    if (error instanceof NetworkError) return error.message;
    throw error;
  }
  throw new Error("readGridFile should refuse this");
};
const namesIn = (items: ReadonlyArray<{ name?: string | undefined }> = []) => items.map(({ name }) => name);

describe("equipment", () => {
  test("is called by the numbers of its buses", () => {
    const { grid, notes } = readGridFile(
      caseFile({
        bus: [...BUS, "7 1 0 0 1 -4 1 1 0 20 1 1.1 0.9;"],
        gen: [...GEN, "1 5 0 9 -9 1.02 100 1 9 0;", "3 4 1 9 -9 1 100 1 9 0;"],
        branch: [...BRANCH, BRANCH[0], "3 7 0.1 0.2 0 0 0 0 1 0 1;", BRANCH[1], BRANCH[0]],
        more: ["mpc.bus_name = { 'North 100% (old); a'; 'Mill'; ''; 'Mill' };"],
      }),
    );
    expect(grid.name).toBe("small");
    expect(namesIn(grid.buses)).toEqual(["bus 1 (North 100% (old); a)", "bus 2 (Mill)", "bus 3", "bus 7 (Mill)"]);
    expect(namesIn(grid.lines)).toEqual(["line 1-2", "line 1-2 (2)", "line 3-7", "line 1-2 (3)"]);
    expect(namesIn(grid.transformers)).toEqual(["transformer 2-3", "transformer 2-3 (2)"]);
    expect(namesIn(grid.externalGrids)).toEqual(["generator at bus 1"]);
    expect(namesIn(grid.generators)).toEqual(["generator at bus 1 (2)"]);
    expect(namesIn(grid.staticGenerators)).toEqual(["generator at bus 3"]);
    expect(namesIn(grid.loads)).toEqual(["load at bus 2", "load at bus 3"]);
    expect(grid.shunts).toEqual([{ name: "shunt at bus 7", bus: "bus 7 (Mill)", pMw: 1, qMvar: 4 }]);
    expect(notes).toEqual([
      'gen "generator at bus 1": calculated as an external grid, because it covers whatever power is missing (reference bus).',
      'Equipment is called by the numbers of its buses, such as "line 1-2", "transformer 2-3" and "load at bus 2".',
      "The file has no lengths. Each line counts as 1 km, with the values of the whole line.",
      "The ratios of transformers are given as tap positions in steps of 1%, so a ratio of 0.97 is tapPos -3.",
    ]);
  });

  test("a long name with line breaks cannot fill a chat", () => {
    const { grid } = readGridFile(caseFile({ more: [`mpc.bus_name = { 'A\tB'; '${"long ".repeat(500)}'; 'C' };`] }));
    expect(namesIn(grid.buses).map((name) => name!.length)).toEqual([11, 100, 9]);
    expect(grid.buses[0].name).toBe("bus 1 (A B)");
  });

  test("has the ratings of the file, and none where it says 0", () => {
    const { grid } = readGridFile(caseFile({ branch: [...BRANCH, "1 2 0.01 0.05 0 0 0 0 0 0 1;", "2 3 0.005 0.1 0 0 0 0 0 0 1;"] }));
    expect(grid.lines!.map(({ maxIKa }) => maxIKa)).toEqual([expect.closeTo(100 / Math.sqrt(3) / 110, 12), undefined]);
    expect(grid.transformers!.map(({ snMva }) => snMva)).toEqual([40, 9999]);
  });
});

describe("notes", () => {
  const notesOn = (file: Parameters<typeof caseFile>[0]): string => readGridFile(caseFile(file)).notes.join("\n");

  test("on voltages that are missing", () => {
    const without = (rows: string[]) => rows.map((row) => row.replace(/1 1 0 \d+ 1/, "1 1 0 0 1"));
    expect(notesOn({ bus: without(BUS) })).toContain("The file gives no voltage in kV for any bus. powerlib takes 100 kV, so currents in kA mean nothing there.");
    expect(notesOn({ bus: [...BUS, ...without(["4 1 0 0 0 0 1 1 0 20 1 1.1 0.9;"])] })).toContain("The file gives no voltage in kV for 1 of 4 buses.");
  });

  test("on what is left out", () => {
    const dcLine = (status: number) => `mpc.dcline = [ 1 3 ${status} 10 9 0 0 1 1 0 20 -9 9 -9 9 0 0 ];`;
    expect(notesOn({ more: [dcLine(1)] })).toContain("DC line 1-3: left out, as in MATPOWER unless toggle_dcline is on.");
    expect(notesOn({ more: [dcLine(0)] })).not.toContain("DC line");
    const tables = ["mpc.gencost = [2 0 0 3 1 1 1];", "mpc.if.map = [1 1];", "mpc.storage = [1 2 3];", "mpc.phases.a = {'x'};", "Sbase = 5;"];
    expect(notesOn({ more: tables })).toMatch(/\nTables that powerlib does not know are left out: "storage" and "phases"\.$/);
  });
});

describe("code after the tables", () => {
  const change = (...more: string[]) => readGridFile(caseFile({ more })).grid;

  test("is calculated as in MATLAB", () => {
    const constants = "define_constants;";
    expect(change(constants, "mpc.bus(:, PD) = 2 * mpc.bus(:, PD) - 3^2 / -9;").loads!.map(({ pMw }) => pMw)).toEqual([1, 41, 21]);
    expect(change("mpc.bus(:, 3:4) = mpc.bus(:, 3:4) / 1e3;").loads).toMatchObject([{ pMw: 0.02, qMvar: 0.005 }, { pMw: 0.01, qMvar: 0.002 }]);
    expect(change(constants, "mpc.bus(:, [PD QD]) = mpc.bus(:, [QD, PD]);").loads).toMatchObject([{ pMw: 5, qMvar: 20 }, { pMw: 2, qMvar: 10 }]);
    expect(change(constants, "pf = 0.8; mpc.bus(2, QD) = mpc.bus(2, PD) * tan(acos(pf));").loads![0].qMvar).toBeCloseTo(15, 12);
    expect(change("[A, B, C, NONE, BUS_I, TYPE, P] = idx_bus;", "mpc.bus(3, P) = -(1 + 1);").loads![1].pMw).toBe(-2);
    expect(change("x = 1;", "if x", "  mpc.bus(2, 3) = 7;", "end").loads![0].pMw).toBe(7);
    expect(change("x = 0;", "if x", "  k = find(mpc.gen(:, 1));", "end").loads![0].pMw).toBe(20);
  });

  test.each([
    ["a function that powerlib does not know", "mpc = scale_load(2, mpc);"],
    ["another table that is added", "mpc.bus = [mpc.bus; mpc.bus];"],
    ["a table that is turned around", "mpc.bus = [1 2; 3 4]';"],
    ["a column in place of a number", "x = mpc.bus(:, 3);"],
    ["a column that the table does not have", "mpc.bus(:, 40) = 1;"],
    ["a row that the table does not have", "mpc.bus(4, 3) = 1;"],
    ["a condition on something unknown", "if exist('x') \n mpc.bus(2, 3) = 7; \n end"],
    ["a loop inside a condition that does not hold", "x = 0; if x \n for k = 1:3 \n end \n end"],
    ["a formula that is not complete", "x = 3 *;"],
  ])("is refused with its line if it has %s", (_what, code) => {
    const text = caseFile({ more: ["", "% a comment", code] });
    const line = text.split("\n").findIndex((row) => row === "% a comment") + 2;
    expect(problemWith(text)).toMatch(new RegExp(`^powerlib does not understand the MATLAB code in line ${line} of this file\\. .*savecase`));
  });

  test("also counts the lines of comments and of rows that go on in the next line", () => {
    const bus = ["1 3 0 0 0 0 1 1 0 ... the voltage follows", " 110 1 1.1 0.9;", ...BUS.slice(1)];
    const text = caseFile({ bus, more: ["%{", "mpc.bus = [];", "%}", "x = magic(4);"] });
    expect(problemWith(text)).toContain(`in line ${text.split("\n").length} of this file`);
  });
});

describe("a file is refused", () => {
  test.each([
    ["without baseMVA", caseFile().replace(/^mpc\.baseMVA.*$/m, ""), "baseMVA is missing in this file."],
    ["with a row that is too short", caseFile({ gen: [...GEN, "2 1 1"] }), 'Row 2 of the table "gen" has 3 columns instead of at least 8.'],
    ["with a bus number that is used twice", caseFile({ bus: [...BUS, BUS[1]] }), 'The table "bus" has more than one row for bus 2.'],
    ["with a line to nowhere", caseFile({ branch: ["1 9 0.01 0.05 0 0 0 0 0 0 1;"] }), 'branch "transformer 1-9": refers to bus 9, which is not in the file.'],
    ["with a word in a table", caseFile({ bus: [...BUS.slice(0, 2), BUS[2].replace("10", "ten")] }), "MATLAB code in line 7 of this file"],
  ])("%s", (_what, text, message) => {
    expect(problemWith(text)).toContain(message);
  });

  test("if it is something else in MATLAB's language", () => {
    expect(problemWith("function y = f(x)\ny = x + 1;\n")).toMatch(/^This is not a grid file that powerlib can read\..* case files of MATPOWER \(\.m\)\.$/);
  });
});

test("line endings of Windows and old Macs, and a byte order mark", () => {
  const expected = readGridFile(caseFile());
  expect(readGridFile(`\uFEFF${caseFile().replaceAll("\n", "\r\n")}`)).toEqual(expected);
  expect(readGridFile(caseFile().replaceAll("\n", "\r"))).toEqual(expected);
});

test("without a generator at the reference bus, the first bus with a fixed voltage takes over", () => {
  const bus = [BUS[0], BUS[1].replace("2 1", "2 2"), BUS[2].replace("3 1", "3 2")];
  const gen = ["3 4 0 9 -9 1 100 1 9 0;", "2 4 0 9 -9 1.01 100 1 9 0;", "1 0 0 9 -9 1 100 0 9 0;"];
  const { grid } = readGridFile(caseFile({ bus, gen }));
  expect(grid.externalGrids).toMatchObject([{ name: "generator at bus 2", vmPu: 1.01 }]);
  expect(runPowerFlow(Network.fromJSON(grid)).converged).toBe(true);
});
