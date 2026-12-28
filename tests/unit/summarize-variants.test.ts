import { describe, expect, test } from "vitest";
import {
  changeGrid, type GridChanges, type GridInput, Network, runPowerFlow, summarizeVariants, type Variant,
} from "../../src/index.ts";

const LINE = { rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 };
/** A ring from the station to two villages and back. */
const RING: GridInput = {
  frequencyHz: 50,
  buses: ["Station", "North", "South"].map((name) => ({ name, vnKv: 20 })),
  externalGrids: [{ name: "Supply", bus: "Station", vmPu: 1.02 }],
  lines: [
    { name: "To North", fromBus: "Station", toBus: "North", lengthKm: 5, ...LINE },
    { name: "Between", fromBus: "North", toBus: "South", lengthKm: 5, ...LINE },
    { name: "To South", fromBus: "South", toBus: "Station", lengthKm: 5, ...LINE },
  ],
  loads: [{ name: "North load", bus: "North", pMw: 4 }, { name: "South load", bus: "South", pMw: 4 }],
};

function variant(name: string, changes: GridChanges, grid = RING): Variant {
  const { grid: changed, notes } = changeGrid(grid, changes);
  const network = Network.fromJSON(changed);
  return { name, notes, network, result: runPowerFlow(network) };
}
const out = (...names: string[]) => variant(names.join(" and "), { lines: names.map((name) => ({ name, inService: false })) });
/** The cells of the row that starts with a name, in the table with a title. */
const row = (text: string, title: string, name: string): string[] => {
  const table = text.split("\n\n").find((part) => part.startsWith(title))!;
  return table.split("\n").find((line) => line.startsWith(`${name} | `))!.split(" | ");
};

describe("the comparison of variants", () => {
  test("has the numbers of each variant", () => {
    const variants = [variant("0", {}), out("Between"), out("To North")];
    const text = summarizeVariants(variants);
    for (const { name, network, result } of variants) {
      if (!result.converged) throw new Error(result.reason);
      const voltages = [...network.buses].map(({ id }) => result.bus(id).vmPu.toFixed(4));
      expect(row(text, "voltage pu", name).slice(1)).toEqual(voltages);
      const loadings = [...network.lines].map((line) => {
        return line.inService ? result.line(line.id).loadingPercent!.toFixed(1) : "out of service";
      });
      expect(row(text, "line loading %", name).slice(1)).toEqual(loadings);
      const [supply] = result.externalGrids;
      expect(row(text, "supplies MW / Mvar", name)[1].split(" / ").map(Number)).toEqual([
        expect.closeTo(supply.pMw, 2), expect.closeTo(supply.qMvar, 2),
      ]);
      expect(Number(row(text, "variant", name).at(-1))).toBeCloseTo(result.totals.lossesMw, 4);
    }
    expect(row(text, "variant", "0")[1]).toBe("nothing");
    expect(row(text, "variant", "Between")[1]).toBe('Line "Between": inService true -> false');
    expect(row(text, "variant", "To North")[2]).toMatch(/^0\.\d{4} North to 1\.0200 Station$/);
    expect(row(text, "variant", "To North")[3]).toMatch(/^\d+\.\d Line "To South"$/);
  });

  test("says when a variant has no solution, no supply somewhere or many changes", () => {
    const heavy = variant("Heavy", { loads: [{ name: "South load", pMw: 900 }] });
    const text = summarizeVariants([heavy, out("Between", "To South")]);
    expect(row(text, "variant", "Heavy")[2]).toMatch(/^no solution\. The grid can carry only about \d+% of this load/);
    expect(row(text, "variant", "Between and To South")[2]).toMatch(/^1\.\d{4} North to 1\.0200 Station, none at South \(4 MW of load cut off\)$/);
    expect(row(text, "voltage pu", "Between and To South").at(-1)).toBe("no voltage");
    expect(text).not.toContain("cut off from every external grid");

    const longer = variant("Longer", { lines: RING.lines!.map(({ name }) => ({ name: name!, lengthKm: 6 })), frequencyHz: 60 });
    expect(row(summarizeVariants([longer]), "variant", "Longer")[1]).toBe(
      'Line "To North": lengthKm 5 -> 6; Line "Between": lengthKm 5 -> 6; 2 more changes',
    );
  });

  test("shows open switches and generators at a limit", () => {
    const grid: GridInput = {
      ...RING,
      generators: [{ name: "Hydro", bus: "South", pMw: 1, vmPu: 1.02, maxQMvar: 0.5 }],
      switches: [{ name: "North switch", bus: "North", line: "Between" }],
    };
    const { network, ...open } = variant("Open", { switches: [{ name: "North switch", closed: false }] }, grid);
    const result = runPowerFlow(network, { enforceReactiveLimits: true });
    const text = summarizeVariants([{ ...open, network, result }]);
    expect(row(text, "variant", "Open")[1]).toBe('Switch "North switch": closed true -> false');
    expect(row(text, "supplies MW / Mvar", "Open")[2]).toBe("1 / 0.5 at maxQMvar");
  });

  test("names every warning once, with the variants it is about", () => {
    const inAmpere = { lines: [{ name: "Between", maxIKa: 319 }] };
    const warned = [variant("1", inAmpere), variant("2", inAmpere)];
    expect(summarizeVariants(warned).split("\n").slice(0, 2)).toEqual([
      "Check this before you trust the numbers:", expect.stringMatching(/^- All variants: Line "Between": .*319/),
    ]);
    expect(summarizeVariants([variant("0", {}), ...warned])).toMatch(/^- Variant 1 and 2: Line "Between"/m);
    expect(summarizeVariants([variant("0", {})])).toMatch(/^variant \|/);
  });

  test("shows only what is asked for if the grid is large", () => {
    const villages = Array.from({ length: 40 }, (_, i) => `Village ${i + 1}`);
    const large: GridInput = {
      ...RING,
      buses: [...RING.buses, ...villages.map((name) => ({ name, vnKv: 20 }))],
      lines: [...RING.lines!, ...villages.map((name) => ({ name: `To ${name}`, fromBus: "North", toBus: name, lengthKm: 1, ...LINE }))],
    };
    const few = [variant("0", {}, large), variant("1", { loads: [{ name: "North load", pMw: 1 }] }, large)];
    expect(summarizeVariants(few)).not.toContain("voltage pu |  Station");
    expect(summarizeVariants(few).split("\n\n").map((table) => table.split(" | ")[0])).toEqual(["variant", "supplies MW / Mvar"]);
    const asked = summarizeVariants(few, { show: ["Village 7", "To Village 9", "Vilage 8"] });
    expect(asked).toMatch(/^voltage pu \| Village 7$/m);
    expect(asked).toMatch(/^line loading % \| To Village 9$/m);
    expect(asked).toContain('There are no results for "Vilage 8". Closest names: "Village 8"');
    expect(row(summarizeVariants(few, { show: ["buses"] }), "voltage pu", "1")).toHaveLength(44);

  });

  test("shows a table on its own only while it is short", () => {
    const tables = (count: number, show?: string[]) =>
      summarizeVariants(Array.from({ length: count }, (_, i) => ({ ...variant("", {}), name: String(i) })), { show });
    expect(tables(20)).toMatch(/\n\nvoltage pu \| Station \| North \| South\n0 \| /);
    expect(tables(21)).not.toContain("voltage pu | Station");
    expect(tables(21, ["South"])).toMatch(/\n\nvoltage pu \| South\n0 \| /);
    expect(tables(21, ["buses"])).toMatch(/\n\nvoltage pu \| Station \| North \| South\n0 \| /);
  });

  test("limits a long table to what matters most in any variant", () => {
    const farms = Array.from({ length: 40 }, (_, i) => `Farm ${i}`);
    const grid: GridInput = {
      ...RING,
      buses: [...RING.buses, ...farms.map((name) => ({ name, vnKv: 20 }))],
      // The loading falls from one farm to the next, and rises again in the second variant.
      lines: [...RING.lines!, ...farms.map((name) => ({ name: `To ${name}`, fromBus: "Station", toBus: name, lengthKm: 0.1, ...LINE }))],
      loads: [RING.loads![0], { name: "South load", bus: "South", pMw: 2 }, ...farms.map((name, i) => ({ name, bus: name, pMw: 1 - i / 50 }))],
    };
    const variants = [variant("0", {}, grid), variant("Last", { loads: [{ name: "Farm 39", pMw: 1.1 }] }, grid)];
    for (let i = 2; i < 25; i++) variants.push({ ...variants[0], name: String(i) });
    const text = summarizeVariants(variants, { show: ["lines", "To Farm 38"] });
    const [, title] = text.split("The 10 of 43 lines with the highest loading in any variant. Ask for others by name.\n");
    const first = Array.from({ length: 6 }, (_, i) => `To Farm ${i}`);
    expect(title.split("\n")[0].split(" | ")).toEqual([
      "line loading %", "To Farm 38", "To North", "To South", "To Farm 39", ...first, "To Farm 6",
    ]);
    expect(row(title, "line loading %", "Last")).toHaveLength(12);
  });
});
