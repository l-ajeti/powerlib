// Reads the grid files in tools/reference/more, which are too large for git, and compares the results with those of the
// tool that they are from:
//   npm run bench
// In tools/reference, "files.py more" makes them.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readGridFile } from "../src/index.ts";
import { compareWithSaved } from "../tests/files/saved-results.ts";

const MORE = new URL("reference/more/", import.meta.url);
/** Files with pandapower's results in them. For a file of an older version, what a new version makes of it. */
const FILES = new URL("files/", MORE);
const OLDER = new URL("older/", MORE);
/** pandapower finds no solution for this one. */
const UNSOLVED = ["case11_iwamoto.json"];

/** Returns the largest voltage difference in pu. Throws if anything is beyond the accuracy that powerlib promises. */
function compare(name: string): number {
  const saved = readFileSync(new URL(name, FILES), "utf8");
  const file = name.endsWith(".results.json") ? readFileSync(new URL(name.replace(".results", ""), OLDER), "utf8") : saved;
  const { worst } = compareWithSaved(name, readGridFile(file), saved);
  const beyond = worst.find(({ error, allowed }) => !(error <= allowed));
  if (beyond) throw new Error(`${name}: ${beyond.quantity} ${beyond.id} is off by ${beyond.error}`);
  return Math.max(...worst.filter(({ quantity }) => /vmPu/.test(quantity)).map(({ error }) => error));
}

/** Deals the files out to several processes, from large to small. */
async function compareAll(): Promise<void> {
  const names = existsSync(FILES) ? readdirSync(FILES).filter((name) => name.endsWith(".json") && !UNSOLVED.includes(name)) : [];
  if (names.length === 0) return;
  const size = (name: string): number => statSync(new URL(name, FILES)).size;
  names.sort((a, b) => size(b) - size(a));
  const count = Math.min(availableParallelism(), 8);
  const shares = Array.from({ length: count }, (_, i) => names.filter((_, j) => j % count === i));
  const outputs = await Promise.all(
    shares.map((share) => promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), ...share])),
  );
  const largest = Math.max(...outputs.map(({ stdout }) => Number(stdout)));
  console.log(`${names.length} pandapower files give pandapower's results. The largest voltage difference is ${largest.toExponential(0)} pu.`);
}

const names = process.argv.slice(2);
if (names.length > 0) console.log(Math.max(...names.map(compare)));
else await compareAll();
