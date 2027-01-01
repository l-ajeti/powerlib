// Compares equipment on a single phase with pandapower and power-grid-model in known grids, both results and time. Prints a table
// for docs/validation.md, as a part of npm run bench. In tools/reference, "single_phase.py more" makes the grids, and
// "single_phase.py times" measures the other programs.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runPowerFlow } from "../src/index.ts";
import { buildNetwork, type GridFile } from "../tests/reference/grid-file.ts";
import { type PhaseCase, worstOnPhases } from "../tests/reference/phase-results.ts";

const FOLDER = new URL("reference/more/single-phase/", import.meta.url);
const TIMES = "times.json";
/** Smaller grids share a row. */
const SMALL = 100;
/** Each program has its own circuit for transformers. */
const PROGRAMS = { pandapower: "t", "power-grid-model": "pi" } as const;

interface Measured {
  buses: number;
  /** The largest differences of a voltage from both programs in pu, and of a current in the neutral from pandapower in A. */
  differences: number[];
  /** The same of an angle in degrees, and of a power in MW or Mvar. */
  others: number[];
  /** Milliseconds for the first solve in a new process, and for the middle one of many after that. */
  first: number;
  repeated: number;
}

function measure(name: string): Measured {
  const grid = JSON.parse(readFileSync(new URL(`${name}.json`, FOLDER), "utf8")) as PhaseCase;
  const { network } = buildNetwork(grid as unknown as GridFile);
  const solve = (): number => {
    const start = performance.now();
    runPowerFlow(network);
    return performance.now() - start;
  };
  const first = solve();
  const times: number[] = [];
  const end = performance.now() + 300;
  while (times.length < 15 || performance.now() < end) times.push(solve());

  const largest = (program: keyof typeof PROGRAMS, ...fields: string[]): number => {
    const result = runPowerFlow(network, { transformerModel: PROGRAMS[program], toleranceMva: 1e-11 });
    if (!result.converged) throw new Error(`${name}: ${result.reason}`);
    const worst = worstOnPhases(result, grid.expected[program]!);
    return Math.max(...fields.map((field) => worst.get(field)!));
  };
  return {
    buses: network.buses.size,
    differences: [largest("pandapower", "vmPu"), largest("power-grid-model", "vmPu"), 1000 * largest("pandapower", "neutralKa")],
    others: [largest("pandapower", "vaDegree"), largest("pandapower", "pFromMw", "qFromMvar", "pHvMw", "qHvMvar")],
    first,
    repeated: times.sort((a, b) => a - b)[times.length >> 1],
  };
}

function printTable(): void {
  const names = existsSync(FOLDER) ? readdirSync(FOLDER).filter((file) => file !== TIMES).map((file) => file.slice(0, -".json".length)) : [];
  if (names.length === 0) return;
  const theirs = JSON.parse(readFileSync(new URL(TIMES, FOLDER), "utf8")) as Record<string, Record<keyof typeof PROGRAMS, number>>;
  const grids = names.map((name) => {
    // A process of its own for each grid. Otherwise the first solve would profit from the grids before it.
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: "utf8" });
    const { first, repeated, ...found } = JSON.parse(output) as Measured;
    return { name, ...found, times: [first, repeated, theirs[name].pandapower, theirs[name]["power-grid-model"]] };
  });
  grids.sort((a, b) => a.buses - b.buses);

  const ms = (value: number): string => value.toFixed(value < 0.995 ? 2 : value < 9.95 ? 1 : 0);
  const highest = (rows: number[][]): number[] => rows[0].map((_, i) => Math.max(...rows.map((row) => row[i])));
  const row = (label: string, buses: string, group: typeof grids): string => {
    const errors = highest(group.map(({ differences }) => differences)).map((value) => value.toExponential(0));
    return `| ${[label, buses, ...errors, ...highest(group.map(({ times }) => times)).map(ms)].join(" | ")} |`;
  };
  console.log("\n| Grid | Buses | pandapower (pu) | power-grid-model (pu) | Neutral (A) | First (ms) | Repeated (ms) | pandapower (ms) "
    + "| power-grid-model (ms) |");
  console.log(`|---|${"--:|".repeat(8)}`);
  const small = grids.filter(({ buses }) => buses < SMALL);
  console.log(row(`${small.length} small grids`, `${small[0].buses} to ${small.at(-1)!.buses}`, small));
  for (const grid of grids.slice(small.length)) console.log(row(grid.name, grid.buses.toLocaleString("en"), [grid]));
  const [degrees, mw] = highest(grids.map(({ others }) => others)).map((value) => value.toExponential(0));
  console.log(`\nAngles in pandapower: within ${degrees} degrees. Power: within ${mw} MW or Mvar.`);
}

const [name] = process.argv.slice(2);
if (name) console.log(JSON.stringify(measure(name)));
else printTable();
