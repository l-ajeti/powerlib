import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type Fault, type GridInput, Network, NetworkError, readGridFile, runShortCircuit, type ShortCircuitOptions,
  type ShortCircuitSummaryOptions, summarizeShortCircuit,
} from "powerlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "./client.ts";
import { GUIDE } from "./setup-guide.ts";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
/** The server runs in the folder with these files, so their names are enough. */
const FILES = new URL("../evals/files/", import.meta.url);

/** A power station with one generator, a second generator at the busbar, and a factory with a motor. */
const PLANT: GridInput = {
  buses: [
    { name: "Station", vnKv: 110 }, { name: "Busbar", vnKv: 20 }, { name: "Terminals", vnKv: 10.5 }, { name: "Factory", vnKv: 0.4 },
  ],
  externalGrids: [{ name: "Grid", bus: "Station" }],
  transformers: [
    { name: "T1", hvBus: "Station", lvBus: "Busbar", stdType: "40 MVA 110/20 kV" },
    { name: "T2", hvBus: "Busbar", lvBus: "Factory", stdType: "0.63 MVA 20/0.4 kV" },
    { name: "TG", hvBus: "Busbar", lvBus: "Terminals", snMva: 12, vnHvKv: 20, vnLvKv: 10.5, vkPercent: 8, vkrPercent: 0.6 },
  ],
  generators: [
    { name: "Unit 1", bus: "Terminals", pMw: 8, powerStationTrafo: "TG" }, { name: "Unit 2", bus: "Busbar", pMw: 2, snMva: 3 },
  ],
  motors: [{ name: "Pump", bus: "Factory", pnMechMw: 0.2, cosPhi: 0.86, efficiencyPercent: 94 }],
  loads: [{ name: "Hall", bus: "Factory", pMw: 0.2, qMvar: 0.05 }],
};
const DATA = {
  externalGrids: [{ name: "Grid", sScMaxMva: 3000 }],
  generators: [{ name: "Unit 1", snMva: 10 }, { name: "*", xdssPu: 0.18 }],
  motors: [{ name: "Pump", lrcPu: 6 }],
};

/** What the library says about these kinds of fault. */
function answerOf(
  grid: GridInput, faults: readonly Fault[], options: ShortCircuitOptions = {}, summary: ShortCircuitSummaryOptions = {},
): string {
  const network = Network.fromJSON(grid);
  return summarizeShortCircuit(network, faults.map((fault) => runShortCircuit(network, { ...options, fault })), summary);
}

/** What the library wants to know before it can say anything about faults to earth. */
function missingIn(grid: GridInput, options: ShortCircuitOptions = {}): readonly string[] {
  try {
    runShortCircuit(Network.fromJSON(grid), { ...options, fault: "1ph" });
  } catch (error) {
    if (error instanceof NetworkError) return error.problems;
  }
  throw new Error("Something should be missing");
}

/** A street with one cable, behind a transformer that supplies it from the 20 kV grid. */
const STREET: GridInput = {
  buses: [{ name: "Station", vnKv: 20 }, { name: "Busbar", vnKv: 0.4 }, { name: "End", vnKv: 0.4 }],
  externalGrids: [{ name: "Grid", bus: "Station", sScMaxMva: 250, sScMinMva: 200, rxMax: 0.1 }],
  transformers: [{ name: "T", hvBus: "Station", lvBus: "Busbar", stdType: "0.4 MVA 20/0.4 kV" }],
  lines: [{ name: "Cable", fromBus: "Busbar", toBus: "End", lengthKm: 0.32, stdType: "NAYY 4x150 SE", endtempDegree: 80 }],
};

describe("a conversation about short circuits", () => {
  let client: Client;
  beforeAll(async () => {
    client = await Client.start("2025-11-25", process.execPath, [SERVER], fileURLToPath(FILES));
  });
  afterAll(() => client.stop());

  const ask = async (args: object, isRefused = false, tool = "run_short_circuit"): Promise<string> => {
    const { text, isError } = await client.call(tool, args);
    if (isError !== isRefused) throw new Error(text);
    return text;
  };
  const idIn = (text: string): string => /grid-[0-9a-f]{10}/.exec(text)![0];

  test("finds out whether switchgear can take the currents in a file", async () => {
    const switchgear = [{ ikKa: 16, ipKa: 40 }];
    const text = await ask({ gridFile: "town.json", switchgear });
    expect(text).toMatch(/^gridId: grid-\w+\nFrom town\.json: 15 buses \(110 and 20 kV\), /);
    // pandapower gives 26.254, 64.815 and 26.698 kA at Bus 0, and 6.541, 17.966 and 7.159 kA at Bus 1.
    expect(text).toContain(`
Switchgear:
- 110 kV, 16 kA for 1 s (assumed) and a peak of 40 kA: NOT enough for Bus 0 (Ik'' 26.25, Ith 26.7, ip 64.82 kA).
- 20 kV, 16 kA for 1 s (assumed) and a peak of 40 kA: enough at all 14 buses. The highest is Bus 1 (Ik'' 6.541, Ith 7.159, ip 17.97 kA), 44.9% of what it can take.
`);
    // The file does not say how its transformers are connected.
    expect(text).toContain("\nFaults to earth are not included, because data is missing. ");
    const { grid } = readGridFile(readFileSync(new URL("town.json", FILES), "utf8"));
    expect(text.endsWith(`\n${answerOf(grid, ["3ph"], {}, { switchgear, missing: missingIn(grid) })}`)).toBe(true);

    const gridId = idIn(text);
    expect(await ask({ gridId, case: "min", tkS: 0.5, show: ["buses"] })).toBe(
      `gridId: ${gridId}\n${answerOf(grid, ["2ph"], { case: "min", tkS: 0.5 }, { missing: missingIn(grid) })}`,
    );
  });

  test("always hears about faults to earth, which decide whether a fuse trips", async () => {
    const text = await ask({ grid: STREET, case: "min" });
    expect(text).toBe(`gridId: ${idIn(text)}\n${answerOf(STREET, ["2ph", "1ph"], { case: "min" })}`);
    // By hand, in ohm at 0.4 kV: the grid, the transformer, and 320 m of cable at 80 degrees Celsius.
    const zGrid = (400 / 200) * (0.4 / 20) ** 2;
    const [rT, xT] = [0.0057, Math.sqrt(0.024 ** 2 - 0.0057 ** 2)];
    const [rCable, xCable] = [0.32 * 0.208 * 1.24, 0.32 * 0.08];
    const [r1, x1] = [zGrid * (0.1 / Math.hypot(1, 0.1)) + rT + rCable, zGrid / Math.hypot(1, 0.1) + xT + xCable];
    const twoPhases = (0.9 * 0.4) / 2 / Math.hypot(r1, x1);
    // To earth, the current does not pass the grid, and comes back through the fourth conductor.
    const toEarth = (Math.sqrt(3) * 0.9 * 0.4) / Math.hypot(2 * r1 + rT + 4 * rCable, 2 * x1 + 0.95 * xT + 4 * xCable);
    expect([twoPhases, toEarth].map((ka) => ka.toFixed(3))).toEqual(["1.776", "1.115"]);
    expect(GUIDE).toContain("Between two phases, 1,776 A flow there, but from one phase to earth only 1,115 A.");
    expect(text).toMatch(/\nBetween two phases:\n.*\n- 0\.4 kV, 2 buses: from 1\.776 kA at End to /);
    expect(text).toMatch(/\nFrom one phase to earth:\n.*\n- 0\.4 kV, 2 buses: from 1\.115 kA at End to /);
    // What is missing only matters at 20 kV, and the answer says so.
    expect(text).toMatch(/\nMissing data for faults to earth at Station:\n- External grid "Grid": x0xMax is missing, .*\n\nAssumed/);
    expect(text).toMatch(/\nEnd, 0\.4, 1\.776, .*, 1\.115\n/);
  });

  test("hears that switchgear cannot take a fault to earth, although it can take three phases", async () => {
    const board: GridInput = {
      ...STREET,
      transformers: [{ name: "T", hvBus: "Station", lvBus: "Busbar", stdType: "0.63 MVA 20/0.4 kV" }],
    };
    const text = await ask({ grid: board, switchgear: [{ vnKv: 0.4, ikKa: 16, ipKa: 40 }] });
    // By hand again. A current to earth ends in the delta winding, so the grid stands in its way less than for three phases.
    const zGrid = ((1.1 * 400) / 250) * (0.4 / 20) ** 2;
    const [zT, rT] = [6, 1.206].map((percent) => ((percent / 100) * 0.4 ** 2) / 0.63);
    const xT = Math.sqrt(zT ** 2 - rT ** 2);
    const correction = (0.95 * 1.1) / (1 + (0.6 * xT * 0.63) / 0.4 ** 2);
    const [r1, x1] = [zGrid * (0.1 / Math.hypot(1, 0.1)) + correction * rT, zGrid / Math.hypot(1, 0.1) + correction * xT];
    const threePhases = (1.1 * 0.4) / Math.sqrt(3) / Math.hypot(r1, x1);
    const toEarth = (Math.sqrt(3) * 1.1 * 0.4) / Math.hypot(2 * r1 + correction * rT, 2 * x1 + 0.95 * correction * xT);
    expect([threePhases, toEarth].map((ka) => ka.toFixed(2))).toEqual(["15.80", "16.28"]);
    expect(text).toMatch(
      /\n- 0\.4 kV, 16 kA for 1 s \(assumed\) and a peak of 40 kA: NOT enough at 1 of 2 buses: Busbar \(one phase to earth: Ik'' 16\.28, /,
    );
    expect(text).toMatch(/\nBusbar, 0\.4, 15\.8, .*, 16\.28\n/);
  });

  test("hears about faults from two phases to earth where they are the worst", async () => {
    const station = (r0x0Max: number): GridInput => ({
      buses: [{ name: "Station", vnKv: 110 }],
      externalGrids: [{ name: "Grid", bus: "Station", sScMaxMva: 5000, rxMax: 0, x0xMax: 1, r0x0Max }],
    });
    const threePhases = 5000 / (Math.sqrt(3) * 110);
    const switchgear = [{ ikKa: 28 }];
    const usual = await ask({ grid: station(0), switchgear });
    expect(usual).toBe(`gridId: ${idIn(usual)}\n${answerOf(station(0), ["3ph", "1ph"], {}, { switchgear })}`);
    expect(usual).toContain("enough for Station (Ik'' 26.24, ");
    // By hand, in units of the reactance: Z = j and Z0 = 1 + j. The formulas are in docs/modelling.md.
    const worst = (threePhases * Math.sqrt(3) * Math.hypot(1 + Math.sqrt(3) / 2, 1 + 1 / 2)) / Math.hypot(2, 3);
    expect(worst.toFixed(2)).toBe("30.18");
    const text = await ask({ grid: station(1), switchgear });
    expect(text).toMatch(/^.*\nThe highest .*, for faults between three phases, from one phase to earth and between two phases and earth\./);
    expect(text).toContain("NOT enough for Station (two phases to earth: Ik'' 30.18, ");
    expect(text).toMatch(/\nStation, 110, 26\.24, .*, 5000, .*, 30\.18$/);
  });

  test("can ask for any kind of fault, and still gets the others", async () => {
    const gridId = idIn(await ask({ grid: STREET }));
    const answer = async (args: object): Promise<string> => (await ask({ gridId, ...args })).split("\n").slice(1).join("\n");
    expect(await answer({ fault: "1ph" })).toBe(answerOf(STREET, ["1ph", "3ph"]));
    expect(await answer({ fault: "2ph-earth", case: "min" })).toBe(answerOf(STREET, ["2ph-earth", "2ph", "1ph"], { case: "min" }));
    expect(await answer({ fault: "3ph", case: "min" })).toBe(answerOf(STREET, ["3ph", "2ph", "1ph"], { case: "min" }));
    // Without the data for them, the others still come.
    const text = await ask({ gridFile: "town.json", fault: "1ph" });
    expect(text).toContain(", for faults between three phases. No warnings.\nFaults to earth are not included, because data is missing.");
  });

  test("gets only the buses it asks for, and the data of other equipment", async () => {
    const grid: GridInput = { ...STREET, loads: [{ name: "End", bus: "End", pMw: 0.05 }], switches: [{ name: "S", bus: "End", line: "Cable", closed: true }] };
    const gridId = idIn(await ask({ grid }));
    const answer = async (args: object): Promise<string> => (await ask({ gridId, ...args })).split("\n").slice(1).join("\n");
    const faults: Fault[] = ["3ph", "1ph"];
    // A load has the same name as its bus, but this is about the current.
    expect(await answer({ show: ["End"] })).toBe(answerOf(grid, faults, {}, { show: ["End"] }));
    expect(await answer({ show: ["End"] })).toMatch(/\nbus, voltage kV, .*\nEnd, 0\.4, [^\n]*$/);
    const cable = `{"lines":[${JSON.stringify(Network.fromJSON(grid).toJSON().lines![0])}],"switches":[${JSON.stringify(grid.switches![0])}]}`;
    expect(await answer({ show: ["Cable", "Busbar"] })).toBe(
      `${answerOf(grid, faults, {}, { show: ["Busbar"] })}\n\nIn the grid:\n${cable}`,
    );
    const lists = await answer({ show: ["generators", "loads", "Endd"] });
    expect(lists).toContain('\n\nThere is no bus named "Endd". Closest names: "End", ');
    expect(lists).toMatch(/\n\nexternalGrids in the grid, in the given order:\nname, bus, .*\nGrid, Station, .*\n\nThe grid has no generators\.\n\nloads in the grid, /);

    // For the lowest currents, the open end of a line has a row of its own.
    const changes = { switches: [{ name: "S", closed: false }] };
    const open: GridInput = { ...grid, switches: [{ ...grid.switches![0], closed: false }] };
    const lowest = (await answer({ changes, case: "min", show: ["Cable"] })).split("closed true -> false.\n")[1];
    expect(lowest).toBe(answerOf(open, ["2ph", "1ph"], { case: "min" }, { show: ["Cable"] }));
    expect(lowest).toMatch(/\nopen end of Line "Cable" at End, 0\.4, [^\n]*$/);
    expect(await answer({ changes, show: ["Cable"] })).toMatch(/\n\nIn the grid:\n\{"lines":\[/);
  });

  test("goes on with the same grid in the other tool", async () => {
    const powerFlow = await ask({ gridFile: "town.json" }, false, "run_power_flow");
    const text = await ask({ gridId: idIn(powerFlow), changes: { externalGrids: [{ name: "*", sScMaxMva: 6000 }] } });
    expect(text).toMatch(/\nChanges:\n- Every external grid \(1\): sScMaxMva 5000 -> 6000\.\n/);
    expect(await ask({ gridId: idIn(text) }, false, "run_power_flow")).toContain("\nSolved, no warnings.");
  });

  test("hears about all missing data at once, and that only the user can have it", async () => {
    const text = await ask({ grid: PLANT }, true);
    const gridId = idIn(text);
    expect(text).toBe(`Nothing was calculated, because of missing data:
- External grid "Grid": sScMaxMva is missing, the highest short-circuit power of that grid in MVA. Its operator knows it.
- Generator "Unit 1": snMva and xdssPu are missing, its rated power in MVA and its subtransient reactance in per unit, such as 0.2. Its nameplate and data sheet have them.
- Generator "Unit 2": xdssPu is missing, its subtransient reactance in per unit, such as 0.2. Its data sheet has it.
- Motor "Pump": lrcPu is missing, its starting current divided by its rated current, which is usually 4 to 8. Its data sheet has it.
The grid is kept as ${gridId}. Ask the user for what is missing, and do not make it up, because the currents depend on it. Then send only what is new, as changes to this grid. With the name "*", a value counts for a whole list.`);

    const answer = await ask({ gridId, changes: DATA });
    const grid = {
      ...PLANT,
      externalGrids: [{ ...PLANT.externalGrids![0], sScMaxMva: 3000 }],
      generators: [{ ...PLANT.generators![0], snMva: 10, xdssPu: 0.18 }, { ...PLANT.generators![1], xdssPu: 0.18 }],
      motors: [{ ...PLANT.motors![0], lrcPu: 6 }],
    };
    // What is missing only for faults to earth does not stop the others.
    expect(answer.split('- Motor "Pump": lrcPu unset -> 6.\n')[1]).toBe(answerOf(grid, ["3ph", "1ph"]));
    expect(answer).toContain(
      `
Missing data for faults to earth at Station, Busbar and Terminals:
- Transformer "TG": vectorGroup is missing, how its windings are connected, such as "Dyn5". Its nameplate has it.
- External grid "Grid": x0xMax is missing, `,
    );
    // The lowest current does without the motor, but needs another value of the grid.
    const lowest = await ask({ gridId: idIn(answer), case: "min" }, true);
    expect(lowest.match(/^- .*/gm)).toEqual([
      '- External grid "Grid": sScMinMva is missing, the lowest short-circuit power of that grid in MVA. Its operator knows it.',
    ]);
  });

  test("gets the current of wind turbines, for which it needs data from their makers", async () => {
    const turbines = [
      { name: "Old turbines", bus: "Busbar", pMw: 3, snMva: 4, generatorType: "async" },
      { name: "New turbines", bus: "Busbar", pMw: 8, snMva: 10, generatorType: "async_doubly_fed" },
    ] as const;
    const farm = { ...PLANT, generators: [], motors: [], externalGrids: [{ name: "Grid", bus: "Station", sScMaxMva: 3000 }] };
    const refused = await ask({ grid: { ...farm, staticGenerators: turbines } }, true);
    expect(refused.match(/^- Static .*/gm)).toEqual([
      expect.stringMatching(/^- Static generator "Old turbines": lrcPu is missing, /),
      expect.stringMatching(/^- Static generator "New turbines": maxIkKa is missing, /),
    ]);
    const data = [{ name: "Old turbines", lrcPu: 6 }, { name: "New turbines", maxIkKa: 2.2 }];
    const answer = await ask({ gridId: idIn(refused), changes: { staticGenerators: data } });
    const grid = { ...farm, staticGenerators: turbines.map((turbine, i) => ({ ...turbine, ...data[i] })) };
    expect(answer.split("maxIkKa unset -> 2.2.\n")[1]).toBe(answerOf(grid, ["3ph", "1ph"]));
    expect(answer).toMatch(/\n- 1\.7 as kappa, .*, for Static generator "New turbines"/);
  });

  test("hears whether data is missing, wrong or both", async () => {
    const wrong = {
      ...PLANT,
      externalGrids: [{ name: "Grid", bus: "Station", sScMaxMva: 100, sScMinMva: 200 }],
      generators: [],
      motors: [{ ...PLANT.motors![0], lrcPu: 6 }],
    };
    const refused = await ask({ grid: wrong }, true);
    expect(refused).toMatch(/^Nothing was calculated, because of mistakes in the grid:\n- .* sScMinMva is 200, above sScMaxMva with 100\.\n/);
    expect(refused).toMatch(/Send only the corrections, as changes to it\.$/);
    // The other currents would still be right, but such a mistake should not be missed.
    const inAmps = { ...STREET, externalGrids: [{ ...STREET.externalGrids![0], ik1MaxKa: 5000 }] };
    expect(await ask({ grid: inAmps }, true)).toMatch(
      /^Nothing was calculated, because of mistakes in the grid:\n- External grid "Grid": ik1MaxKa is 5000, .* It is in kA, so 5000 A is 5\.\n/,
    );
    const both = await ask({ grid: { ...wrong, motors: PLANT.motors } }, true);
    expect(both).toMatch(/^Nothing was calculated, because of missing data and mistakes:\n/);
    expect(await ask({ gridFile: "../../package.json" }, true)).toMatch(/cannot use package\.json:\n- This is not a grid file/);
  });

  test("hears about arguments that cannot be right", async () => {
    const gridId = idIn(await ask({ gridFile: "town.json" }));
    const refusal = async (args: object): Promise<string> => {
      const text = await ask({ gridId, ...args }, true);
      const [, problem] = /^Nothing was calculated, because of mistakes in the arguments:\n- (.*)\nThe grid is kept as /.exec(text)!;
      return problem;
    };
    expect(await refusal({ fault: "3p" })).toBe('The options: fault must be "3ph" or "2ph" or "2ph-earth" or "1ph", got "3p".');
    expect(await refusal({ case: "highest" })).toBe('The options: case must be "max" or "min", got "highest".');
    expect(await refusal({ lvTolPercent: 8 })).toBe("The options: lvTolPercent must be 6 or 10, got 8.");
    expect(await refusal({ switchgear: [{ vnKv: 24, ikKa: 16 }] })).toBe("switchgear[0]: no bus has a vnKv of 24. This grid has 110 and 20 kV.");
    expect(await refusal({ case: "min", switchgear: [{ ikKa: 16 }] })).toBe(
      'switchgear has to take the highest currents, so it only goes with case "max" and fault "3ph".',
    );
    expect(await ask({ gridId, switchgear: [16] }, true)).toBe('switchgear[0] must be an object such as {"vnKv": 20, "ikKa": 16, "ipKa": 40}.');
    expect(await ask({ gridId, outages: ["lines"] }, true)).toMatch(/^run_short_circuit has no argument outages\. The arguments are grid, /);
  });

  test("can send what models sometimes send: JSON as text, null, one item instead of a list", async () => {
    const usual = await ask({ gridFile: "town.json", switchgear: [{ vnKv: 20, ikKa: 16 }] });
    for (const switchgear of ['[{"vnKv": 20, "ikKa": 16}]', { vnKv: 20, ikKa: 16 }, [{ vnKv: 20, bus: null, ikKa: 16, tkS: null, ipKa: null }]]) {
      expect(await ask({ gridFile: "town.json", switchgear, case: null, fault: null, tkS: null, show: null, changes: null })).toBe(usual);
    }
    const more = await ask({ gridFile: "settlement.json", show: "Bus R10" });
    expect(more.split("\n").at(-1)).toMatch(/^Bus R10, 0\.4, /);
  });
});
