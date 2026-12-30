// Compares short-circuit currents with pandapower's in its example grids, both results and time. Prints two tables for
// docs/validation.md, one for faults between phases and one for those to earth:
//   npm run bench
// In tools/reference, "files.py more" makes the grids and "files.py times" measures pandapower.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Network, readGridFile, runShortCircuit, type ShortCircuitOptions } from "../src/index.ts";
import { compareCurrents } from "../tests/files/saved-results.ts";

interface Kind {
  readonly folder: URL;
  /** The largest differences from pandapower that count, by what they are called in the table. */
  readonly differences: Readonly<Record<string, (what: string) => boolean>>;
  /** What the times are for. */
  readonly options: ShortCircuitOptions;
}

const KINDS: Readonly<Record<string, Kind>> = {
  "short-circuits": {
    folder: new URL("reference/more/short-circuits/", import.meta.url),
    differences: {
      "Ik''": (what) => what.endsWith(" ikss_ka"), ip: (what) => what.endsWith(" ip_ka"), Ith: (what) => what.endsWith(" ith_ka"),
    },
    options: {},
  },
  "earth-faults": {
    folder: new URL("reference/more/earth-faults/", import.meta.url),
    differences: { Highest: (what) => what.includes("_max "), Lowest: (what) => what.includes("_min ") },
    options: { fault: "1ph" },
  },
};
const TIMES = "times.json";
/** Buses of exactly 1 kV are low voltage in the standard, and medium voltage in pandapower. */
const LEFT_OUT = ["case11_iwamoto.json", "case_ieee30.json"];
/** Smaller grids share a row. */
const SMALL = 100;

interface Measured {
  buses: number;
  /** As a share of each current. */
  differences: number[];
  /** Milliseconds for the first calculation in a new process, and for the middle one of many after that. */
  first: number;
  repeated: number;
}

function measure({ folder, differences, options }: Kind, file: string): Measured {
  const text = readFileSync(new URL(file, folder), "utf8");
  const content = readGridFile(text);
  const network = Network.fromJSON(content.grid);
  const calculate = (): number => {
    const start = performance.now();
    runShortCircuit(network, options);
    return performance.now() - start;
  };
  const first = calculate();
  const found = compareCurrents(file, content, text);
  const times: number[] = [];
  const end = performance.now() + 300;
  while (times.length < 15 || performance.now() < end) times.push(calculate());
  return {
    buses: network.buses.size,
    differences: Object.values(differences).map((counts) =>
      Math.max(...found.filter(({ what }) => counts(what)).map(({ relative }) => relative))),
    first,
    repeated: times.sort((a, b) => a - b)[times.length >> 1],
  };
}

function printTable(name: string, { folder, differences }: Kind): void {
  const files = existsSync(folder) ? readdirSync(folder).filter((file) => file !== TIMES && !LEFT_OUT.includes(file)) : [];
  if (files.length === 0) return;
  const theirs = JSON.parse(readFileSync(new URL(TIMES, folder), "utf8")) as Record<string, number>;
  const grids = files.map((file) => {
    // A process of its own for each grid. Otherwise the first calculation would profit from the grids before it.
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), name, file], { encoding: "utf8" });
    const grid = file.slice(0, -".json".length);
    return { name: grid.replace("create_", ""), pandapower: theirs[grid], ...(JSON.parse(output) as Measured) };
  });
  grids.sort((a, b) => a.buses - b.buses);

  const ms = (value: number): string => {
    const digits = value < 0.995 ? 2 : value < 9.95 ? 1 : 0;
    return value.toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };
  const columns = Object.keys(differences);
  const row = (label: string, buses: string, group: typeof grids): string => {
    const largest = columns.map((_, i) => Math.max(...group.map((grid) => grid.differences[i])).toExponential(0).replace("0e+0", "0"));
    const times = (["first", "repeated", "pandapower"] as const).map((time) => ms(Math.max(...group.map((grid) => grid[time]))));
    return `| ${[label, buses, ...largest, ...times].join(" | ")} |`;
  };
  console.log(`| Grid | Buses | ${columns.join(" | ")} | First (ms) | Repeated (ms) | pandapower (ms) |`);
  console.log(`|---|${"--:|".repeat(columns.length + 4)}`);
  const small = grids.filter(({ buses }) => buses < SMALL);
  console.log(row(`${small.length} small grids`, `${small[0].buses} to ${small.at(-1)!.buses}`, small));
  for (const grid of grids.slice(small.length)) console.log(row(grid.name, grid.buses.toLocaleString("en"), [grid]));
  console.log();
}

const [name, file] = process.argv.slice(2);
if (file) console.log(JSON.stringify(measure(KINDS[name], file)));
else for (const [each, kind] of Object.entries(KINDS)) printTable(each, kind);
