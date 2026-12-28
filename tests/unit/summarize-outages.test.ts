import { describe, expect, test } from "vitest";
import {
  Network, type Outage, type OutageKind, type OutageSummaryOptions, runOutages, runPowerFlow, summarize, summarizeOutages,
} from "../../src/index.ts";

const LINE = { rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 };
/** A ring from the station to two villages and back, with a farm behind the southern one if it has a load. */
function ring({ northMw = 6, southMw = 6, farmMw = 0.5, vmPu = 1.02 } = {}): Network {
  const network = new Network({ frequencyHz: 50 });
  for (const name of ["Station", "North", "South"]) network.addBus({ name, vnKv: 20 });
  network.addExternalGrid({ name: "Supply", bus: "Station", vmPu });
  const ends = [["To North", "Station", "North"], ["Between", "North", "South"], ["To South", "South", "Station"]];
  if (farmMw > 0) {
    ends.push(["To Farm", "South", "Farm"]);
    network.addBus({ name: "Farm", vnKv: 20 });
    network.addLoad({ name: "Farm load", bus: "Farm", pMw: farmMw });
  }
  for (const [name, fromBus, toBus] of ends) network.addLine({ name, fromBus, toBus, lengthKm: 5, ...LINE });
  network.addLoad({ name: "North load", bus: "North", pMw: northMw });
  network.addLoad({ name: "South load", bus: "South", pMw: southMw });
  network.addStaticGenerator({ name: "Solar", bus: "South", pMw: 0.3 });
  return network;
}

function summaryOf(network: Network, kinds: OutageKind[] = ["lines"], options?: OutageSummaryOptions): string {
  return summarizeOutages(runOutages(network, kinds), { network, result: runPowerFlow(network) }, options);
}
/** What comes before the tables. */
const inFull = (text: string): string[] => text.split("\n\n")[0].split("\n");
/** The same without what the first tests are about: the line about all outages, and how bad each one gets. */
const start = (text: string): string[] =>
  inFull(text).filter((line) => !line.startsWith("Over all outages: ")).map((line) => line.replace(/(?<=^- .*: .*) \([^)]*\)/g, ""));
/** The rows of the first table, by their names. */
const rows = (text: string): Map<string, string[]> =>
  new Map(text.split("\n\n").find((part) => part.startsWith("variant | "))!.split("\n").slice(1).map((line) => {
    const [name, ...cells] = line.split(" | ");
    return [name, cells];
  }));

/** The same outages, with other voltages and loadings at the buses and lines with these names. */
function withValues(outages: Iterable<Outage>, valuesFor: (outage: string) => Record<string, number>): Outage[] {
  return Array.from(outages, (outage) => {
    if (!outage.result.converged) throw new Error("should have a solution");
    const values = valuesFor(outage.name);
    const { buses, lines } = outage.result;
    const result = {
      ...outage.result,
      buses: buses.map((bus) => ({ ...bus, vmPu: values[bus.name!] ?? bus.vmPu })),
      lines: lines.map((line) => ({ ...line, loadingPercent: values[line.name!] ?? line.loadingPercent })),
    };
    return { ...outage, result: result as unknown as Outage["result"] };
  });
}

describe("the summary of outages", () => {
  test("names the outages behind each problem and says how bad they get, the worst first", () => {
    const text = summaryOf(ring());
    const { buses, lines } = ring();
    const results = Object.fromEntries(Array.from(runOutages(ring(), ["lines"]), ({ name, result }) => {
      if (!result.converged) throw new Error(result.reason);
      return [name, result];
    }));
    const south = results["To South"].line(lines.get("To North").id).loadingPercent!;
    const north = results["To North"].line(lines.get("To South").id).loadingPercent!;
    expect(south).toBeGreaterThan(north);
    expect(north).toBeGreaterThan(100);
    const lowest = results["To South"].bus(buses.get("Farm").id).vmPu;
    const voltages = Object.values(results).flatMap((result) => result.buses.filter(({ energised }) => energised));
    expect(Math.min(...voltages.map(({ vmPu }) => vmPu))).toBe(lowest);
    expect(inFull(text)).toEqual([
      `Over all outages: lowest voltage ${lowest.toFixed(4)} pu at Farm (without To South), highest 1.0200 pu at Station ` +
        `(without To South), and highest loading ${south.toFixed(1)}% in To North (without To South).`,
      "Problems after 3 of 4 outages. Each list starts with the worst:",
      "- buses without supply (1): To Farm (1 bus with 0.5 MW of load)",
      `- loading above 100% (2): To South (${south.toFixed(1)}% in To North) and To North (${north.toFixed(1)}% in To South)`,
    ]);
    // The worst for each problem, then the second worst, and at the end what came closest to one.
    expect([...rows(text).keys()]).toEqual(["0", "To Farm", "To South", "To North", "Between"]);
    expect(rows(text).get("To South")).toEqual([
      "line out", expect.any(String), `${south.toFixed(1)} Line "To North"`, expect.any(String),
    ]);
  });

  test("says so if nothing goes wrong", () => {
    const network = ring({ northMw: 2, southMw: 2, farmMw: 0 });
    const text = summaryOf(network);
    expect(inFull(text)).toEqual([
      "No problem after any outage (3 calculated): all voltages are within 0.9 to 1.1 pu, and no loading is above 100%.",
      expect.stringMatching(/^Over all outages: lowest voltage 1\.0\d+ pu at North \(without To North\), highest 1\.0200 pu at Station .* highest loading 3\d\.\d% in To South \(without To North\)\.$/),
    ]);
    expect([...rows(text).keys()]).toEqual(["0", "To North", "To South", "Between"]);
    const [first, ...others] = start(summaryOf(network, ["lines"], { most: 2 }));
    expect([first, ...others]).toEqual([start(text)[0], "The table has the 2 closest to a limit."]);
  });

  test("only counts what gets worse if there are problems without any outage", () => {
    const text = summaryOf(ring({ southMw: 18 }));
    expect(start(text)).toEqual([
      "Even without an outage: loading above 100% (1). This only counts below where an outage makes it worse.",
      "Problems after 4 of 4 outages. Each list starts with the worst:", "- buses without supply (1): To Farm",
      "- voltage outside 0.9 to 1.1 pu (1): To South", "- loading above 100% (3): To South, To North and Between",
    ]);
    const table = rows(text);
    const [before] = table.get("0")![2].split(" ");
    expect(table.get("0")![2]).toBe(`${before} Line "To South"`);
    // The highest loading of the table was there before, so the news say which line got worse.
    expect(table.get("To Farm")![0]).toBe("line out");
    const [between] = table.get("Between")![2].split(" ");
    expect(table.get("Between")![0]).toBe(`line out; ${between}% in Line "To South" (before ${before}%)`);
    expect(table.get("To South")![0]).toMatch(/^line out; 2\d\d\.\d% in Line "To North" \(before 9\d\.\d%\) and 1 more like that$/);
    expect(table.get("To South")![2]).toMatch(/^2\d\d\.\d Line "To North" and 1 more above 100$/);

    const small = summaryOf(ring({ southMw: 18 }), ["generators"]);
    expect(start(small)[1]).toBe("No outage adds a problem or makes one worse (1 calculated).");
    const [after] = rows(small).get("Solar")![2].split(" ");
    expect(Number(after)).toBeGreaterThan(Number(before));
    expect(rows(small).get("Solar")![0]).toBe("static generator out");
  });

  test("counts low and high voltages that get at least 0.01 pu worse", () => {
    const network = ring({ vmPu: 0.915, northMw: 6, southMw: 6 });
    const [normal, outages] = [runPowerFlow(network), [...runOutages(network, ["generators"])]];
    if (!normal.converged) throw new Error(normal.reason);
    const before = normal.bus("Farm").vmPu;
    expect(before).toBeLessThan(0.9);
    expect(normal.bus("North").vmPu).toBeLessThan(0.9);
    expect(normal.bus("Station").vmPu).toBeGreaterThan(0.9);
    const summary = (bus: string, vmPu: number, others = {}): string =>
      summarizeOutages(withValues(outages, () => ({ [bus]: vmPu, ...others })), { network, result: normal });
    expect(start(summary("Farm", before - 0.0099))).toEqual([
      "Even without an outage: voltage outside 0.9 to 1.1 pu (3). This only counts below where an outage makes it worse.",
      "No outage adds a problem or makes one worse (1 calculated).",
    ]);
    const lower = summary("Farm", before - 0.0101);
    expect(start(lower).slice(1)).toEqual(["Problems after 1 of 1 outages. Each list starts with the worst:", "- voltage outside 0.9 to 1.1 pu (1): Solar"]);
    expect(rows(lower).get("Solar")![0]).toBe(
      `static generator out; ${(before - 0.0101).toFixed(4)} pu at Farm (before ${before.toFixed(4)})`,
    );
    // The station was fine before, so any voltage outside is news.
    expect(start(summary("Station", 0.8999))[2]).toBe("- voltage outside 0.9 to 1.1 pu (1): Solar");
    expect(start(summary("Station", 1.1001))[2]).toBe("- voltage outside 0.9 to 1.1 pu (1): Solar");
    expect(start(summary("Station", 1.0999))[1]).toMatch(/^No outage adds/);
    expect(rows(summary("Station", 1.1001)).get("Solar")![1]).toMatch(/^0\.\d+ Farm to 1\.1001 Station and 2 more outside 0\.9 to 1\.1$/);
    // Of a low and a high voltage, the one that is further outside gets named.
    expect(rows(summary("Station", 1.2, { Farm: 0.85 })).get("Solar")![0]).toBe(
      "static generator out; 1.2000 pu at Station (before 0.9150) and 1 more like that",
    );
    expect(rows(summary("Station", 1.12, { Farm: 0.85 })).get("Solar")![0]).toContain("; 0.8500 pu at Farm (before ");
  });

  test("counts loadings above 100% that rise by at least 5%", () => {
    const network = ring({ southMw: 18 });
    const [normal, outages] = [runPowerFlow(network), [...runOutages(network, ["generators"])]];
    if (!normal.converged) throw new Error(normal.reason);
    const before = normal.line("To South").loadingPercent!;
    const verdict = (line: string, loading: number): string =>
      start(summarizeOutages(withValues(outages, () => ({ [line]: loading })), { network, result: normal })).at(-1)!;
    expect(verdict("To South", before + 4.9)).toMatch(/^No outage adds/);
    expect(verdict("To South", before + 5.1)).toBe("- loading above 100% (1): Solar");
    expect(verdict("Between", 99.9)).toMatch(/^No outage adds/);
    expect(verdict("Between", 100.1)).toBe("- loading above 100% (1): Solar");
  });

  test("sorts by how bad it gets, and takes turns between the problems", () => {
    const network = ring({ northMw: 2, southMw: 2 });
    const values: Record<string, Record<string, number>> = {
      "To North": { South: 0.89 }, "To South": { "To North": 130, "To Farm": 120 }, Between: { South: 0.8 }, "To Farm": { "To North": 110 },
    };
    const outages = runOutages(network, ["lines"]);
    expect(Array.from(outages, ({ name }) => name)).toEqual(["To South", "To North", "To Farm", "Between"]);
    const text = summarizeOutages(withValues(outages, (name) => values[name]), { network, result: runPowerFlow(network) });
    expect(start(text)).toEqual([
      "Problems after 4 of 4 outages. Each list starts with the worst:", "- buses without supply (1): To Farm",
      "- voltage outside 0.9 to 1.1 pu (2): Between and To North", "- loading above 100% (2): To South and To Farm",
    ]);
    expect([...rows(text).keys()]).toEqual(["0", "To Farm", "Between", "To South", "To North"]);
    expect(rows(text).get("To South")![2]).toBe('130.0 Line "To North" and 1 more above 100');
  });

  test("only counts buses that lose their supply by the outage", () => {
    const network = ring();
    network.lines.update("To Farm", { inService: false });
    network.addBus({ name: "Not built yet", vnKv: 20, inService: false });
    const before = "Even without an outage: buses without supply (1). This only counts below where an outage makes it worse.";
    expect(start(summaryOf(network, ["generators"]))).toEqual([
      before, "No outage adds a problem or makes one worse (1 calculated).",
    ]);
    // With the ring open, the northern village loses its 6 MW. The 0.5 MW of the farm had no supply before.
    network.lines.update("Between", { inService: false });
    const text = summaryOf(network);
    expect(start(text)).toEqual([
      before, "Problems after 2 of 2 outages. Each list starts with the worst:", "- buses without supply (2): To North and To South",
    ]);
    expect(rows(text).get("To North")![0]).toBe("line out; 1 more bus without supply (6 MW of load)");
    expect(rows(text).get("To North")![1]).toMatch(/, none at North and Farm \(6\.5 MW of load cut off\)$/);
  });

  test("puts a collapse first, and only shows as many rows as asked for", () => {
    const network = ring({ southMw: 70, vmPu: 1.05 });
    const text = summaryOf(network);
    expect(inFull(text).slice(3, 5)).toEqual([
      expect.stringMatching(/^- no solution \(1\): To South \(the grid carries \d\d% of its load\)$/),
      "- buses without supply (1): To Farm (1 bus with 0.5 MW of load)",
    ]);
    expect(inFull(text)[5]).toMatch(/^- voltage outside 0\.9 to 1\.1 pu \(2\): To North \(0\.\d{4} pu at North\) and Between \(0\.\d{4} pu at /);
    expect(start(text).slice(1)).toEqual([
      "Problems after 4 of 4 outages. Each list starts with the worst:", "- no solution (1): To South", "- buses without supply (1): To Farm",
      "- voltage outside 0.9 to 1.1 pu (2): To North and Between", "- loading above 100% (2): To North and Between",
    ]);
    expect(rows(text).get("To South")).toEqual(["line out", expect.stringMatching(/^no solution\. The grid can carry only about \d+%/)]);
    // The least that the grid can still carry is the worst.
    network.loads.update("South load", { pMw: 100 });
    const carries = ({ result }: Outage): number => (result.converged ? 100 : result.carriesPercent);
    const outages = [...runOutages(network, ["lines"])].sort((a, b) => carries(b) - carries(a));
    const worst = outages.filter(({ result }) => !result.converged).reverse().map(({ name }) => name);
    expect(worst).toEqual(["To South", "To North", "Between"]);
    const heavy = summarizeOutages(outages, { network, result: runPowerFlow(network) });
    expect(start(heavy)[2]).toBe("- no solution (3): To South, To North and Between");
    network.loads.update("South load", { pMw: 70 });

    const short = summaryOf(network, ["lines"], { most: 2, show: ["Farm"] });
    expect(start(short).at(-1)).toBe("The table has the 2 worst, taking turns between the problems.");
    expect([...rows(short).keys()]).toEqual(["0", "To South", "To Farm"]);
  });

  test("says how many outages are missing", () => {
    const network = ring();
    const [first, second] = runOutages(network, ["lines"]);
    const text = summarizeOutages(Object.assign([first, second], { size: 4 }), { network, result: runPowerFlow(network) });
    expect(start(text)[0]).toBe("There was only time for 2 of 4 outages, those of what carries the most power.");
    expect(start(text)[1]).toBe("Problems after 2 of 2 outages. Each list starts with the worst:");
  });

  test("names the outages that would have taken a longer search", () => {
    const network = ring({ southMw: 70, vmPu: 1.05 });
    const outages = [...runOutages(network, ["lines"])];
    const named = (...names: string[]) => names.map((name) => ({ name, list: "lines" as const, id: 0 }));
    const textFor = (done: Outage[], extra: object) =>
      start(summarizeOutages(Object.assign([...done], extra), { network, result: runPowerFlow(network) }));
    expect(outages.map(({ name }) => name)).toEqual(["To North", "Between", "To Farm", "To South"]);
    expect(textFor(outages, { size: 6, unfinished: named("Third", "Fourth") }).slice(1, 4)).toEqual([
      "Problems after 6 of 6 outages. Each list starts with the worst:", "- no solution (1): To South",
      "- no solution found, but there was no time for a full search (2): Third and Fourth",
    ]);
    // Even if no other outage causes a problem, these might.
    expect(textFor([], { size: 9, unfinished: named("To South") })).toEqual([
      "There was only time for 1 of 9 outages, those of what carries the most power.",
      expect.stringMatching(/^Even without an outage: /),
      "Problems after 1 of 1 outages. Each list starts with the worst:",
      "- no solution found, but there was no time for a full search (1): To South",
    ]);
  });

  test("does not call unknown loadings fine", () => {
    const network = ring({ northMw: 2, southMw: 2, farmMw: 0 });
    for (const { id } of network.lines) network.lines.update(id, { maxIKa: undefined });
    expect(start(summaryOf(network))).toEqual([
      "No problem after any outage (3 calculated): all voltages are within 0.9 to 1.1 pu.",
      "Loading: unknown, because nothing has a limit (maxIKa of lines, snMva of transformers).",
    ]);
    // Without loadings, what comes closest to a limit is the voltage that is furthest from 1 pu.
    network.externalGrids.update("Supply", { vmPu: 1 });
    const south = { "To North": 0.98, "To South": 0.96, Between: 1.05 };
    const outages = withValues(runOutages(network, ["lines"]), (name) => ({ South: south[name as "Between"] }));
    const text = summarizeOutages(outages, { network, result: runPowerFlow(network) });
    expect([...rows(text).keys()]).toEqual(["0", "Between", "To South", "To North"]);
    network.lines.update("Between", { maxIKa: 0.319 });
    expect(start(summaryOf(network))).toEqual([
      "No problem after any outage (3 calculated): all voltages are within 0.9 to 1.1 pu, and no loading is above 100%.",
      "Loading: unknown for 2 lines without maxIKa.",
    ]);
  });

  test("explains why a grid has no solution before any outage", () => {
    const network = ring({ southMw: 300 });
    const result = runPowerFlow(network);
    const outages = runOutages(network, ["lines"], { engine: { solve: () => expect.unreachable("no outage is needed") } });
    expect(summarizeOutages(outages, { network, result })).toBe(
      `${summarize(network, result)}\nThat is the grid without any outage, so there is nothing to compare outages with.`,
    );
  });
});
