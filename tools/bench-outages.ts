// Takes out lines and transformers in large grids, one at a time. Compares the voltages and the time with calculating each
// outage on its own, for a sample of them. Prints a table for docs/validation.md, as the last part of npm run bench.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Network, type PowerFlowOptions, readGridFile, runOutages, runPowerFlow } from "../src/index.ts";
import { buildNetwork, readGrid } from "../tests/reference/grid-file.ts";

/** The first two come with the tests. The others are too large for git. */
const GRIDS = [
  "case118", "case1354pegase", "more/matpower/case2869pegase.m", "more/matpower/case3120sp.m", "more/files/GBnetwork.json",
  "more/files/lv_schutterwald.json",
];
const SECONDS = 8;
/** One in so many outages is calculated on its own as well. */
const SAMPLE = 20;

const urlOf = (grid: string): URL => new URL(`reference/${grid}`, import.meta.url);

function measure(grid: string): string {
  const network = grid.includes("/")
    ? Network.fromJSON(readGridFile(readFileSync(urlOf(grid), "utf8")).grid)
    : buildNetwork(readGrid(grid)).network;
  const options: PowerFlowOptions = { enforceReactiveLimits: true };
  const outages = runOutages(network, ["lines", "transformers"], { ...options, longestMs: SECONDS * 1000 });
  let [count, compared, together, alone, worst] = [0, 0, 0, 0, 0];
  let start = performance.now();
  for (const outage of outages) {
    together += performance.now() - start;
    if (count++ % SAMPLE === 0) {
      start = performance.now();
      const result = runPowerFlow(outage.network, { ...options, checks: false });
      alone += performance.now() - start;
      compared++;
      if (result.converged !== outage.result.converged) throw new Error(`${grid}, ${outage.name}: only one way has a solution`);
      if (result.converged && outage.result.converged) {
        for (const { id, vmPu } of outage.result.buses) worst = Math.max(worst, Math.abs(vmPu - result.buses[id].vmPu));
      }
    }
    start = performance.now();
  }
  const cells = [
    grid.replace(/.*\//, "").replace(/\.\w+$/, ""), network.buses.size.toLocaleString("en"), outages.size.toLocaleString("en"),
    (together / count).toFixed(1), (alone / compared).toFixed(1), compared, worst.toExponential(0),
  ];
  return `| ${cells.join(" | ")} |`;
}

const [grid] = process.argv.slice(2);
if (grid) {
  console.log(measure(grid));
} else {
  console.log("\n| Grid | Buses | Outages | Together (ms each) | Alone (ms each) | Compared | Largest difference (pu) |");
  console.log("|---|--:|--:|--:|--:|--:|--:|");
  for (const name of GRIDS.filter((name) => !name.includes("/") || existsSync(urlOf(name)))) {
    // A process of its own for each grid, so that none profits from the ones before it.
    process.stdout.write(execFileSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: "utf8" }));
  }
}
