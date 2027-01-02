import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CallToolResultSchema, DiscoverResultSchema, InitializeResultSchema, ListToolsResultSchema,
} from "@modelcontextprotocol/core";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { gridSchema, Network, readGridFile, runPowerFlow, summarize } from "powerlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TOWN } from "../../tests/checks/town.ts";
import { withoutTables } from "../src/grid-tables.ts";
import { Client, CLIENT_INFO, type ProtocolVersion } from "./client.ts";
import { GUIDE, QUESTION, rightAnswer } from "./setup-guide.ts";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
/** The server runs in the folder with grid files for tests, so their names are enough. */
const FILES = fileURLToPath(new URL("../../tests/files/", import.meta.url));
const start = (version: ProtocolVersion = "2025-11-25") => Client.start(version, process.execPath, [SERVER], FILES);

/** The same grid with every list as a table. */
const TOWN_IN_TABLES = Object.fromEntries(
  Object.entries(TOWN).map(([field, value]) => {
    if (!Array.isArray(value)) return [field, value];
    const columns = Object.keys(value[0]);
    return [field, { columns, rows: value.map((item: Record<string, unknown>) => columns.map((column) => item[column])) }];
  }),
);

type ToolInfo = { name: string; description: string; inputSchema: { properties: Record<string, unknown> } };
const toolsOf = async (client: Client) => (await client.request("tools/list")).tools as ToolInfo[];

describe.each<ProtocolVersion>(["2025-11-25", "2026-07-28"])("a client that speaks %s", (version) => {
  test("gets answers that follow the protocol, and nothing else", async () => {
    const client = await start(version);
    const hello =
      version === "2025-11-25"
        ? InitializeResultSchema.parse(
            await client.request("initialize", { protocolVersion: version, capabilities: {}, clientInfo: CLIENT_INFO }),
          )
        : DiscoverResultSchema.parse(await client.request("server/discover"));
    // Before a model opens a tool, Claude Code shows nothing else about what powerlib can do, and older versions cut it after 2,048.
    for (const word of ["run_power_flow", "run_short_circuit", "a year in one call", "solar", "limits", "batteries", "cars", "heat pumps"]) {
      expect(hello.instructions).toContain(word);
    }
    expect(hello.instructions!.length).toBeLessThan(2_000);

    const { tools } = ListToolsResultSchema.parse(await client.request("tools/list"));
    expect(tools.map(({ name }) => name)).toEqual(["run_power_flow", "run_short_circuit", "find_standard_types"]);
    const result = CallToolResultSchema.parse(await client.request("tools/call", { name: "run_power_flow", arguments: { grid: TOWN } }));
    expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Solved, no warnings.") });
    expect([await client.stop(), client.noise]).toEqual([0, []]);
  });
});

describe("the description of the tools", () => {
  let client: Client;
  let tools: ToolInfo[];
  beforeAll(async () => {
    client = await start();
    tools = await toolsOf(client);
  });
  afterAll(() => client.stop());

  test("stays small, because every conversation pays for it", () => {
    expect(JSON.stringify(tools).length).toBeLessThan(17_100);
  });

  test("names every field that only counts in short circuits with the tool for them", () => {
    type Lists = Record<string, { description?: string; items?: { properties?: object; required?: readonly string[] } }>;
    type Grid = { properties: Lists; description: string };
    const [first, second] = tools.map(({ inputSchema }) => inputSchema.properties.grid as Grid);
    const fieldsOf = (lists: Lists, list: string): string[] => {
      const { properties = {}, required = [] } = lists[list]?.items ?? {};
      return [...new Set([...Object.keys(properties), ...required])];
    };
    /** Where the text says so, the field of one winding stands for those of all three, or a start for all that have it. */
    const isNamed = (field: string, text: string): boolean => {
      if (text.includes("all fields that start with tap") && field.startsWith("tap")) return true;
      const ofOneWinding = text.includes("for each of Hv, Mv and Lv") ? [field.replace(/Mv|Lv/, "Hv")] : [];
      return [field, ...ofOneWinding].some((name) => new RegExp(`\\b${name}\\b`).test(text));
    };
    const missing = Object.keys(gridSchema.properties).flatMap((list) => {
      const [fields, inFirst] = [gridSchema.properties as Lists, first.properties].map((lists) => fieldsOf(lists, list));
      // The first tool describes what few grids have in words.
      const inWords = first.properties[list]?.description ?? "";
      const [, described = ""] = new RegExp(`\\b${list}\\b([^]*?)\\. `).exec(`${second.description} `) ?? [];
      const others = fields.filter((field) => !inFirst.includes(field) && !isNamed(field, inWords) && !isNamed(field, described));
      return others.map((field) => `${list}.${field}`);
    });
    // Most of these are the same in every list, and an external grid does the same as slack.
    expect(missing).toEqual([
      "motors.inService", "motors.scaling", "generators.slack", "shunts.inService", "earthingTransformers.inService",
    ]);
  });

  test("matches what the server accepts", () => {
    const validate = new AjvJsonSchemaValidator().getValidator(tools[0].inputSchema as object);
    const valid = (args: unknown) => validate(args).valid;
    expect(validate({ grid: TOWN, show: ["buses"] })).toMatchObject({ valid: true });
    expect(valid({ gridId: "grid-1", changes: { loads: [{ name: "Mill load", pMw: 1 }], frequencyHz: 60 } })).toBe(true);
    expect(valid({ grid: { ...TOWN, loads: [{ bus: "Mill", pMw: 1 }] } })).toBe(false);
    expect(valid({ grid: { ...TOWN, staticGenerators: [{ name: "S", bus: "Mill", p_mw: 1 }] } })).toBe(false);
    expect(valid({ grid: { ...TOWN, loads: [{ name: "Heater", bus: "Mill", pMw: 1, constZPPercent: 100 }] } })).toBe(true);
    expect(valid({ grid: { ...TOWN, loads: [{ name: "Home", bus: "Mill", profile: "home", mwhPerYear: 3.5 }] } })).toBe(true);
    for (const qCurve of ["Q(V)", [[0.93, 0.44], [1.07, -0.44]]]) {
      expect(valid({ grid: { ...TOWN, staticGenerators: [{ ...TOWN.staticGenerators[0], snMva: 3.3, qCurve }] } })).toBe(true);
    }
    for (const overTime of [{}, { profiles: "year.csv", from: "2025-07-01" }, { profiles: { shop: [0.1, 0.3] }, limits: { loadingPercent: 80 } }]) {
      expect(valid({ gridId: "grid-1", overTime })).toBe(true);
    }
    expect(valid({ gridId: "grid-1", change: {} })).toBe(false);
    expect(valid({ gridFile: "~/grid.json", changes: { loads: [{ name: "*", scaling: 1.2 }] } })).toBe(true);
    expect(valid({ gridTables: TOWN_IN_TABLES })).toBe(true);
    const variants = [{ name: "More", loads: [{ name: "Mill load", pMw: 1 }] }, {}];
    expect(valid({ gridId: "grid-1", variants })).toBe(true);
    expect(valid({ gridId: "grid-1", outages: ["lines", "transformers", "generators"] })).toBe(true);
    expect(valid({ gridId: "grid-1", outages: ["buses"] })).toBe(false);
  });
});

describe("a conversation", () => {
  let client: Client;
  beforeAll(async () => {
    client = await start();
  });
  afterAll(() => client.stop());

  const run = async (args: unknown): Promise<string> => {
    const { text, isError } = await client.call("run_power_flow", args);
    if (isError) throw new Error(text);
    return text;
  };
  const refusal = async (args: unknown, tool = "run_power_flow"): Promise<string> => {
    const { text, isError } = await client.call(tool, args);
    if (!isError) throw new Error(`should be refused, but got ${text}`);
    return text;
  };
  const idIn = (text: string): string => /grid-[0-9a-f]{10}/.exec(text)![0];
  const gridIn = (text: string) => JSON.parse(text.split("\nThe grid in the form of gridTables:\n")[1]) as Record<string, unknown>;
  /** The row of a table that starts with these cells. */
  const row = (text: string, start: string): string[] => text.split("\n").find((line) => line.startsWith(start))!.split(" | ");
  const lowest = (text: string): number => Number(/Voltage: from ([\d.]+) pu/.exec(text)![1]);

  test("gives the answer that the setup guide promises", async () => {
    expect(GUIDE).toContain(rightAnswer(await run(QUESTION)));
  });

  test("opens a grid file, and goes on with its gridId", async () => {
    const text = await run({ gridFile: "pandapower/example_3.4.1.json" });
    const [first, contents, note] = text.split("\n");
    expect(first).toMatch(/^gridId: grid-/);
    expect(contents).toBe(
      "From example_3.4.1.json: 59 buses (380, 110, 20, 10 and 0.4 kV), 1 external grid, 28 lines, 2 transformers, " +
        "1 three-winding transformer, 27 loads, 11 static generators, 3 generators, 3 shunts and 88 switches.",
    );
    expect(note).toMatch(/^- /);
    const { grid } = readGridFile(readFileSync(`${FILES}pandapower/example_3.4.1.json`, "utf8"));
    const result = runPowerFlow(Network.fromJSON(grid), { enforceReactiveLimits: true });
    expect(text.endsWith(summarize(Network.fromJSON(grid), result))).toBe(true);

    const changes = { loads: [{ name: "*", scaling: 1.5 }] };
    const more = await run({ gridId: idIn(text), changes });
    expect(more).toMatch(/\nChanges:\n- Every load \(27\): scaling .* -> 1\.5/);
    expect(more).not.toContain("example_3.4.1.json");
    const inOne = await run({ gridFile: "pandapower/example_3.4.1.json", changes });
    expect(inOne.split("\n").slice(1, 3)).toEqual([contents, note]);
    expect(inOne.split("Changes:")[1]).toBe(more.split("Changes:")[1]);

    // In a file that somebody wrote for powerlib, names can be missing. Changes still need them.
    const folder = mkdtempSync(join(tmpdir(), "grid-"));
    const nameless = join(folder, "town.json");
    writeFileSync(nameless, JSON.stringify({ ...TOWN, lines: TOWN.lines.map(({ name: _, ...line }) => line), switches: [] }));
    const open = { lines: [{ name: "Market to Solar park", inService: false }] };
    expect(await run({ gridFile: nameless, changes: open })).toContain("\nMarket to Solar park, out of service\n");
    rmSync(folder, { recursive: true });

    const outages = await run({ gridFile: "matpower/generators.m", outages: ["lines"] });
    expect(outages).toMatch(/\nFrom generators\.m: \d+ buses .*\n- [^]*\nvariant \| what is different/);
  });

  test("hears why a file cannot be used, and nothing else about it", async () => {
    expect(await refusal({ gridFile: "matpower-results.ts" })).toMatch(/^gridFile must end with \.json or \.m\./);
    expect(await refusal({ gridFile: "../../package.json" })).toBe(
      "Nothing was calculated, because powerlib cannot use package.json:\n- This is not a grid file that powerlib can read. " +
        "It reads its own JSON, grids that pandapower 2.0 or newer has saved with to_json, and case files of MATPOWER (.m).",
    );
    const wrong = await refusal({ gridFile: "matpower/generators.m", changes: { loads: [{ name: "Mill", pMw: 1 }] } });
    expect(wrong).toMatch(/^From generators\.m: [^]*\nNothing was calculated, because of mistakes in changes:\n- There is no load named "Mill"/);
    const missing = await refusal({ gridFile: "pandapower/example.json", changes: { loads: [] } });
    expect(missing).toBe(`There is no file ${FILES}pandapower/example.json. Use the path as the user gave it, such as ~/Documents/grid.json.`);
  });

  test("can send tables in place of lists, and it is the same grid", async () => {
    const town = await run({ grid: TOWN });
    expect(await run({ gridTables: TOWN_IN_TABLES })).toBe(town);
    expect(await run({ grid: { ...TOWN, lines: TOWN_IN_TABLES.lines } })).toBe(town);
    const { columns, rows } = TOWN_IN_TABLES.loads as { columns: string[]; rows: unknown[][] };
    const withNull = { ...TOWN_IN_TABLES, loads: { columns: [...columns, "scaling"], rows: [[...rows[0], null], [...rows[1], 1.5]] } };
    expect(gridIn(await run({ gridTables: withNull, show: ["grid"] }))).toEqual(JSON.parse(JSON.stringify(withNull)));
  });

  test("hears about mistakes in tables, once for each column or list", async () => {
    const { buses, loads, ...others } = TOWN_IN_TABLES as Record<string, { columns: string[]; rows: unknown[][] }>;
    const short = loads.rows.map((values) => values.slice(1));
    const wrong = {
      ...others, buses: { columns: ["name", "vn_kv", "zone"], rows: buses.rows.map((values) => [...values, 1]) },
      loads: { columns: loads.columns, rows: [...short, ...short, ...short, "Mill"] }, shunts: { rows: [] },
    };
    expect(await refusal({ gridTables: wrong })).toBe(
      "Nothing was calculated, because of mistakes in tables:\n" +
        "- shunts needs columns and rows, such as {\"columns\": [\"name\", \"vnKv\"], \"rows\": [[\"A\", 20], [\"B\", 20]]}.\n" +
        "- buses cannot have the columns vn_kv, zone. Its fields are name, inService, vnKv.\n" +
        "- Each row in loads needs 4 values, one for each column, or null. But row 1 (\"Market\") has 3, row 2 (\"Mill\") has 3, " +
        "row 3 (\"Market\") has 3, row 4 (\"Mill\") has 3, row 5 (\"Market\") has 3 and 2 more.",
    );
    expect(await refusal({ gridTables: { ...others, loads, buses, cables: loads } })).toContain('- "cables" is not a field of the grid.');
  });

  test("sends a grid once and then only changes, and every variant keeps its id", async () => {
    const town = await run({ grid: TOWN });
    const more = await run({ gridId: idIn(town), changes: { loads: [{ name: "Mill load", pMw: 0.25 }] } });
    expect(more).toContain('Changes:\n- Load "Mill load": pMw 0.05 -> 0.25.\nSolved');
    expect(more).toContain('Line "Street cable" 146.7%');

    const thicker = await run({ gridId: idIn(more), changes: { lines: [{ name: "Street cable", stdType: "NAYY 4x150 SE", parallel: 2 }] } });
    expect(lowest(thicker)).toBeGreaterThan(lowest(more));
    expect(thicker).toContain("all below 100%");

    expect(await run({ gridId: idIn(town) })).toBe(town);
    expect(new Set([town, more, thicker].map(idIn)).size).toBe(3);
  });

  test("compares variants in one call, with the same numbers as in calls of their own", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const variants = [0.02, 0.1, 0.25].map((pMw) => ({ loads: [{ name: "Mill load", pMw }] }));
    const text = await run({ gridId: id, variants });
    expect(text.startsWith(`gridId: ${id}\nEvery variant is made to the same grid on its own`)).toBe(true);
    const own = await Promise.all([{}, ...variants].map((changes) => run({ gridId: id, changes })));
    own.forEach((single, i) => {
      const [, , voltage, loading] = row(text, `${i} | `);
      expect(parseFloat(voltage)).toBeCloseTo(lowest(single), 3);
      expect(single).toContain(`${loading.split(" ").slice(1).join(" ")} ${loading.split(" ")[0]}%`);
      expect(row(text.split("voltage pu | ")[2], `${i} | `)[6]).toBe(row(single.replaceAll(", ", " | "), "Mill | ")[1]);
    });

    const moreSun = { name: "More sun", changes: { staticGenerators: [{ name: "Solar", pMw: 4 }] } };
    const named = await run({ gridId: id, changes: { frequencyHz: 60 }, variants: [moreSun] });
    expect(idIn(named)).not.toBe(id);
    expect(row(named, "More sun | ")[1]).toBe('Static generator "Solar": pMw 3 -> 4');
  });

  test("hears which variants have mistakes, and gets the others", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const [good, bad] = [{ loads: [{ name: "Mill load", pMw: 0.1 }] }, { loads: [{ name: "Mil load", pMw: 0.1 }] }];
    const text = await run({ gridId: id, variants: [bad, good] });
    expect(row(text, "2 | ")[1]).toBe('Load "Mill load": pMw 0.05 -> 0.1');
    expect(text).toMatch(/Not calculated, because of mistakes:\n- 1: There is no load named "Mil load"\. Closest names: "Mill load"/);
    expect(await refusal({ gridId: id, variants: [bad] })).toMatch(/^Every variant has a mistake:\n- 1: There is no load/);
    expect(await refusal({ gridId: id, variants: [3] })).toBe("variants[0] must be an object with lists such as buses and lines.");
    expect(await refusal({ gridId: id, variants: Array(101).fill(good) })).toBe("Send at most 100 variants at once.");
    expect(await refusal({ gridId: id, variants: [good], outages: ["lines"] })).toMatch(/^Send either variants or outages\./);
    expect(await refusal({ gridId: id, outages: ["cables"] })).toBe('outages can be lines, transformers, generators, not "cables".');
  });

  test("takes out one thing after the other, but only one of several parallel circuits", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const twoCables = { lines: [{ name: "Solar cable", parallel: 2 }] };
    const text = await run({ gridId: id, changes: twoCables, outages: ["lines", "transformers"] });
    expect(text).toContain(
      "Problems after 4 of 5 outages. Each list starts with the worst:\n" +
        "- buses without supply (4): Main transformer (5 buses with 4.05 MW of load), Overhead line (4 buses with 4.05 MW of load), " +
        "Local transformer (2 buses with 0.05 MW of load) and Street cable (1 bus with 0.05 MW of load)\n\nvariant | ",
    );
    expect(row(text, "Solar cable | ")[1]).toBe("one of 2 parallel lines out");
    expect(row(text, "Street cable | ").slice(1, 3)).toEqual(["line out", expect.stringMatching(/, none at Mill \(0\.05 MW of load cut off\)$/)]);
    expect(row(text, "Main transformer | ")[1]).toBe("transformer out");
    const generators = await run({ gridId: id, outages: ["generators"] });
    for (const { name } of [...TOWN.generators, ...TOWN.staticGenerators]) {
      expect(row(generators, `${name} | `)[1]).toMatch(/generator out$/);
    }
    const tooMuch = await run({ gridId: id, changes: { loads: [{ name: "Town load", pMw: 60 }] }, outages: ["lines"] });
    expect(tooMuch).toMatch(
      /\nNo solution\. The grid can carry only about \d+% .*\nThat is the grid without any outage, so there is nothing to compare outages with\.$/,
    );
    const allOut = { transformers: TOWN.transformers.map(({ name }) => ({ name, inService: false })) };
    expect(await refusal({ gridId: id, changes: allOut, outages: ["transformers"] })).toBe(
      "Nothing to take out: this grid has no transformers in service.",
    );
  });

  test("takes out transformers with three windings as well, and names them after their ends", async () => {
    const [main, local] = TOWN.transformers;
    const unit = { hvBus: "National grid", mvBus: "Substation", lvBus: "Works", stdType: "63/25/38 MVA 110/20/10 kV" };
    const grid = {
      ...TOWN, buses: [...TOWN.buses, { name: "Works", vnKv: 10 }], transformers: [local],
      threeWindingTransformers: [{ ...unit, shiftMvDegree: main.shiftDegree }],
      switches: [{ bus: "Substation", threeWindingTransformer: "National grid to Substation and Works" }],
    };
    const text = await run({ grid, outages: ["transformers"], show: ["transformers"] });
    expect(row(text, "National grid to Substation and Works | ")[1]).toBe("three-winding transformer out");
    expect(text).toMatch(/\nthree-winding transformer loading % \| National grid to Substation and Works\n/);
    const changes = { threeWindingTransformers: [{ name: "National grid to Substation and Works", tapPos: 3 }] };
    expect(await run({ gridId: idIn(text), changes })).toContain(
      '- Three-winding transformer "National grid to Substation and Works": tapPos unset -> 3.',
    );
  });

  test("opens and closes switches", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const open = await run({ gridId: id, changes: { switches: [{ name: "Solar switch", closed: false }] } });
    expect(open).toContain('Changes:\n- Switch "Solar switch": closed true -> false.\nSolved, but check this');
    expect(open).toContain("\nSolar park, no voltage\n");
    const couple = { switches: [{ name: "Coupler", bus: "Substation", toBus: "Market" }] };
    const joined = await run({ gridId: idIn(open), changes: couple });
    const voltageOf = (bus: string) => new RegExp(`\n${bus}, ([\\d.]+), `).exec(joined)![1];
    expect(voltageOf("Substation")).toBe(voltageOf("Market"));

    const variants = [{ name: "Open", switches: [{ name: "Solar switch", closed: false }] }, { name: "Joined", ...couple }];
    const compared = await run({ gridId: id, variants });
    expect(row(compared, "Open | ").slice(1, 3)).toEqual([
      'Switch "Solar switch": closed true -> false', expect.stringMatching(/, none at Solar park$/),
    ]);
    expect(row(compared, "Joined | ")[1]).toBe('Switch "Coupler" added (bus "Substation", toBus "Market")');
    expect(await refusal({ gridId: id, changes: { switches: [{ name: "S", bus: "Mill", line: "Solar cable" }] } })).toContain(
      '- Switch "S": bus is Mill, but Line "Solar cable" connects Market and Solar park.',
    );
  });

  test("stops generators at their reactive limits, in single answers and in comparisons", async () => {
    const limit = { generators: [{ name: "Power plant", minQMvar: -3 }] };
    const text = await run({ grid: TOWN, changes: limit });
    expect(text).toContain('\nGenerator "Power plant" supplies 5 MW and receives 3 Mvar.\n');
    expect(text).toMatch(/\nReactive limits: Generator "Power plant" is at minQMvar with 1\.03\d+ pu instead of 1\.01\.\n/);
    const compared = await run({ grid: TOWN, variants: [{ name: "Limited", ...limit }] });
    expect(row(compared.split("supplies MW / Mvar")[1], "Limited | ")[2]).toBe("5 / -3 at minQMvar");
    const sources = await run({ gridId: idIn(text), show: ["sources"] });
    expect(sources).toMatch(/\n\nsource, MW and Mvar supplied\nSupply, -3\.\d+, [\d.]+\nPower plant, 5, -3, at minQMvar$/);
    expect(await run({ gridId: idIn(text), show: ["generators", "externalGrids"] })).toBe(sources);
  });

  test("lets taps move by themselves", async () => {
    const taps = { name: "Main transformer", controlSide: "lv", vmLowerPu: 1.02, vmUpperPu: 1.04 };
    const off = { generators: [{ name: "Power plant", inService: false }] };
    const text = await run({ grid: TOWN, changes: { ...off, transformers: [{ ...taps, tapPos: 4 }] } });
    const [id, main] = [idIn(text), '\nAutomatic tap changers: Transformer "Main transformer"'];
    expect(text).toMatch(new RegExp(`${main} moved from tap 4 to -1, with 1\\.03\\d\\d pu at Substation\\.\n`));
    expect(await run({ gridId: id, show: ["tapChangers"] })).toMatch(/, bus with this voltage\nMain transformer, -1, 4, 1\.03\d\d, Substation$/);

    const more = { name: "More load", loads: [{ name: "Town load", pMw: "+400%", qMvar: "+400%" }] };
    const compared = await run({ gridId: id, variants: [more] });
    expect(compared).toMatch(/\n\ntap position \| Main transformer\n0 \| -1\nMore load \| -[23]$/);
    expect(await run({ gridId: id, outages: ["lines"] })).toContain("\nAutomatic tap changers stay where they were before the outage");

    const stopped = await run({ gridId: id, changes: { transformers: [{ name: "Main transformer", controlSide: null }] } });
    expect(stopped).toContain('- Transformer "Main transformer": controlSide "lv" -> unset.');
    expect(stopped).toContain("the taps stay at 4, because vmLowerPu and vmUpperPu do nothing without controlSide.");
    expect(stopped).not.toContain("Automatic tap changers");
    const failed = await run({ gridId: id, changes: { loads: [{ name: "Town load", pMw: 4000 }] }, show: ["tapChangers"] });
    expect(failed).toContain("\ntransformers in the grid, largest first:\n");
  });

  test("lets inverters set their reactive power, and shows what they do", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const points = [[0.98, 0.4], [0.99, 0], [1, 0], [1.02, -0.4]];
    const curve = (qCurve: unknown) => ({ staticGenerators: [{ name: "Solar", qCurve }] });
    const text = await run({ gridId: id, changes: curve(points) });
    expect(text).toContain('- Static generator "Solar": qCurve unset -> [[0.98,0.4],[0.99,0],[1,0],[1.02,-0.4]].');
    const grid = { ...TOWN, staticGenerators: [{ ...TOWN.staticGenerators[0], qCurve: points as Array<[number, number]> }] };
    const network = Network.fromJSON(grid);
    const result = runPowerFlow(network, { enforceReactiveLimits: true });
    expect(text.endsWith(summarize(network, result))).toBe(true);
    expect(text).toMatch(/\nStatic generator "Solar" supplies 3 MW and receives [\d.]+ Mvar\.\n/);

    // Asked for by name or as a list, there are the results and the data.
    const [byName, asList] = [await run({ gridId: idIn(text), show: ["Solar"] }), await run({ gridId: idIn(text), show: ["staticGenerators"] })];
    expect(byName).toMatch(/\n\nsource, MW and Mvar supplied\nSolar, 3, -[\d.]+\n\nIn the grid:\n/);
    expect(JSON.parse(byName.split("\nIn the grid:\n")[1])).toEqual({ staticGenerators: grid.staticGenerators });
    expect(asList).toMatch(/\nSolar, 3, -[\d.]+\n\nstaticGenerators in the grid, largest first:\nname, bus, pMw, qMvar, qCurve\nSolar, Solar park, 3, 0, \[\[0\.98,0\.4\],/);
    expect(withoutTables(gridIn(await run({ gridId: idIn(text), show: ["grid"] })))).toEqual(grid);

    // While it is out of service, there is only data.
    const off = await run({ gridId: idIn(text), changes: { staticGenerators: [{ name: "Solar", inService: false }] }, show: ["Solar", "staticGenerators"] });
    expect(off).not.toContain("There is no");
    expect(off).not.toContain("source, MW and Mvar supplied");
    expect(off).toMatch(/\nIn the grid:\n\{"staticGenerators":\[\{"name":"Solar",[^\n]*"inService":false/);

    // Some apps can only send the points as text.
    expect(idIn(await run({ gridId: id, changes: curve(JSON.stringify(points)) }))).toBe(idIn(text));
    expect(idIn(await run({ grid: { ...grid, staticGenerators: [{ ...grid.staticGenerators[0], qCurve: JSON.stringify(points) }] } }))).toBe(idIn(text));
    const variants = [{ name: "Points", ...curve(JSON.stringify(points)) }, { name: "Usual", ...curve("Q(V)") }, { name: "German", ...curve("Q(U)") }];
    const compared = await run({ gridId: id, variants });
    expect(parseFloat(row(compared, "Points | ")[2])).toBeCloseTo(lowest(text), 3);
    expect(row(compared, "Usual | ")[1]).toBe('Static generator "Solar": qCurve unset -> "Q(V)"');
    expect(compared).toContain('- German: Static generator "Solar": qCurve must be "Q(V)", "cosPhi(P)" or at least two points such as ');
    expect(await refusal({ gridId: id, changes: curve("[[0.98, 0.4]") })).toMatch(/^qCurve is not valid JSON: /);
  });

  test("gets details on request", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const text = await run({ gridId: id, changes: { transformers: [{ name: "Local transformer", tapPos: 1 }] }, show: ["grid"] });
    expect(withoutTables(gridIn(text))).toEqual({ ...TOWN, transformers: [TOWN.transformers[0], { ...TOWN.transformers[1], tapPos: 1 }] });
    expect(text).not.toContain("There is no");
  });

  test("can use the grid in an answer again, also from a file", async () => {
    const third = { loads: [{ name: "Mill load", pMw: 1 / 30 }], shunts: [{ name: "Capacitor", inService: false }] };
    const text = await run({ grid: TOWN, changes: third, show: ["grid"] });
    const grid = gridIn(text);
    expect(JSON.stringify(grid)).toContain('["Mill load","Mill",0.0333333,0.01]');
    const [, , ...results] = text.split("\nSolved, ")[1].split("The grid in the form of")[0].split("\n");
    const again = await run({ gridTables: grid });
    expect(again).toContain(results.join("\n").trim());

    const folder = mkdtempSync(join(tmpdir(), "grid-"));
    const [saved, wrong, other] = ["saved", "wrong", "other"].map((name) => join(folder, `${name}.json`));
    writeFileSync(saved, JSON.stringify(grid, null, 2));
    expect((await run({ gridFile: saved })).split("Solved")[1]).toBe(again.split("Solved")[1]);
    writeFileSync(wrong, JSON.stringify({ ...grid, loads: { columns: ["name", "bus", "pMw"], rows: [["Mill load", "Mill"]] } }));
    expect(await refusal({ gridFile: wrong })).toBe(
      'Nothing was calculated, because of mistakes in tables:\n- Each row in loads needs 3 values, one for each column, or null. But row 1 ("Mill load") has 2.',
    );
    // Something else with buses in it gives nothing away.
    for (const buses of [{ secret: 1 }, { columns: "secret", rows: [] }]) {
      writeFileSync(other, JSON.stringify({ buses, secret: {} }));
      expect(await refusal({ gridFile: other })).toMatch(/^Nothing was calculated, because powerlib cannot use other\.json:\n- This is not a grid file/);
    }
    writeFileSync(other, '{"buses": {"secret"');
    expect(await refusal({ gridFile: other })).not.toContain("secret");
    rmSync(folder, { recursive: true });
  });

  test("calculates a day with the values in a file, also for variants and with the gridId", async () => {
    const text = await run({ gridFile: "pandapower/values_over_time.json", overTime: {} });
    expect(text).toContain("\n24 hours from 2025-03-29 12:00 to 2025-03-30 11:00, in steps of 60 minutes.\n");
    const [, highest] = /highest (Line "line 2" [\d.]+)%/.exec(text)!;
    const variants = [{ name: "Shops", loads: [{ name: "Shop *", every: 2, pMw: 0.1, profile: "H0" }] }];
    const compared = await run({ gridId: idIn(text), overTime: {}, variants });
    const [name, percent] = [highest.slice(0, highest.lastIndexOf(" ")), highest.slice(highest.lastIndexOf(" ") + 1)];
    expect(compared).toContain(`\n0 | nothing | 0 | ${percent} ${name} on `);
    expect(compared).toContain('\nShops | Loads "Shop *" added at ');
  });

  test("raises all loads by a fifth, whatever they are now", async () => {
    const id = idIn(await run({ grid: { ...TOWN, loads: [{ ...TOWN.loads[0], scaling: 0.6 }, TOWN.loads[1]] } }));
    const more = await run({ gridId: id, changes: { loads: [{ name: "*", scaling: "+20%" }] } });
    expect(more).toContain("\nChanges:\n- Every load (2): scaling 0.6 -> 0.72 (1 of them) and scaling unset -> 1.2 (1 of them).\n");
    const compared = await run({ gridId: id, variants: [{ name: "More", loads: [{ name: "*", scaling: "+20%" }] }] });
    expect(parseFloat(row(compared, "More | ")[2])).toBeCloseTo(lowest(more), 3);
    expect(await refusal({ gridId: id, changes: { loads: [{ name: "*", scaling: "120%" }] } })).toContain('scaling "120%" is not clear.');
    // Both lists feed power into the grid, so it is easy to mix them up.
    const without = await run({ gridId: id, variants: [{ name: "Night", generators: [{ name: "Solar", inService: false }] }] });
    expect(row(without, "Night | ")[1]).toBe('Static generator "Solar": inService true -> false');
  });

  test("finds out what the grid says about a name, and what is connected to it", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const data = async (...show: string[]) => JSON.parse((await run({ gridId: id, show })).split("\nIn the grid:\n")[1]);
    expect(await data("Solar cable")).toEqual({ lines: [TOWN.lines[1]], switches: TOWN.switches });
    expect(await data("Market", "Capacitor")).toEqual({
      buses: [TOWN.buses[2]], lines: [TOWN.lines[0], TOWN.lines[1]], transformers: [TOWN.transformers[1]], loads: [TOWN.loads[0]],
      shunts: TOWN.shunts, switches: TOWN.switches,
    });
    // Loads have no results of their own, but they do exist.
    expect(await run({ gridId: id, show: ["Mill load"] })).not.toContain("There is no");
    expect(await run({ gridId: id, show: ["Mil load"] })).toMatch(/\nThere is no bus, line, transformer or source named "Mil load"\. [^\n]*$/);
  });

  test("gets lists that have no results: the largest loads and the open switches", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ name: `Shop ${i}`, bus: "Mill", pMw: i / 1e6 / 3, ...(i === 7 && { scaling: 1000 }) }));
    const { shunts: _, ...others } = TOWN;
    const switches = [...TOWN.switches, { name: "Tie", bus: "Substation", toBus: "Solar park", closed: false }];
    const text = await run({ grid: { ...others, loads: many, switches }, show: ["loads", "switches", "shunts"] });
    const [, loads] = text.split("\n\nloads in the grid, largest first, 100 of 120:\n");
    expect(loads.split("\n").slice(0, 3)).toEqual([
      "name, bus, pMw, scaling", "Shop 7, Mill, 0.00000233333, 1000", "Shop 119, Mill, 0.0000396667, default",
    ]);
    expect(loads.split("\n\n")[0].split("\n")).toHaveLength(101);
    expect(text).toContain(
      "\n\nswitches in the grid, open ones first:\nname, bus, line, closed, toBus\n" +
        "Tie, Substation, default, false, Solar park\nSolar switch, Market, Solar cable, true, default\n\nThe grid has no shunts.",
    );
  });

  test("gets what heaters draw at the voltage they have", async () => {
    const grid = {
      buses: [{ name: "Station", vnKv: 20 }, { name: "Village", vnKv: 20 }],
      externalGrids: [{ name: "Grid", bus: "Station" }],
      lines: [{ name: "Cable", fromBus: "Station", toBus: "Village", lengthKm: 10, stdType: "NA2XS2Y 1x150 RM/25 12/20 kV" }],
      loads: [{ name: "Heaters", bus: "Village", pMw: 6, constZPPercent: 100 }],
    };
    const text = await run({ grid });
    const [, drawn] = /\. Loads draw ([\d.]+) MW, instead of 6 MW at 1 pu\.\n/.exec(text)!;
    const [, vmPu] = /\nVillage, ([\d.]+), /.exec(text)!;
    expect(Number(vmPu)).toBeLessThan(0.98);
    expect(Number(drawn)).toBeCloseTo(6 * Number(vmPu) ** 2, 2);
    const usual = await run({ gridId: idIn(text), changes: { loads: [{ name: "Heaters", constZPPercent: null }] } });
    expect(usual).toContain("Loads draw 6 MW.");
  });

  test("sees motors among the data, although only short circuits need more than a load", async () => {
    const motors = [
      { name: "Saw", bus: "Mill", pnMechMw: 0.02, cosPhi: 0.85, lrcPu: 6 },
      { name: "Pump", bus: "Market", pnMechMw: 0.4, cosPhi: 0.9, efficiencyPercent: 80 },
    ];
    const text = await run({ grid: { ...TOWN, motors }, show: ["motors"] });
    expect(text.split("\n\n").at(-1)).toBe(
      "motors in the grid, largest first:\nname, bus, pnMechMw, cosPhi, lrcPu, efficiencyPercent\n" +
        "Pump, Market, 0.4, 0.9, default, 80\nSaw, Mill, 0.02, 0.85, 6, default",
    );
    expect(text).toContain("Loads draw 4.57 MW.");
    const off = await run({ gridId: idIn(text), changes: { loads: [{ name: "Pump", inService: false }] }, show: ["Pump"] });
    expect(off).toContain('Changes:\n- Motor "Pump": inService true -> false.\n');
    expect(off).toContain(`In the grid:\n${JSON.stringify({ motors: [{ ...motors[1], inService: false }] })}`);
  });

  test("sees earthing transformers among the data, although only faults to earth need them", async () => {
    const earthingTransformers = [{ name: "Petersen", bus: "Market", x0Ohm: 20, xnOhm: 300 }];
    const text = await run({ grid: { ...TOWN, earthingTransformers }, show: ["earthingTransformers"] });
    expect(text.split("\n\n").at(-1)).toBe(
      "earthingTransformers in the grid, in the given order:\nname, bus, x0Ohm, xnOhm\nPetersen, Market, 20, 300",
    );
  });

  test("sees data without results next to variants and outages, too", async () => {
    const switches = [...TOWN.switches, { name: "Tie", bus: "Substation", toBus: "Solar park", closed: false }];
    const id = idIn(await run({ grid: { ...TOWN, switches } }));
    const variants = [{ name: "Tied", switches: [{ name: "Tie", closed: true }] }];
    const compared = await run({ gridId: id, variants, show: ["switches", "Mill load", "Mill", "Tie", "Till"] });
    const open = "name, bus, line, closed, toBus\nTie, Substation, default, false, Solar park\nSolar switch, Market, Solar cable, true, default";
    expect(compared).toContain(`\n\nswitches in the grid that all variants start from, open ones first:\n${open}\n\n`);
    // The bus has results. What is connected to it would make every comparison longer.
    const data = { loads: [TOWN.loads[1]], switches: [switches[1]] };
    expect(compared.split("\n\n").at(-1)).toBe(`In the grid that all variants start from:\n${JSON.stringify(data)}`);
    expect(compared.match(/There are no results for .*/g)).toEqual([expect.stringMatching(/^There are no results for "Till"\. Closest names: "Mill"/)]);

    const outages = await run({ gridId: id, outages: ["lines"], show: ["switches"] });
    expect(outages).toMatch(/^variant \| .*\n0 \| /m);
    expect(outages.endsWith(`\n\nswitches in the grid, open ones first:\n${open}`)).toBe(true);

    // Without any solution, everything has only data.
    const heavy = { gridId: id, changes: { loads: [{ name: "Town load", pMw: 4000 }] } };
    for (const kind of [{ variants }, { outages: ["lines"] }]) {
      const text = await run({ ...heavy, ...kind, show: ["loads", "lines"] });
      expect(text).toMatch(/\n\nloads in the grid.*, largest first:\nname, .*\nTown load, .*\n[^]*\n\nlines in the grid.*, longest first:\nname, /);
      expect(text).not.toContain("There are no results");
    }
  });

  test("only gets the open switches if there are many", async () => {
    const cables = Array.from({ length: 30 }, (_, i) => ({ name: `Cable ${i}`, fromBus: "Station", toBus: "Mill", lengthKm: 1, stdType: "NAYY 4x150 SE" }));
    const switches = cables.map(({ name }, i) => ({ name: `Switch ${i}`, bus: "Mill", line: name, closed: i !== 17 }));
    const id = idIn(await run({ grid: { ...TOWN, lines: [...TOWN.lines, ...cables], switches } }));
    const text = await run({ gridId: id, show: ["switches"] });
    expect(text.split("\n\n").at(-1)).toBe("switches in the grid, only the open ones, 1 of 30:\nname, bus, line, closed\nSwitch 17, Mill, Cable 17, false");
    const closed = await run({ gridId: id, changes: { switches: [{ name: "Switch 17", closed: true }] }, show: ["switches", "Switch 3"] });
    expect(closed).toContain("\n\nAll 30 switches in the grid are closed. Ask for single ones by name.\n\n");
    expect(closed).toContain('"switches":[{"name":"Switch 3","bus":"Mill","line":"Cable 3","closed":true}]');
  });

  test("does not get a large grid in full", async () => {
    const loads = Array.from({ length: 1000 }, (_, i) => ({ name: `Shop ${i}`, bus: "Mill", pMw: 1e-6 }));
    const text = await run({ grid: { ...TOWN, loads }, show: ["grid", "Mill"] });
    expect(text).toMatch(/\nIn the grid, the first 50 of 1002 items:\n\{.*\}\n\nThe grid is too large to show in full\. Put "loads", /);
    // Many items are shorter as a table.
    expect(text).toContain('"lines":[{"name":"Street cable",');
    expect(text).toContain('"loads":{"columns":["name","bus","pMw"],"rows":[["Shop 0","Mill",0.000001],');
    expect(text.length).toBeLessThan(5_000);
  });

  test("gets single rows and whole tables of a grid that is too large to be shown in full", async () => {
    const buses = Array.from({ length: 21 }, (_, i) => ({ name: `Village ${i}`, vnKv: 20 }));
    const cable = { lengthKm: 1, stdType: "NA2XS2Y 1x240 RM/25 12/20 kV" };
    const lines = buses.slice(1).map(({ name }, i) => ({ name: `Cable ${i + 1}`, fromBus: buses[i].name, toBus: name, ...cable }));
    const supply = { externalGrids: [{ name: "Supply", bus: "Village 0" }], loads: [{ name: "Village 20", bus: "Village 20", pMw: 4 }] };
    const short = await run({ grid: { buses, lines, ...supply } });
    expect(short).not.toContain("Cable 7");
    const long = await run({ gridId: idIn(short), show: ["Cable 7", "buses"] });
    expect(long.match(/^(Cable|Village) \d+(?=, \d)/gm)).toEqual([...buses.map(({ name }) => name), "Cable 7"]);
    // A bus and a load share this name. The bus has results.
    expect(await run({ gridId: idIn(short), show: ["Village 20"] })).toMatch(/\nVillage 20, 0\.9\d+, [^\n]*, 4, 0\n\nIn the grid:\n/);
  });

  test("can correct a grid without sending it again", async () => {
    const [overhead, ...cables] = TOWN.lines;
    const { lengthKm, ...withoutLength } = overhead;
    const text = await refusal({ grid: { ...TOWN, lines: [{ ...withoutLength, length_km: lengthKm }, ...cables], loads: [{ name: "Town load", bus: "Markt", pMw: 4 }] } });
    expect(text.split("\n").slice(0, 4)).toEqual([
      "Nothing was calculated, because of mistakes in the grid:",
      '- Line "Overhead line": lengthKm is missing. "length_km" is not a field here. Did you mean "lengthKm"?',
      '- Load "Town load": bus must be an existing bus, got "Markt". Closest names: "Market", "Mill", "Station".',
      `The grid is kept as ${idIn(text)}. Send only the corrections, as changes to it.`,
    ]);
    const half = await refusal({ gridId: idIn(text), changes: { lines: [{ name: "Overhead line", lengthKm }] } });
    expect(half).toContain(`with these changes, and as ${idIn(text)} without them`);
    const whole = await run({ gridId: idIn(half), changes: { loads: [{ name: "Town load", bus: "Market" }] } });
    expect(whole).toContain("Solved, no warnings.");
  });

  test("hears what is wrong with a grid that cannot be right, and with changes", async () => {
    const swapped = { ...TOWN.transformers[1], hvBus: "Station", lvBus: "Market" };
    expect(await refusal({ grid: { ...TOWN, transformers: [TOWN.transformers[0], swapped] } })).toContain(
      '- Transformer "Local transformer": it is rated 20/0.4 kV, but hvBus has 0.4 kV and lvBus has 20 kV. hvBus and lvBus look swapped.',
    );
    const id = idIn(await run({ grid: TOWN }));
    expect(await refusal({ gridId: id, changes: { loads: [{ name: "Mil load", pMw: 1 }] } })).toBe(
      `Nothing was calculated, because of mistakes in changes:\n- There is no load named "Mil load". Closest names: "Mill load", "Town load". To add a new one, give bus as well.\nThe grid is still ${id}.`,
    );
  });

  test("gets the reason when there is no solution", async () => {
    const text = await run({ grid: { ...TOWN, loads: [{ name: "Town load", bus: "Market", pMw: 4000 }] } });
    expect(text).toMatch(/\nNo solution\. The grid can carry only about \d\.\d+% of this load \(4,000 MW, .*\)\. .* 4000 kW is 4\.$/);
  });

  test("sees the data of the grid when there is no solution, to find out why", async () => {
    // Somebody wrote 200 m as 20 km.
    const [overhead, solar, street] = TOWN.lines;
    const id = idIn(await run({ grid: { ...TOWN, lines: [overhead, solar, { ...street, lengthKm: 20 }] } }));
    const about = async (...show: string[]) => {
      const [first, ...parts] = (await run({ gridId: id, show })).split("\n\n");
      expect(first).toMatch(/\nNo solution\. .* across Line "Street cable"\./);
      return parts;
    };
    const [lines, ...others] = await about("lines", "transformers", "sources");
    expect(lines.split("\n").map((row) => row.split(", ").slice(0, 4).join(", "))).toEqual([
      "lines in the grid, longest first:", "name, fromBus, toBus, lengthKm",
      "Street cable, Station, Mill, 20", "Overhead line, Substation, Market, 8", "Solar cable, Market, Solar park, 4.5",
    ]);
    expect(others.map((table) => table.split("\n").map((row) => row.split(", ")[0]))).toEqual([
      ["transformers in the grid", "name", "Main transformer", "Local transformer"],
      ["externalGrids in the grid", "name", "Supply"],
      ["generators in the grid", "name", "Power plant"],
    ]);
    expect(await about("buses")).toEqual([expect.stringMatching(/^buses in the grid, highest voltage first:\nname, vnKv\nNational grid, 110\n/)]);
    expect(await about("Street cable", "Street cabel")).toEqual([
      'The grid has nothing named "Street cabel".', expect.stringMatching(/^In the grid:\n\{"lines":\[\{"name":"Street cable",.*"lengthKm":20,/),
    ]);
  });

  test("hears about arguments that do not exist or do not fit together", async () => {
    expect(await refusal({ network: TOWN })).toBe("run_power_flow has no argument network. The arguments are grid, gridTables, gridFile, gridId, changes, variants, outages, overTime, show.");
    for (const nothing of [{}, undefined, { changes: {} }, { gridId: "", gridFile: "", grid: null }]) {
      expect(await refusal(nothing)).toBe("Send a grid, the path of a grid file as gridFile, or the gridId of an earlier answer.");
    }
    expect(await refusal({ grid: TOWN, gridId: "grid-1" })).toBe(
      "Send only one of grid and gridId. To change the grid behind a gridId or in a file, use changes.",
    );
    expect(await refusal({ gridFile: ["a.json"] })).toBe("gridFile must be text.");
    expect(await refusal({ gridId: "grid-0123456789" })).toBe('There is no "grid-0123456789". Ids are forgotten when the server restarts, so send the grid or its file again.');
    expect(await refusal({ gridId: "My village" })).toBe('There is no "My village". Use the gridId from the first line of an earlier answer.');
    expect(await refusal({ grid: "{" })).toContain("grid is not valid JSON: ");
    expect(await refusal({ grid: [] })).toBe("grid must be an object with lists such as buses and lines.");
    expect(await refusal({ grid: TOWN, show: { buses: true } })).toBe("show must be a list of names.");
    expect(await refusal({ kind: "busbar" }, "find_standard_types")).toBe('kind must be "cable" or "overhead line" or "transformer".');
  });

  test("can send what models sometimes send: JSON as text, null, one name instead of a list, no names", async () => {
    const plain = await run({ grid: TOWN, show: ["grid"] });
    expect(await run({ grid: JSON.stringify(TOWN), gridId: null, changes: null, show: "grid" })).toBe(plain);

    const nameless = (items: readonly object[]) => items.map((item) => ({ ...item, name: undefined }));
    const switches = [{ bus: "Market", transformer: "Local transformer" }, { bus: "Market", toBus: "Solar park", closed: false }];
    const twice = { ...TOWN, lines: nameless([...TOWN.lines, TOWN.lines[2]]), loads: nameless(TOWN.loads), switches };
    const text = await run({ grid: twice });
    expect(text).toContain("\nStation to Mill, ");
    const changed = await run({ gridId: idIn(text), changes: { lines: [{ name: "Station to Mill (2)", inService: false }], loads: [{ name: "Mill", pMw: 0.1 }] } });
    expect(changed).toContain('- Line "Station to Mill (2)": inService true -> false.\n- Load "Mill": pMw 0.05 -> 0.1.');
    const switched = ["Market to Local transformer", "Market to Solar park"].map((name) => ({ name, closed: false }));
    expect(await run({ gridId: idIn(text), changes: { switches: switched } })).toContain(
      '- Switch "Market to Local transformer": closed true -> false.\n- Switch "Market to Solar park": already like that.',
    );
  });

  test("finds standard types that fit", async () => {
    const find = async (args: unknown) => (await client.call("find_standard_types", args)).text;
    expect(await find({ kind: "cable", vnKv: 0.4 })).toBe(
      `Standard cables for 1 kV at 50 Hz, smallest first:
stdType | made for kV | maxIKa | rOhmPerKm | xOhmPerKm | cNfPerKm
NAYY 4x50 SE | 1 | 0.142 | 0.642 | 0.083 | 210
NAYY 4x120 SE | 1 | 0.242 | 0.253 | 0.08 | 264
NAYY 4x150 SE | 1 | 0.27 | 0.208 | 0.08 | 261`,
    );
    expect((await find({ kind: "cable" })).split("\n")).toHaveLength(2 + 19);
    expect((await find({ kind: "overhead line" })).split("\n")).toHaveLength(2 + 32 + 1);
    expect(await find({ kind: "overhead line", vnKv: 400 })).toBe(
      `Standard overhead lines for 380 kV at 50 Hz, smallest first:
stdType | made for kV | maxIKa | rOhmPerKm | xOhmPerKm | cNfPerKm
490-AL1/64-ST1A 4-bundle 380.0 | 380 | 3.84 | 0.01475 | 0.253 | 14
679-AL1/86-ST1A 4-bundle 380.0 | 380 | 4.6 | 0.0105 | 0.25 | 14.6
The data of a bundle are those of all its conductors together.`,
    );
    expect(await find({ kind: "overhead line", vnKv: 22 })).toContain("overhead lines for 20 kV");
    const [title, , ...rows] = (await find({ kind: "cable", vnKv: 20 })).split("\n");
    expect(title).toBe("Standard cables for 20 kV at 50 Hz, smallest first:");
    const limits = rows.map((row) => Number(row.split(" | ")[2]));
    expect(limits).toEqual([...limits].sort((a, b) => a - b));
    expect(await find({ kind: "overhead line", vnKv: 765 })).toBe("There are no standard overhead lines for 765 kV, only for 1, 10, 20, 110, 220, 380 kV.");
    const [two, three] = (await find({ kind: "transformer", vnKv: 20 })).split("\n\n");
    expect(two.match(/^[\d.]+ MVA .*20/gm)).toHaveLength(6);
    expect(two.split("\n").slice(1, 3)).toEqual([
      "stdType | snMva | vkPercent | vkrPercent | pfeKw | i0Percent | vectorGroup | shiftDegree | tap changer",
      "63 MVA 110/20 kV | 63 | 18 | 0.32 | 22 | 0.04 | YNd5 | 150 | hv, -9 to 9, 1.5% per step",
    ]);
    expect(three).toBe(
      `Standard transformers with three windings for 20 kV, for the list threeWindingTransformers:
stdType | MVA of each winding | vkHvPercent, vkMvPercent, vkLvPercent | vkrHvPercent, vkrMvPercent, vkrLvPercent | pfeKw | i0Percent | vectorGroup | tap changer
63/25/38 MVA 110/20/10 kV | 63, 25, 38 | 10.4, 10.4, 10.4 | 0.28, 0.32, 0.35 | 35 | 0.89 | unknown | hv, -10 to 10, 1.2% per step`,
    );
    const large = await find({ kind: "transformer", vnKv: 380 });
    expect(large).not.toContain("three windings");
    expect(large).toContain("| unknown | 0 | ");
    expect(await find({ kind: "cable", vnKv: "20 kV" })).toBe("vnKv must be a voltage in kV.");
    expect(await find({ kind: "transformer", vnKv: 33 })).toContain("only for 380/110, 220/110, 110/20, 110/10, 20/0.4, 10/0.4 kV.");
  });
});
