import { existsSync, globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import * as powerlib from "../src/index.ts";
import { gridSchema, Network, runPowerFlow, runShortCircuit } from "../src/index.ts";
import { batteriesAsLoads, USUAL_BATTERY } from "../src/model/batteries.ts";
import * as profiles from "../src/profiles/germany-2019.ts";

const ROOT = new URL("..", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
const README = read("README.md");

/** The words in `backticks`. */
const codeIn = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map(([, code]) => code);
/** The rows below the title row of a table in the README. */
const table = (title: string): string[][] => {
  const [, rows] = README.split(`${title}\n`)[1].split(/^\|[-|]+\n/m);
  return rows.split("\n\n")[0].split("\n").map((row) => row.split("|").slice(1, -1).map((cell) => cell.trim()));
};

describe("the examples in the README print what it says", () => {
  // The output follows as a block of text, or as a quote if it is one long line. Code without an import goes on from the
  // example before it.
  const example = /```ts\n([^]*?)```\n\n(?:```text\n([^]*?)\n```|> (.*))/g;
  const examples = [...README.matchAll(example)].map(([, code, block, quote]) => ({ code, output: block ?? quote }));
  test("all of them are found", () => expect(examples.length).toBe(README.split("```ts\n").length - 1));

  /** The modules that the examples import. The grid files they open are those of the questions for AI models. */
  const modules: Record<string, object> = {
    powerlib,
    "powerlib/profiles": profiles,
    "node:fs": { readFileSync: (file: string, encoding: "utf8") => readFileSync(new URL(`mcp/evals/files/${file}`, ROOT), encoding) },
  };

  test.each(examples.map((_, i) => i))("example %i", (i) => {
    let first = i;
    while (!examples[first].code.startsWith("import ")) first--;
    const printed: string[][] = [];
    const parts = examples.slice(first, i + 1).map(({ code }) => `printed.push([]);\n${code}`);
    const code = parts.join("\n").replace(/^import (\{.*\}) from (".*");$/gm, "const $1 = modules[$2];");
    const log = (...words: unknown[]): unknown => printed.at(-1)!.push(words.join(" "));
    new Function("modules", "printed", "console", code)(modules, printed, { log });
    expect(printed.at(-1)!.join("\n")).toBe(examples[i].output);
  }, 30_000); // Drawing phases for a whole year takes some seconds.
});

describe("the tables in the README match the code", () => {
  /** Fields that a power flow does without, by the method. */
  const forFaults = ["| | For short circuits only, with the default |", "| | For faults to earth only, with the default |"].flatMap(
    (title) => table(title).map(([add, fields]) => ({ method: codeIn(add)[0], fields: codeIn(fields) })),
  );
  const VALUES: Record<string, unknown> = {
    vnKv: 20, bus: "A", fromBus: "A", toBus: "B", hvBus: "A", mvBus: "C", lvBus: "B", lengthKm: 1, rOhmPerKm: 0.2,
    xOhmPerKm: 0.1, cNfPerKm: 200, snMva: 1, vnHvKv: 20, vnMvKv: 20, vnLvKv: 20, vkPercent: 6, vkrPercent: 1, pMw: 1,
    qMvar: 1, snHvMva: 1, snMvMva: 1, snLvMva: 1, vkHvPercent: 6, vkMvPercent: 6, vkLvPercent: 6, vkrHvPercent: 1,
    vkrMvPercent: 1, vkrLvPercent: 1, pnMechMw: 1, cosPhi: 0.9, x0Ohm: 30, capacityMwh: 0.01,
  };
  type List = Exclude<keyof typeof gridSchema.properties, "name" | "frequencyHz" | "transformerModel">;
  const lists = Object.entries(gridSchema.properties).filter(([, { type }]) => type === "array").map(([list]) => list as List);

  test.each(table("| Add it with | Required | Optional, with its default |"))("%s", (add, required, optional) => {
    const [method] = codeIn(add);
    const net = new Network();
    for (const name of ["A", "B", "C"]) net.addBus({ name, vnKv: 20 });
    const given = codeIn(required).filter((field) => field in VALUES).map((field) => [field, VALUES[field]]);
    const before = lists.map((list) => net[list].size);
    const id = (net[method as "addBus"] as (input: unknown) => never)(Object.fromEntries(given));
    const list = lists.find((name, i) => net[name].size > before[i])!;

    const { items } = gridSchema.properties[list] as { items: { properties: object; required: readonly string[] } };
    const known = Object.keys(items.properties).filter((field) => field !== "name" && field !== "inService");
    const documented = [
      ...codeIn(required), ...codeIn(optional.replaceAll("as `tapNeutral`", "")),
      ...forFaults.filter((row) => row.method === method).flatMap(({ fields }) => fields),
    ];
    expect([...new Set(documented)].sort()).toEqual(known.sort());
    expect(codeIn(required)).toEqual(expect.arrayContaining(items.required.filter((field) => field !== "name")));

    const built = Object.entries((net[list] as { get(id: never): object }).get(id)).filter(([, value]) => value !== undefined);
    // A battery only gets its usual values later, because the results name those that nobody has given.
    const usual = list === "batteries" ? { ...USUAL_BATTERY, ...batteriesAsLoads(net)[0] } : {};
    for (const [, field, value] of optional.matchAll(/`(\w+)` (\d+|true|false|"[\w ]+")/g)) {
      expect({ ...usual, ...Object.fromEntries(built) }).toHaveProperty(field, JSON.parse(value));
    }
  });

  test("the lists of a grid in JSON", () => {
    const [sentence] = README.split("A grid can also be plain JSON")[1].split(". ");
    expect(codeIn(sentence).sort()).toEqual([...lists].sort());
  });

  test("the results", () => {
    const result = runPowerFlow(Network.fromJSON({
      buses: [{ name: "X", vnKv: 20 }, { name: "Y", vnKv: 20 }, { name: "Z", vnKv: 0.4 }, { name: "V", vnKv: 110 }, { name: "W", vnKv: 10 }],
      externalGrids: [{ name: "X", bus: "X" }],
      lines: [{ name: "X", fromBus: "X", toBus: "Y", lengthKm: 1, stdType: "NA2XS2Y 1x150 RM/25 12/20 kV" }],
      transformers: [{ name: "X", hvBus: "Y", lvBus: "Z", stdType: "0.4 MVA 20/0.4 kV" }],
      threeWindingTransformers: [{ name: "X", hvBus: "V", mvBus: "X", lvBus: "W", stdType: "63/25/38 MVA 110/20/10 kV" }],
      generators: [{ name: "X", bus: "Y", pMw: 0.1 }],
      staticGenerators: [{ name: "X", bus: "Y", pMw: 0.1, maxFeedInPercent: 60 }],
      loads: [{ name: "X", bus: "Z", pMw: 0.1 }],
      shunts: [{ name: "X", bus: "Y", qMvar: -0.1 }],
      batteries: [{ name: "X", bus: "Z", capacityMwh: 0.01 }],
    }));
    const rows = table("| | Fields |").map(([what, fields]) => [codeIn(what)[0], codeIn(fields)] as const);
    expect(rows.length).toBe(11);
    for (const [what, fields] of rows) {
      const item = new Function("result", "name", `return ${what};`)(result, "X") as object;
      expect([what, ...Object.keys(item).filter((key) => key !== "id" && key !== "name").sort()]).toEqual([what, ...fields.sort()]);
    }
  });

  test("the results of a short circuit", () => {
    const network = Network.fromJSON({ buses: [{ name: "X", vnKv: 20 }], externalGrids: [{ bus: "X", sScMaxMva: 500 }] });
    const fields = Object.keys(runShortCircuit(network).bus("X")).filter((key) => key !== "id" && key !== "name");
    const [, sentences] = README.split("```\n\n`result.bus(name)` has the current");
    expect(codeIn(sentences.split("\n")[0]).sort()).toEqual(fields.sort());
  });

  test.each([
    ["| Option | Default | |", "PowerFlowOptions", "src/engine.ts"],
    ["| For short circuits | Default | |", "ShortCircuitOptions", "src/short-circuit.ts"],
    ["| Over time | Default | |", "TimeSeriesOptions", "src/time-series.ts"],
    ["| With unknown phases | Default | |", "UnknownPhasesOptions", "src/unknown-phases.ts"],
  ])("the options in %s", (title, type, file) => {
    const [, options] = new RegExp(`interface ${type}(?: extends [^{]+)? \\{\\n([^]*?)\\n\\}`).exec(read(file))!;
    const documented = [...options.matchAll(/\/\*\*([^]*?)\*\/\s+(\w+)\?:/g)].map(([, comment, name]) => [name, comment]);
    const rows = table(title).map(([name, value]) => [codeIn(name)[0], value.replaceAll("`", "")]);
    expect(rows.map(([name]) => name).sort()).toEqual(documented.map(([name]) => name).sort());
    for (const [name, value] of rows) {
      expect(new Map(documented as [string, string][]).get(name)!.replace("Default:", "Default")).toContain(`Default ${value}`);
    }
  });
});

describe("the documentation", () => {
  const isHidden = (path: string): boolean => /(^|\/)(node_modules|\.[^/]+)$/.test(path);
  const pages = globSync("**/*.md", { cwd: fileURLToPath(ROOT), exclude: isHidden });
  /** The part of a link that leads to a heading, the way GitHub makes it. */
  const anchorOf = (heading: string): string =>
    heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

  test.each(pages)("the links in %s lead somewhere", (page) => {
    const text = read(page).replace(/```[^]*?```/g, "");
    for (const [link, path, anchor] of text.matchAll(/\]\((?!https?:)([^)#]*)(?:#([^)]*))?\)/g)) {
      const target = new URL(path, new URL(page, ROOT));
      expect([link, existsSync(target)]).toEqual([link, true]);
      if (anchor === undefined) continue;
      const headings = [...readFileSync(target, "utf8").matchAll(/^#+ (.*)$/gm)].map(([, heading]) => anchorOf(heading));
      expect(headings).toContain(anchor);
    }
  });

  test("the settings in the setup guide are valid JSON", () => {
    const blocks = [...read("mcp/README.md").matchAll(/```json\n([^]*?)```/g)];
    expect(blocks.length).toBeGreaterThan(0);
    for (const [, json] of blocks) expect(Object.keys(JSON.parse(json))).toEqual(["mcpServers"]);
  });
});
