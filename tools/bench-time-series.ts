// Calculates grids for a year in steps of 15 minutes. Compares the voltages and the time with calculating each moment on its
// own, for a sample of them. Prints a table for docs/validation.md, as the last part of npm run bench.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Network, type PowerFlowOptions, readGridFile, runPowerFlow, runTimeSeries } from "../src/index.ts";
import { buildNetwork, readGrid } from "../tests/reference/grid-file.ts";
import { columns, follow, voltagesIn } from "../tests/reference/over-time.ts";

/** All but the last one come with the tests. That one is too large for git. */
const GRIDS = ["cigre_mv", "cigre_lv", "mv_oberrhein", "case118", "case1354pegase", "more/files/lv_schutterwald.json"];
const STEPS = 35_040;
/** One in so many moments is calculated on its own as well. The number has nothing in common with a day or a week. */
const SAMPLE = 397;

const urlOf = (grid: string): URL => new URL(`reference/${grid}`, import.meta.url);

/** Made-up values with a daily rhythm, seasons and quick changes. Loads and generators of large grids change less. */
function valueAt(step: number, column: number, lowest: number): number {
  const [day, year] = [step / 96 + column / 7, step / STEPS].map((turns) => Math.sin(2 * Math.PI * turns));
  return lowest + (1 - lowest) * (0.5 + 0.25 * day + 0.15 * year + 0.1 * Math.sin(step * (1.7 + column / 10)));
}

function measure(grid: string): string {
  const network = grid.includes("/")
    ? Network.fromJSON(readGridFile(readFileSync(urlOf(grid), "utf8")).grid)
    : buildNetwork(readGrid(grid)).network;
  follow(network);
  const options: PowerFlowOptions = { enforceReactiveLimits: true };
  const lowest = network.generators.size > 0 ? 0.9 : 0;
  const profiles = { values: columns(STEPS, (step, column) => valueAt(step, column, lowest)), stepMinutes: 15 };
  let start = performance.now();
  const year = runTimeSeries(network, { ...options, profiles, longestMs: 30_000 });
  const together = performance.now() - start;
  if (year.firstFailure) throw new Error(`${grid}: ${year.firstFailure.time} has no solution. ${year.firstFailure.reason}`);

  let [compared, alone, worst] = [0, 0, 0];
  runTimeSeries(network, {
    ...options, profiles, every: SAMPLE,
    onMoment({ step, result }) {
      if (compared >= 40) return;
      const single = year.networkAt(step);
      start = performance.now();
      const expected = runPowerFlow(single, { ...options, checks: false });
      alone += performance.now() - start;
      compared++;
      if (!result.converged || !expected.converged) throw new Error(`${grid}, step ${step}: no solution`);
      const theirs = voltagesIn(expected);
      voltagesIn(result).forEach((vm, i) => (worst = Math.max(worst, Math.abs(vm - theirs[i]) || 0)));
    },
  });
  const cells = [
    grid.replace(/.*\//, "").replace(/\.\w+$/, ""), network.buses.size.toLocaleString("en"), year.calculated.toLocaleString("en"),
    (together / 1000).toFixed(1), (together / year.calculated).toFixed(3), (alone / compared).toFixed(1), compared,
    worst.toExponential(0),
  ];
  return `| ${cells.join(" | ")} |`;
}

const [grid] = process.argv.slice(2);
if (grid) {
  console.log(measure(grid));
} else {
  console.log("\n| Grid | Buses | Moments | Year (s) | Each (ms) | Alone (ms) | Compared | Largest difference (pu) |");
  console.log("|---|--:|--:|--:|--:|--:|--:|--:|");
  for (const name of GRIDS.filter((name) => !name.includes("/") || existsSync(urlOf(name)))) {
    // A process of its own for each grid, so that none profits from the ones before it.
    process.stdout.write(execFileSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: "utf8" }));
  }
}
