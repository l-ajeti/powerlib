import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type GridInput, Network, readGridFile, runShortCircuit, type ShortCircuitOptions, type ShortCircuitSummaryOptions,
  summarizeShortCircuit,
} from "powerlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "./client.ts";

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

const answerOf = (grid: GridInput, options?: ShortCircuitOptions, summary?: ShortCircuitSummaryOptions): string => {
  const network = Network.fromJSON(grid);
  return summarizeShortCircuit(network, runShortCircuit(network, options), summary);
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
    const { grid } = readGridFile(readFileSync(new URL("town.json", FILES), "utf8"));
    expect(text.endsWith(`\n${answerOf(grid, {}, { switchgear })}`)).toBe(true);

    const gridId = idIn(text);
    expect(await ask({ gridId, case: "min", tkS: 0.5, show: ["buses"] })).toBe(
      `gridId: ${gridId}\n${answerOf(grid, { case: "min", tkS: 0.5 })}`,
    );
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
    expect(answer.split('- Motor "Pump": lrcPu unset -> 6.\n')[1]).toBe(answerOf(grid));
    // The lowest current does without the motor, but needs another value of the grid.
    const lowest = await ask({ gridId: idIn(answer), case: "min" }, true);
    expect(lowest.match(/^- .*/gm)).toEqual([
      '- External grid "Grid": sScMinMva is missing, the lowest short-circuit power of that grid in MVA. Its operator knows it.',
    ]);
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
    const both = await ask({ grid: { ...wrong, motors: PLANT.motors } }, true);
    expect(both).toMatch(/^Nothing was calculated, because of missing data and mistakes:\n/);
    expect(await ask({ gridFile: "coast.json" }, true)).toMatch(/cannot use coast\.json:\n- svc "SVC Port Ellis"/);
  });

  test("hears about arguments that cannot be right", async () => {
    const gridId = idIn(await ask({ gridFile: "town.json" }));
    const refusal = async (args: object): Promise<string> => {
      const text = await ask({ gridId, ...args }, true);
      const [, problem] = /^Nothing was calculated, because of mistakes in the arguments:\n- (.*)\nThe grid is kept as /.exec(text)!;
      return problem;
    };
    expect(await refusal({ fault: "1ph" })).toBe('The options: faults to earth are not possible yet, only fault "3ph" and "2ph".');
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
