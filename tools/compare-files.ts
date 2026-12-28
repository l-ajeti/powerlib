// Reads the grid files in tools/reference/more, which are too large for git, and compares the results with those of the
// tool that they are from:
//   npm run bench
// In tools/reference, "files.py more" and "matpower.py more" make them.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readGridFile } from "../src/index.ts";
import { compareWithMatpower } from "../tests/files/matpower-results.ts";
import { compareWithSaved } from "../tests/files/saved-results.ts";
import type { Deviation } from "../tests/reference/grid-file.ts";

const MORE = new URL("reference/more/", import.meta.url);
/** pandapower finds no solution for this one. */
const UNSOLVED = "files/case11_iwamoto.json";

const read = (path: string): string => readFileSync(new URL(path, MORE), "utf8");
const list = (folder: string, extension: string): string[] => {
  const names = existsSync(new URL(folder, MORE)) ? readdirSync(new URL(folder, MORE)) : [];
  return names.filter((name) => name.endsWith(extension)).map((name) => folder + name).filter((path) => path !== UNSOLVED);
};

function deviationsOf(path: string): Deviation[] {
  if (path.startsWith("matpower/")) {
    return compareWithMatpower(path, readGridFile(read(path)), read(path.replace(/m$/, "json")));
  }
  // pandapower's results are in the file. For a file of an older version, they are in what a new version makes of it.
  const older = path.replace("files/", "older/").replace(".results", "");
  return compareWithSaved(path, readGridFile(read(path.endsWith(".results.json") ? older : path)), read(path)).worst;
}

/** Returns the largest voltage difference in pu. Throws if anything is beyond the accuracy that powerlib promises. */
function compare(path: string): number {
  const worst = deviationsOf(path);
  const beyond = worst.find(({ error, allowed }) => !(error <= allowed));
  if (beyond) throw new Error(`${path}: ${beyond.quantity} ${beyond.id} is off by ${beyond.error}`);
  return Math.max(...worst.filter(({ quantity }) => /vmPu/.test(quantity)).map(({ error }) => error));
}

/** Deals the files out to several processes, from large to small. */
async function compareAll(): Promise<void> {
  const groups = [
    { paths: list("files/", ".json"), what: "pandapower files give pandapower's results" },
    { paths: list("matpower/", ".m"), what: "MATPOWER files give the results of its equations" },
  ];
  const size = (path: string): number => statSync(new URL(path, MORE)).size;
  const paths = groups.flatMap((group) => group.paths).sort((a, b) => size(b) - size(a));
  const count = Math.min(availableParallelism(), 8);
  const shares = Array.from({ length: count }, (_, i) => paths.filter((_, j) => j % count === i));
  const outputs = await Promise.all(
    shares.map((share) => promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), ...share])),
  );
  const errors = new Map(outputs.flatMap(({ stdout }) => Object.entries(JSON.parse(stdout) as Record<string, number>)));
  for (const { paths, what } of groups) {
    if (paths.length === 0) continue;
    const largest = Math.max(...paths.map((path) => errors.get(path)!));
    console.log(`${paths.length} ${what}. The largest voltage difference is ${largest.toExponential(0)} pu.`);
  }
  const same = groups[1].paths.filter((path) => {
    const [pu, degrees] = JSON.parse(read(path.replace(/m$/, "json"))).fromVoltagesInFile;
    return pu < 1e-5 && degrees < 0.01;
  });
  if (same.length > 0) console.log(`${same.length} of them already hold these voltages: ${same.join(", ")}.`);
}

const paths = process.argv.slice(2);
if (paths.length > 0) console.log(JSON.stringify(Object.fromEntries(paths.map((path) => [path, compare(path)]))));
else await compareAll();
