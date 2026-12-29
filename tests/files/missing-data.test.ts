import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  type ExternalGridInput, type GeneratorInput, Network, NetworkError, readGridFile, runShortCircuit,
} from "../../src/index.ts";

const FOLDER = new URL("../../mcp/evals/files/", import.meta.url);
const SOURCE: Partial<ExternalGridInput> = { sScMaxMva: 2000, sScMinMva: 1500, rxMax: 0.1 };

/** Real files hardly ever have data for faults to earth. This one gets at least what every short circuit needs. */
function gridIn(file: string, generator: Partial<GeneratorInput> = {}): Network {
  const { grid } = readGridFile(readFileSync(new URL(file, FOLDER), "utf8"));
  return Network.fromJSON({
    ...grid,
    externalGrids: grid.externalGrids!.map((item) => ({ ...SOURCE, ...item })),
    ...(grid.generators && { generators: grid.generators.map((item) => ({ ...generator, ...item })) }),
  });
}

/** What has to be known about an external grid. */
const askFor = (name: string): string =>
  `External grid "${name}": x0xMax is missing, the reactance of that grid for currents to earth divided by the usual one. ` +
  "Its operator knows it. The highest current from one line to earth there, ik1MaxKa, does as well.";

describe("files without data for faults to earth", () => {
  test.each([
    ["oberrhein.json", 110, `${askFor("External Grid 0")} The same goes for External grid "External Grid 1".`],
    ["village.json", 10, askFor("ext_grid 0")],
  ])("%s: only the grid at %d kV needs more", (file, vnKv, message) => {
    const network = gridIn(file);
    for (const extreme of ["max", "min"] as const) {
      const { buses, missing } = runShortCircuit(network, { fault: "1ph", case: extreme });
      expect(missing).toEqual([message]);
      const unknown = buses.filter(({ ikssKa }) => Number.isNaN(ikssKa)).map(({ id }) => network.buses.get(id));
      expect(unknown).toEqual([...network.buses].filter((bus) => bus.vnKv === vnKv));
      expect(unknown.length).toBeGreaterThan(0);
    }
    // With an answer to that, everything is known.
    for (const { id } of network.externalGrids) network.externalGrids.update(id, { x0xMax: 2 });
    const { buses, missing } = runShortCircuit(network, { fault: "1ph" });
    expect(missing).toEqual([]);
    expect(buses.filter(({ ikssKa }) => Number.isNaN(ikssKa))).toEqual([]);
  });

  test("region.json: nothing is known without the connections of the transformers", () => {
    const network = gridIn("region.json", { snMva: 60, xdssPu: 0.2 });
    const what = "vectorGroup is missing, how its windings are connected, such as";
    expect(() => runShortCircuit(network, { fault: "1ph" })).toThrow(
      new NetworkError([
        `Transformer "EHV-HV-Trafo": ${what} "Dyn5". Its nameplate has it. The same goes for Transformer "MV-LV-Trafo".`,
        `Three-winding transformer "HV-MV-MV-Trafo": ${what} "YNyn0d5". Its nameplate has it.`,
        askFor("External grid"),
      ]),
    );
    // The other currents still come.
    expect(runShortCircuit(network).buses.every(({ ikssKa }) => ikssKa > 0)).toBe(true);
  });
});
