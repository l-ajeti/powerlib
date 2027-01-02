// Draws unknown phases in five grids over a year, without and with batteries and limits on the feed-in, and measures how long that
// takes. Then compares 40 draws with calculating every quarter hour. Prints a table for docs/validation.md, as a part of npm run bench.
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  type BatteryInput, type LoadInput, Network, runTimeSeries, runUnknownPhases, type StaticGeneratorInput, type UnknownPhasesOptions,
} from "../src/index.ts";
import { germany2019 } from "../src/profiles/germany-2019.ts";
import { buildNetwork, type GridFile, readGrid } from "../tests/reference/grid-file.ts";

interface Case {
  readonly file: string;
  readonly solar?: Partial<StaticGeneratorInput>;
  readonly hasBatteries?: boolean;
  /** Limits what each roof may feed in, and makes every home different. Otherwise, all of them would be held back in the same way. */
  readonly maxFeedInPercent?: number;
  /** In the largest grid, a whole year for each of the draws would take too long. */
  readonly compared?: Pick<UnknownPhasesOptions, "from" | "to">;
}
const ONE_WEEK = { from: "2019-05-27", to: "2019-06-02" };
const WITHOUT: Record<string, Case> = {
  "cigre_lv": { file: "cigre_lv" },
  "village": { file: "village" },
  "village, Q(V)": { file: "village", solar: { qCurve: "Q(V)" } },
  "ieee_european_lv": { file: "ieee", compared: ONE_WEEK },
  "ieee_european_lv, Q(V)": { file: "ieee", solar: { qCurve: "Q(V)" }, compared: ONE_WEEK },
};
const allWith = (what: string, more: Partial<Case>): Record<string, Case> =>
  Object.fromEntries(Object.entries(WITHOUT).map(([name, grid]) => [`${name}, ${what}`, { ...grid, ...more }]));
const GRIDS: Record<string, Case> = {
  ...WITHOUT, ...allWith("batteries", { hasBatteries: true }), ...allWith("60%", { maxFeedInPercent: 60 }),
  ...allWith("60%, batteries", { maxFeedInPercent: 60, hasBatteries: true }),
};
const DRAWS = 40;
/** So many of them are compared in one process. */
const AT_ONCE = 5;
const KINDS = ["lowestVoltage", "highestVoltage", "busiestLine", "busiestTransformer", "highestUnbalance"] as const;

/** One after the other. The last one is on a phase of its own, and the others are on that of their roof. */
const BATTERIES: ReadonlyArray<Partial<BatteryInput>> = [{}, { charging: "solar peak" }, { charging: "00:00-05:00", phase: "unknown" }];

/** Puts a home with solar at each load of a grid, and a charger and maybe a battery at every second one. Nobody knows the phases. */
function withHomes({ file, solar, hasBatteries, maxFeedInPercent }: Case): Network {
  const saved = JSON.parse(readFileSync(new URL("../tests/reference/single-phase.json", import.meta.url), "utf8")) as Array<GridFile & { name: string }>;
  const { loads = [], ...grid } = buildNetwork(saved.find(({ name }) => name === file) ?? readGrid(file)).network.toJSON();
  const buses = [...new Set(loads.map(({ bus }) => bus))];
  /** From 0.7 to 1.3, without any pattern, if there is a limit. */
  const sizeOf = (i: number, step: number): number => (maxFeedInPercent === undefined ? 1 : 0.7 + 0.6 * ((i * step) % 1));
  return Network.fromJSON({
    ...grid,
    loads: buses.flatMap((bus, i): LoadInput[] => [
      { name: `Home ${i}`, bus, profile: "home", mwhPerYear: 3.5 * sizeOf(i, 0.618) },
      ...(i % 2 === 0 ? [{ name: `Charger ${i}`, bus, pMw: 0.0037, profile: "single car", phase: "unknown" } as const] : []),
    ]),
    staticGenerators: buses.map((bus, i): StaticGeneratorInput => {
      return { name: `Roof ${i}`, bus, pMw: 0.0046 * sizeOf(i, 0.755), profile: "solar", phase: "unknown", maxFeedInPercent, ...solar };
    }),
    batteries: buses.flatMap((bus, i) => {
      const battery = { name: `Battery ${i}`, bus, capacityMwh: (6 + 2 * (i % 5)) / 1000, ...BATTERIES[(i / 2) % BATTERIES.length] };
      return hasBatteries && i % 2 === 0 ? [battery] : [];
    }),
  });
}

/** Milliseconds for 100 draws of a whole year, as in AI apps. */
function measure(grid: string): number {
  const network = withHomes(GRIDS[grid]);
  const start = performance.now();
  runUnknownPhases(network, { profiles: germany2019 });
  return performance.now() - start;
}

interface Compared {
  /** How many values are compared, and how many of them differ by more than rounding. */
  count: number;
  wrong: number;
  /** The largest difference in per unit, and in percentage points. */
  voltage: number;
  percent: number;
}

/** Compares some of the draws with a calculation of every quarter hour. */
function compare(grid: string, first: number): Compared {
  const end = Math.min(DRAWS, first + AT_ONCE);
  const options = { profiles: germany2019, checks: false, toleranceMva: 1e-9, ...GRIDS[grid].compared } as const;
  const { draws } = runUnknownPhases(withHomes(GRIDS[grid]), { ...options, draws: end });
  const sum: Compared = { count: 0, wrong: 0, voltage: 0, percent: 0 };
  for (const draw of draws.slice(first, end)) {
    const { lowestVoltage, highestVoltage, highestUnbalance, lines, transformers } = runTimeSeries(draw.network, options);
    const busiest = (items: typeof lines | typeof transformers): number => Math.max(...items.map(({ highest }) => highest!.value));
    const exact = [lowestVoltage!.value, highestVoltage!.value, busiest(lines), busiest(transformers), highestUnbalance!.value];
    KINDS.forEach((kind, i) => {
      const off = Math.abs(draw[kind]!.value - exact[i]);
      const field = kind.endsWith("Voltage") ? "voltage" : "percent";
      sum.count++;
      if (off > (field === "voltage" ? 1e-7 : 1e-5)) sum.wrong++;
      sum[field] = Math.max(sum[field], off);
    });
  }
  return sum;
}

async function printTable(): Promise<void> {
  const inItsOwn = [process.execPath, fileURLToPath(import.meta.url)] as const;
  // One at a time, so that none slows down the others.
  const times = Object.keys(GRIDS).map((grid) => Number(execFileSync(inItsOwn[0], [inItsOwn[1], grid], { encoding: "utf8" })));

  const parts = Object.keys(GRIDS).flatMap((grid) => Array.from({ length: DRAWS / AT_ONCE }, (_, i) => ({ grid, first: i * AT_ONCE })));
  const found = new Map(Object.keys(GRIDS).map((grid) => [grid, [] as Compared[]]));
  const work = async (): Promise<void> => {
    for (let part = parts.shift(); part !== undefined; part = parts.shift()) {
      const { stdout } = await promisify(execFile)(inItsOwn[0], [inItsOwn[1], part.grid, `${part.first}`], { encoding: "utf8" });
      found.get(part.grid)!.push(JSON.parse(stdout) as Compared);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(14, availableParallelism() - 2)) }, work));

  console.log("\n| Grid | Buses | 100 draws of a year (s) | Compared | Different | Voltage (pu) | Percent |");
  console.log("|---|--:|--:|--:|--:|--:|--:|");
  Object.keys(GRIDS).forEach((grid, i) => {
    const all = found.get(grid)!;
    const sum = (field: "count" | "wrong"): number => all.reduce((total, one) => total + one[field], 0);
    const largest = (field: "voltage" | "percent"): string => Math.max(...all.map((one) => one[field])).toExponential(0);
    const buses = withHomes(GRIDS[grid]).buses.size.toLocaleString("en");
    console.log(`| ${[grid, buses, (times[i] / 1000).toFixed(1), sum("count"), sum("wrong"), largest("voltage"), largest("percent")].join(" | ")} |`);
  });
}

const [grid, first] = process.argv.slice(2);
if (grid && first) console.log(JSON.stringify(compare(grid, Number(first))));
else if (grid) console.log(measure(grid));
else await printTable();
