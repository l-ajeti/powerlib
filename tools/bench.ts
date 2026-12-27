// Compares powerlib with pandapower on every known grid, both results and time. Prints the table for docs/validation.md:
//   npm run bench
// tools/reference/more_grids.py adds pandapower's times and 20 more grids, which are too large for git.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runPowerFlow } from "../src/index.ts";
import { buildNetwork, type GridFile, readGrid, worstDeviations } from "../tests/reference/grid-file.ts";
import { READY } from "../tests/reference/ready.ts";

const MORE = new URL("reference/more/", import.meta.url);
const TIMES = "times.json";

interface Measured {
  buses: number;
  /** The largest difference from pandapower in pu, in degrees, and in MW or Mvar. */
  voltage: number;
  angle: number;
  power: number;
  /** Milliseconds for the first solve in a new process, and for the middle one of many after that. */
  first: number;
  repeated: number;
}

function measure(name: string): Measured {
  const isKnown = READY.includes(name);
  const file = isKnown ? readGrid(name) : (JSON.parse(readFileSync(new URL(`${name}.json`, MORE), "utf8")) as GridFile);
  const { network, options } = buildNetwork(file);
  const solve = () => {
    const start = performance.now();
    const result = runPowerFlow(network, options);
    return { result, ms: performance.now() - start };
  };

  const { result, ms: first } = solve();
  if (!result.converged) throw new Error(`${name}: ${result.reason}`);
  const worst = worstDeviations(file, result);
  const beyond = worst.find(({ error, allowed }) => !(error <= allowed));
  if (beyond) throw new Error(`${name}: ${beyond.quantity} ${beyond.id} is off by ${beyond.error}`);
  const largest = (field: RegExp): number =>
    Math.max(0, ...worst.filter(({ quantity }) => field.test(quantity)).map(({ error }) => error));

  const times: number[] = [];
  const end = performance.now() + 300;
  while (times.length < 15 || performance.now() < end) times.push(solve().ms);
  return {
    buses: network.buses.size,
    voltage: largest(/vmPu/),
    angle: largest(/vaDegree/),
    power: largest(/Mw|Mvar/),
    first,
    repeated: times.sort((a, b) => a - b)[times.length >> 1],
  };
}

function printTable(): void {
  const more = existsSync(MORE) ? readdirSync(MORE).filter((file) => file.endsWith(".json") && file !== TIMES) : [];
  const theirs = more.length > 0 ? JSON.parse(readFileSync(new URL(TIMES, MORE), "utf8")) : {};
  const known = READY.filter((name) => !name.startsWith("small_"));
  const rows = [...known, ...more.map((file) => file.slice(0, -".json".length))].map((name) => {
    // A process of its own for each grid. Otherwise the first solve would profit from the grids before it.
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: "utf8" });
    return { name, ...(JSON.parse(output) as Measured) };
  });
  rows.sort((a, b) => a.buses - b.buses);

  const ms = (value?: number): string => value?.toFixed(value < 0.995 ? 2 : value < 9.95 ? 1 : 0) ?? "";
  console.log("| Grid | Buses | Voltage (pu) | Angle (degrees) | Power (MW, Mvar) | First (ms) | Repeated (ms) | pandapower (ms) |");
  console.log("|---|--:|--:|--:|--:|--:|--:|--:|");
  for (const { name, buses, voltage, angle, power, first, repeated } of rows) {
    const errors = [voltage, angle, power].map((value) => value.toExponential(0));
    console.log(`| ${[name, buses.toLocaleString("en"), ...errors, ms(first), ms(repeated), ms(theirs[name])].join(" | ")} |`);
  }
}

const [name] = process.argv.slice(2);
if (name) console.log(JSON.stringify(measure(name)));
else printTable();
