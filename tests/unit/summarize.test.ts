import { describe, expect, test } from "vitest";
import { type GridInput, Network, runPowerFlow, summarize, type SummaryOptions } from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";
import { buildNetwork, readGrid } from "../reference/grid-file.ts";

function summaryOf(changes: object = {}, options?: SummaryOptions): string {
  const network = Network.fromJSON({ ...TOWN, ...changes } as GridInput);
  return summarize(network, runPowerFlow(network), options);
}

/** A feeder with as many villages as you like, which is too long to be shown in full. */
function feeder(count: number, options?: SummaryOptions): string {
  const buses = Array.from({ length: count + 1 }, (_, i) => ({ name: `Village ${i}`, vnKv: 20 }));
  const lines = buses.slice(1).map((bus, i) => ({
    name: `Cable ${i + 1}`, fromBus: buses[i].name, toBus: bus.name, lengthKm: 0.1, stdType: "NA2XS2Y 1x240 RM/25 12/20 kV" as const,
  }));
  const network = Network.fromJSON({ buses, externalGrids: [{ bus: "Village 0" }], lines, loads: [{ bus: buses[count].name, pMw: 4 }] });
  return summarize(network, runPowerFlow(network), options);
}

describe("a solved grid", () => {
  test("is shown in full when it is small", () => {
    expect(summaryOf()).toBe(`Solved, no warnings.

Voltage: from 0.981 pu (0.3924 kV) at Mill to 1.020 pu (112.2 kV) at National grid. All are within 0.9 to 1.1 pu.
Loading: all below 100%, highest Transformer "Main transformer" 39.5%, Line "Street cable" 27.8% and Line "Solar cable" 27.0%.
Losses: 0.0617 MW, 0.771% of the power fed in. Loads draw 4.05 MW.
External grid "Supply" receives 3.89 MW and supplies 9.29 Mvar.
Generator "Power plant" supplies 5 MW and receives 8.77 Mvar.

bus, voltage pu, angle degrees, net load MW, net load Mvar
National grid, 1.0200, 0.00, 3.888, -9.286
Substation, 1.0100, -148.91, -5, 7.751
Market, 0.9986, -149.08, 4, 1.2
Solar park, 1.0056, -148.87, -3, 0
Station, 0.9952, 60.51, 0, 0
Mill, 0.9809, 60.37, 0.05, 0.01

line, loading %, current kA, MW and Mvar into the from end, losses MW
Overhead line, 9.4, 0.04401, 1.082, 1.085, 0.008972
Solar cable, 27.0, 0.08621, -2.979, -0.1303, 0.02064
Street cable, 27.8, 0.07503, 0.0507, 0.01027, 0.0007025

transformer, loading %, MW and Mvar into the high-voltage side, losses MW
Main transformer, 39.5, -3.888, 9.286, 0.0299
Local transformer, 13.3, 0.05214, 0.01067, 0.00144`);
  });

  test("starts with the warnings", () => {
    const lines = TOWN.lines.map((line) => ({ ...line, maxIKa: line.maxIKa * 1000 }));
    expect(summaryOf({ lines }).split("\n").slice(0, 4)).toEqual([
      "Solved, but check this before you trust the numbers:",
      '- Line "Overhead line": maxIKa is 470. It is in kA, so 470 A is 0.47.',
      '- Line "Solar cable": maxIKa is 319. It is in kA, so 319 A is 0.319.',
      '- Line "Street cable": maxIKa is 270. It is in kA, so 270 A is 0.27.',
    ]);
  });

  test("says where sources without a name are, and skips the ones that are off", () => {
    const externalGrids = [{ bus: "National grid" }, { bus: "Substation", inService: false }];
    const generators = [{ bus: "Mill", pMw: 0.04, vmPu: 1 }, { name: "Spare", bus: "Mill", pMw: 1, vmPu: 1, inService: false }];
    const text = summaryOf({ externalGrids, generators });
    expect(text.match(/^.*?(?= (supplies|receives) \d)/gm)).toEqual(["External grid 0 (at National grid)", "Generator 0 (at Mill)"]);
  });

  test("names what is outside its limits", () => {
    const text = summaryOf({ loads: [{ bus: "Mill", pMw: 0.25, qMvar: 0.1 }, { bus: "Market", pMw: 4 }] });
    expect(text).toContain("Outside 0.9 to 1.1 pu: Mill.");
    expect(text).toMatch(/Loading: 1 above 100%, Line "Street cable" 1\d\d\.\d%\./);
  });

  test("says what has no supply, no limit or is out of service", () => {
    const [overhead, solar, street] = TOWN.lines;
    const text = summaryOf({ lines: [{ ...overhead, maxIKa: undefined }, solar, { ...street, inService: false }] });
    expect(text).toContain('- Bus "Mill": no voltage, because this is cut off from every external grid. 0.05 MW of load there gets no power.');
    expect(text).toContain("Unknown for 1 line without maxIKa.");
    expect(text).toContain("\nMill, no voltage\n");
    expect(text).toContain("\nOverhead line, unknown, 0.04");
    expect(text).toContain("\nStreet cable, out of service\n");
  });

  test("shows where a switch is open, and what has no voltage because of it", () => {
    const switches = [{ bus: "Station", transformer: "Local transformer", closed: false }];
    const text = summaryOf({ switches });
    expect(text).toMatch(/\nLocal transformer, 0\.\d, .*, open at Station$/);
    expect(text).toContain("\nStation, no voltage\nMill, no voltage\n");
    expect(text).toContain("\nStreet cable, no voltage\n");
  });

  test("shows external grids and generators as a table on request", () => {
    expect(summaryOf({}, { show: ["sources"] })).toMatch(/\n\nsource, MW and Mvar supplied\nSupply, -3\.888, 9\.286\nPower plant, 5, -8\.771$/);
    expect(summaryOf({}, { show: ["Supply"] })).toMatch(/\n\nsource, MW and Mvar supplied\nSupply, -3\.888, 9\.286$/);
  });

  test("does not take stand-in limits for real ones", () => {
    const { network, options } = buildNetwork(readGrid("case118"));
    const text = summarize(network, runPowerFlow(network, { ...options, checks: false }));
    expect(text).toContain("Loading: unknown, because nothing has a limit (maxIKa of lines, snMva of transformers).");
    expect(text).toMatch(/All 53 generators together: supplies 3,8\d0 MW and /);
    expect(text.length).toBeLessThan(500);
  });
});

describe("a grid that is too large to be shown in full", () => {
  test("shows only what stands out", () => {
    const text = feeder(40);
    expect(text).toContain("Voltage: from 0.995 pu (19.9 kV) at Village 40 to 1.000 pu (20 kV) at Village 0.");
    expect(text.split("\n")).toHaveLength(6);
  });

  test("shows a table or single items on request", () => {
    expect(feeder(40, { show: ["buses"] })).toMatch(/\nbus, voltage pu, .*\nVillage 0, 1\.0000, .*\n(.*\n){38}Village 39, .*\nVillage 40, 0\.99/);
    const [, row] = feeder(40, { show: ["Cable 7"] }).split("\nline, loading %, current kA, MW and Mvar into the from end, losses MW\n");
    expect(row).toMatch(/^Cable 7, 27\.\d, 0\.11\d+, 4\.0\d+, .*$/);
    expect(feeder(40, { show: ["lines", "Cable 7"] }).match(/^Cable 7,/gm)).toHaveLength(1);
    expect(feeder(40, { show: ["Cabel 7"] })).toContain('There is no bus, line, transformer or source named "Cabel 7". Closest names: "Cable 7"');
    // Several names share a table, in the order of the grid.
    const several = feeder(40, { show: ["Cable 9", "Village 3", "Cable 7", "Cabel 7", "Cable 9"] }).split("\n\n").slice(2);
    expect(several.map((part) => part.split("\n").map((line) => line.split(/, |\./)[0]))).toEqual([
      ["bus", "Village 3"], ["line", "Cable 7", "Cable 9"], ['There is no bus'],
    ]);
  });

  test("shows the most important rows of a very long table", () => {
    const text = feeder(150, { show: ["buses"] });
    expect(text).toContain("The 100 of 151 furthest from 1 pu. Ask for others by name.");
    expect(text).toContain("\nVillage 150, 0.98");
    expect(text).not.toContain("\nVillage 1, ");
  });
});

test("a grid without a solution gets the reason, and other warnings only once", () => {
  const loads = [{ name: "Town load", bus: "Market", pMw: 4000 }];
  const lines = TOWN.lines.map((line) => (line.name === "Solar cable" ? { ...line, maxIKa: 319 } : line));
  const [reason, ...others] = summaryOf({ loads, lines }).split("\n");
  // The limit is wrong as well, but it cannot be the cause, because it does not change the voltages.
  expect(reason).toMatch(/^No solution\. The grid can carry only about 1\.\d% of this load \(4,000 MW, 3,990 MW of it from external grids\)\. .* Probable cause: Load "Town load": .* 4000 kW is 4\.$/);
  expect(others).toEqual(["Also check:", '- Line "Solar cable": maxIKa is 319. It is in kA, so 319 A is 0.319.']);
});
