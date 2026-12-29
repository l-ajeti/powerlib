// Compares short-circuit currents with pandapower's in its example grids, both results and time. Prints the table for
// docs/validation.md:
//   npm run bench
// In tools/reference, "files.py more" makes the grids and "files.py times" measures pandapower.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Network, readGridFile, runShortCircuit } from "../src/index.ts";
import { compareCurrents } from "../tests/files/saved-results.ts";

const GRIDS = new URL("reference/more/short-circuits/", import.meta.url);
const TIMES = "times.json";
/** Buses of exactly 1 kV are low voltage in the standard, and medium voltage in pandapower. */
const LEFT_OUT = ["case11_iwamoto.json", "case_ieee30.json"];
/** Smaller grids share a row. */
const SMALL = 100;

interface Measured {
  buses: number;
  /** The largest differences from pandapower, as a share: right after the fault, its first peak, and the heat. */
  differences: number[];
  /** Milliseconds for the first calculation in a new process, and for the middle one of many after that. */
  first: number;
  repeated: number;
}

function measure(file: string): Measured {
  const text = readFileSync(new URL(file, GRIDS), "utf8");
  const content = readGridFile(text);
  const network = Network.fromJSON(content.grid);
  const calculate = (): number => {
    const start = performance.now();
    runShortCircuit(network);
    return performance.now() - start;
  };
  const first = calculate();
  const found = compareCurrents(file, content, text);
  const times: number[] = [];
  const end = performance.now() + 300;
  while (times.length < 15 || performance.now() < end) times.push(calculate());
  return {
    buses: network.buses.size,
    differences: ["ikss_ka", "ip_ka", "ith_ka"].map((column) =>
      Math.max(...found.filter(({ what }) => what.endsWith(` ${column}`)).map(({ relative }) => relative))),
    first,
    repeated: times.sort((a, b) => a - b)[times.length >> 1],
  };
}

function printTable(): void {
  const files = existsSync(GRIDS) ? readdirSync(GRIDS).filter((file) => file !== TIMES && !LEFT_OUT.includes(file)) : [];
  if (files.length === 0) return;
  const theirs = JSON.parse(readFileSync(new URL(TIMES, GRIDS), "utf8")) as Record<string, number>;
  const grids = files.map((file) => {
    // A process of its own for each grid. Otherwise the first calculation would profit from the grids before it.
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), file], { encoding: "utf8" });
    const name = file.slice(0, -".json".length);
    return { name: name.replace("create_", ""), pandapower: theirs[name], ...(JSON.parse(output) as Measured) };
  });
  grids.sort((a, b) => a.buses - b.buses);

  const ms = (value: number): string => {
    const digits = value < 0.995 ? 2 : value < 9.95 ? 1 : 0;
    return value.toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };
  const row = (name: string, buses: string, group: typeof grids): string => {
    const largest = [0, 1, 2].map((i) => Math.max(...group.map(({ differences }) => differences[i])).toExponential(0));
    const times = (["first", "repeated", "pandapower"] as const).map((time) => ms(Math.max(...group.map((grid) => grid[time]))));
    return `| ${[name, buses, ...largest, ...times].join(" | ")} |`;
  };
  console.log("| Grid | Buses | Ik'' | ip | Ith | First (ms) | Repeated (ms) | pandapower (ms) |");
  console.log("|---|--:|--:|--:|--:|--:|--:|--:|");
  const small = grids.filter(({ buses }) => buses < SMALL);
  console.log(row(`${small.length} small grids`, `${small[0].buses} to ${small.at(-1)!.buses}`, small));
  for (const grid of grids.slice(small.length)) console.log(row(grid.name, grid.buses.toLocaleString("en"), [grid]));
}

const [file] = process.argv.slice(2);
if (file) console.log(JSON.stringify(measure(file)));
else printTable();
