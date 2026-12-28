import { afterEach, describe, expect, test, vi } from "vitest";
import {
  builtInEngine, changeGrid, type GridChanges, type GridInput, Network, NetworkError, type PowerFlowEngine, runOutages,
  runPowerFlow,
} from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";

const ALL = ["lines", "transformers", "generators"] as const;
const asJson = (network: Network): unknown => JSON.parse(JSON.stringify(network));
const change = (grid: GridInput, changes: GridChanges): Network => Network.fromJSON(changeGrid(grid, changes).grid);
const names = (outages: Iterable<{ name: string }>): string[] => Array.from(outages, ({ name }) => name);

describe("outages", () => {
  test("take out one thing after the other, and leave the grid as it was", () => {
    const network = Network.fromJSON(TOWN);
    const outages = [...runOutages(network, ALL)];
    expect(asJson(network)).toEqual(asJson(Network.fromJSON(TOWN)));
    expect(outages).toHaveLength(7);
    for (const { name, notes, list, id, network: without, result } of outages) {
      expect(network[list].get(id as never).name).toBe(name);
      const alone = change(TOWN, { [list]: [{ name, inService: false }] });
      expect(asJson(without)).toEqual(asJson(alone));
      expect(notes).toEqual([`${{ lines: "line", transformers: "transformer", generators: "generator", staticGenerators: "static generator" }[list as "lines"]} out`]);
      const expected = runPowerFlow(alone);
      if (!result.converged || !expected.converged) throw new Error("should have a solution");
      expect(result.buses).toEqual(
        expected.buses.map((bus) => ({
          ...bus, vmPu: expect.closeTo(bus.vmPu, 9), vaDegree: expect.closeTo(bus.vaDegree, 7),
          pMw: expect.closeTo(bus.pMw, 7), qMvar: expect.closeTo(bus.qMvar, 7),
        })),
      );
    }
  });

  test("start with what carries the most power", () => {
    // The plant makes 5 MW and the sun 3 MW, and the town takes 4 MW of that. The rest goes to the national grid.
    expect(names(runOutages(Network.fromJSON(TOWN), ALL))).toEqual([
      "Power plant", "Main transformer", "Solar cable", "Solar", "Overhead line", "Local transformer", "Street cable",
    ]);
    const noSun = change(TOWN, { staticGenerators: [{ name: "Solar", scaling: 0.1 }] });
    expect(names(runOutages(noSun, ["generators", "lines"]))).toEqual([
      "Power plant", "Overhead line", "Solar cable", "Solar", "Street cable",
    ]);
  });

  describe("that need a longer search", () => {
    // Without the direct line, the way through C is too long for so much load.
    const network = new Network({ frequencyHz: 50 });
    for (const name of ["A", "B", "C"]) network.addBus({ name, vnKv: 110 });
    network.addExternalGrid({ bus: "A" });
    for (const [name, lengthKm] of [["AB", 100], ["AC", 100], ["BC", 50]] as const) {
      const [fromBus, toBus] = name;
      network.addLine({ name, fromBus, toBus, lengthKm, rOhmPerKm: 0.06, xOhmPerKm: 0.4, cNfPerKm: 9 });
    }
    network.addLoad({ bus: "B", pMw: 80, qMvar: 25 });
    afterEach(() => vi.restoreAllMocks());

    test("come last, although this line carries the most", () => {
      const outages = runOutages(network, ["lines"]);
      expect(Array.from(outages, ({ name, result }) => [name, result.converged])).toEqual([["AC", true], ["BC", true], ["AB", false]]);
      expect(outages.unfinished).toEqual([]);
    });

    test("start with what carries the most as well", () => {
      const more = Network.fromJSON(network.toJSON());
      more.loads.update(0 as never, { pMw: 100, qMvar: 100 / 3 });
      const result = Array.from(runOutages(more, ["lines"]), ({ name, result }) => [name, result.converged]);
      expect(result).toEqual([["AB", false], ["AC", false], ["BC", false]]);
    });

    test("are named if there is no time left for them", () => {
      // Every look at the clock takes a millisecond: one at the start, and one before each outage.
      let now = 0;
      vi.spyOn(Date, "now").mockImplementation(() => now++);
      const [line] = [...network.lines];
      const run = (longestMs: number) => {
        const outages = runOutages(network, ["lines"], { longestMs });
        return [names(outages), outages.unfinished];
      };
      expect(run(3)).toEqual([["AC", "BC"], [{ name: "AB", list: "lines", id: line.id }]]);
      expect(run(2)).toEqual([["AC"], [{ name: "AB", list: "lines", id: line.id }]]);
      expect(run(0)).toEqual([[], []]);
      expect(run(4)).toEqual([["AC", "BC", "AB"], []]);
    });

    test("start over with every loop", () => {
      const outages = runOutages(network, ["lines"]);
      for (const _ of outages) break;
      expect(outages.unfinished.map(({ name }) => name)).toEqual(["AB"]);
      expect(names(outages)).toEqual(["AC", "BC", "AB"]);
      expect(outages.unfinished).toEqual([]);
    });
  });

  test("only take out one of several parallel circuits", () => {
    const changes = { lines: [{ name: "Solar cable", parallel: 3 }], transformers: [{ name: "Local transformer", parallel: 3 }] };
    const network = change(TOWN, changes);
    const outages = [...runOutages(network, ["lines", "transformers"])];
    // Each part of the solar cable carries 1 MW. That is less than the overhead line does.
    expect(names(outages)).toEqual(["Main transformer", "Overhead line", "Solar cable", "Street cable", "Local transformer"]);
    const [, , solar, , local] = outages;
    expect([solar.notes, local.notes]).toEqual([["one of 3 parallel lines out"], ["one of 3 parallel transformers out"]]);
    expect(solar.network.lines.get("Solar cable")).toMatchObject({ parallel: 2, inService: true });
    expect(local.network.transformers.get("Local transformer")).toMatchObject({ parallel: 2, inService: true });
    expect(network.lines.get("Solar cable").parallel).toBe(3);
  });

  test("are about the grid as it was at the start", () => {
    const network = Network.fromJSON(TOWN);
    const outages = runOutages(network, ["lines"]);
    network.loads.update("Town load", { pMw: 60 });
    for (const { result } of outages) expect(result.converged).toBe(true);
  });

  test("name what has no name after its place", () => {
    const lines = TOWN.lines.map(({ name: _, ...line }) => line);
    const outages = runOutages(Network.fromJSON({ ...TOWN, lines, switches: [] }), ["lines"]);
    expect(names(outages)).toEqual([
      "Line 1 (Market to Solar park)", "Line 0 (Substation to Market)", "Line 2 (Station to Mill)",
    ]);
  });

  test("include transformers with three windings, but nothing twice and nothing that is out already", () => {
    const [main, local] = TOWN.transformers;
    const network = Network.fromJSON({
      ...TOWN, buses: [...TOWN.buses, { name: "Works", vnKv: 10 }], transformers: [{ ...main, inService: false }, local],
      threeWindingTransformers: [{
        hvBus: "National grid", mvBus: "Substation", lvBus: "Works", stdType: "63/25/38 MVA 110/20/10 kV",
        shiftMvDegree: main.shiftDegree,
      }],
    });
    const outages = runOutages(network, ["transformers", "transformers"]);
    expect(outages.size).toBe(2);
    expect(Array.from(outages, ({ list, notes }) => [list, ...notes])).toEqual([
      ["threeWindingTransformers", "three-winding transformer out"], ["transformers", "transformer out"],
    ]);
  });

  test("are calculated for a grid without a solution as well", () => {
    const network = change(TOWN, { loads: [{ name: "Town load", pMw: 60 }] });
    expect(runPowerFlow(network).converged).toBe(false);
    const converged = Array.from(runOutages(network, ["lines"]), ({ name, result }) => [name, result.converged]);
    expect(Object.fromEntries(converged)).toEqual({ "Overhead line": true, "Solar cable": false, "Street cable": false });
  });

  test("check the grid only once", () => {
    const wrongUnit = change(TOWN, { lines: [{ name: "Solar cable", maxIKa: 319 }] });
    expect(runPowerFlow(wrongUnit).warnings.join()).toContain("319");
    for (const { result } of runOutages(wrongUnit, ALL)) expect(result.warnings).toEqual([]);
    const impossible = { ...TOWN.lines[0], name: "Wrong", toBus: "Mill" };
    const outages = runOutages(Network.fromJSON({ ...TOWN, lines: [...TOWN.lines, impossible] }), ALL);
    expect(() => [...outages]).toThrow(NetworkError);
  });

  test("can be calculated by another engine", () => {
    const solve = vi.fn<PowerFlowEngine["solve"]>((network, options) => builtInEngine.solve(network, options));
    const outages = [...runOutages(Network.fromJSON(TOWN), ["lines"], { engine: { solve }, toleranceMva: 1e-6 })];
    expect(solve.mock.results.slice(1).map(({ value }) => value.buses)).toEqual(outages.map(({ result }) => result.converged && result.buses));
    for (const [, options] of solve.mock.calls) expect(options.toleranceMva).toBe(1e-6);
  });

  describe("with a time limit", () => {
    afterEach(() => vi.useRealTimers());
    test("end after it", () => {
      vi.useFakeTimers();
      const slow: PowerFlowEngine = {
        solve(network, options) {
          vi.advanceTimersByTime(10);
          return builtInEngine.solve(network, options);
        },
      };
      const run = (longestMs?: number) => runOutages(Network.fromJSON(TOWN), ALL, { engine: slow, longestMs });
      // The grid itself takes the first 10 ms.
      expect(names(run(35))).toEqual(["Power plant", "Main transformer", "Solar cable"]);
      expect(run(35).size).toBe(7);
      const outages = run(35);
      for (const _ of outages);
      expect(outages.unfinished).toEqual([]);
      expect(names(run())).toHaveLength(7);
    });
  });
});
