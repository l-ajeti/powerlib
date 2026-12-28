import { fileURLToPath } from "node:url";
import {
  CallToolResultSchema, DiscoverResultSchema, InitializeResultSchema, ListToolsResultSchema,
} from "@modelcontextprotocol/core";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { gridSchema } from "powerlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TOWN } from "../../tests/checks/town.ts";
import { Client, CLIENT_INFO, type ProtocolVersion } from "./client.ts";
import { GUIDE, QUESTION, rightAnswer } from "./setup-guide.ts";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const start = (version: ProtocolVersion = "2025-11-25") => Client.start(version, process.execPath, [SERVER]);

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
    expect(hello.instructions).toContain("run_power_flow");

    const { tools } = ListToolsResultSchema.parse(await client.request("tools/list"));
    expect(tools.map(({ name }) => name)).toEqual(["run_power_flow", "find_standard_types"]);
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
    expect(JSON.stringify(tools).length).toBeLessThan(13_000);
  });

  test("names every field of a transformer with three windings", () => {
    const { grid } = tools[0].inputSchema.properties as { grid: { properties: Record<string, { description: string }> } };
    const { description } = grid.properties.threeWindingTransformers;
    const fields = Object.keys(gridSchema.properties.threeWindingTransformers.items.properties);
    expect(fields.filter((field) => field !== "name" && !new RegExp(`\\b${field}\\b`).test(description))).toEqual([]);
  });

  test("matches what the server accepts", () => {
    const validate = new AjvJsonSchemaValidator().getValidator(tools[0].inputSchema as object);
    const valid = (args: unknown) => validate(args).valid;
    expect(validate({ grid: TOWN, show: ["buses"] })).toMatchObject({ valid: true });
    expect(valid({ gridId: "grid-1", changes: { loads: [{ name: "Mill load", pMw: 1 }], frequencyHz: 60 } })).toBe(true);
    expect(valid({ grid: { ...TOWN, loads: [{ bus: "Mill", pMw: 1 }] } })).toBe(false);
    expect(valid({ grid: { ...TOWN, loads: [{ name: "L", bus: "Mill", p_mw: 1 }] } })).toBe(false);
    expect(valid({ gridId: "grid-1", change: {} })).toBe(false);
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
  const lowest = (text: string): number => Number(/Voltage: from ([\d.]+) pu/.exec(text)![1]);

  test("gives the answer that the setup guide promises", async () => {
    expect(GUIDE).toContain(rightAnswer(await run(QUESTION)));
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

  /** The row of a table that starts with these cells. */
  const row = (text: string, start: string): string[] => text.split("\n").find((line) => line.startsWith(start))!.split(" | ");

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
      "Problems after 4 of 5 outages, the worst first:\n" +
        "- buses without supply (4): Main transformer, Overhead line, Local transformer and Street cable\n\nvariant | ",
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
    expect(row(compared, "Joined | ")[1]).toBe('Switch "Coupler" added');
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
  });

  test("gets details on request", async () => {
    const id = idIn(await run({ grid: TOWN }));
    const text = await run({ gridId: id, changes: { transformers: [{ name: "Local transformer", tapPos: 1 }] }, show: ["grid"] });
    const grid = JSON.parse(text.split("The grid as JSON:\n")[1]);
    expect(grid).toEqual({ ...TOWN, transformers: [TOWN.transformers[0], { ...TOWN.transformers[1], tapPos: 1 }] });
    expect(text).not.toContain("There is no");
  });

  test("gets single rows and whole tables of a grid that is too large to be shown in full", async () => {
    const buses = Array.from({ length: 21 }, (_, i) => ({ name: `Village ${i}`, vnKv: 20 }));
    const cable = { lengthKm: 1, stdType: "NA2XS2Y 1x240 RM/25 12/20 kV" };
    const lines = buses.slice(1).map(({ name }, i) => ({ name: `Cable ${i + 1}`, fromBus: buses[i].name, toBus: name, ...cable }));
    const supply = { externalGrids: [{ name: "Supply", bus: "Village 0" }], loads: [{ name: "Load", bus: "Village 20", pMw: 4 }] };
    const short = await run({ grid: { buses, lines, ...supply } });
    expect(short).not.toContain("Cable 7");
    const long = await run({ gridId: idIn(short), show: ["Cable 7", "buses"] });
    expect(long.match(/^(Cable|Village) \d+(?=, \d)/gm)).toEqual([...buses.map(({ name }) => name), "Cable 7"]);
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

  test("hears about arguments that do not exist or do not fit together", async () => {
    expect(await refusal({ network: TOWN })).toBe("run_power_flow has no argument network. The arguments are grid, gridId, changes, variants, outages, show.");
    expect(await refusal({})).toBe("Send a grid, or the gridId of an earlier answer.");
    expect(await refusal(undefined)).toBe("Send a grid, or the gridId of an earlier answer.");
    expect(await refusal({ changes: {} })).toBe("Send a grid, or the gridId of an earlier answer.");
    expect(await refusal({ grid: TOWN, gridId: "grid-1" })).toContain("Send either grid or gridId, not both.");
    expect(await refusal({ gridId: "grid-0123456789" })).toBe('There is no "grid-0123456789". Ids are forgotten when the server restarts, so send the whole grid again.');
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
    expect(three).toBe(
      `Standard transformers with three windings for 20 kV, for the list threeWindingTransformers:
stdType | MVA of each winding | vkHvPercent, vkMvPercent, vkLvPercent | vkrHvPercent, vkrMvPercent, vkrLvPercent | pfeKw | i0Percent | tap changer
63/25/38 MVA 110/20/10 kV | 63, 25, 38 | 10.4, 10.4, 10.4 | 0.28, 0.32, 0.35 | 35 | 0.89 | hv, -10 to 10, 1.2% per step`,
    );
    expect(await find({ kind: "transformer", vnKv: 380 })).not.toContain("three windings");
    expect(await find({ kind: "cable", vnKv: "20 kV" })).toBe("vnKv must be a voltage in kV.");
    expect(await find({ kind: "transformer", vnKv: 33 })).toContain("only for 380/110, 220/110, 110/20, 110/10, 20/0.4, 10/0.4 kV.");
  });
});
