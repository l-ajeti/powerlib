import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { changeGrid, type GridInput, Network, runPowerFlow } from "../../src/index.ts";
import { buildNetwork, readGrid } from "./grid-file.ts";

/** Lowest voltage, highest voltage, buses without supply and losses. Null if there is no solution. */
type Outage = [lowest: number, highest: number, without: number, lossesMw: number] | null;

const file = new URL("./outages.json", import.meta.url);
const outages = Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, Outage[]>);

test.each(outages)("%s: every outage matches pandapower", (title, expected) => {
  const [name, list] = title.split(" ") as [string, "lines" | "transformers" | "threeWindingTransformers"];
  const grid = JSON.parse(JSON.stringify(buildNetwork(readGrid(name)).network)) as GridInput;
  const items = grid[list]!.map((item, i) => ({ ...item, name: String(i) }));
  const found = items.map((item): Outage => {
    const { grid: changed } = changeGrid({ ...grid, [list]: items }, { [list]: [{ name: item.name, inService: false }] });
    const result = runPowerFlow(Network.fromJSON(changed));
    if (!result.converged) return null;
    const voltages = result.buses.filter(({ energised }) => energised).map(({ vmPu }) => vmPu);
    const without = result.buses.length - voltages.length;
    return [Math.min(...voltages), Math.max(...voltages), without, result.totals.lossesMw];
  });
  expect(found).toEqual(
    expected.map((outage) => {
      if (outage === null) return null;
      const [lowest, highest, without, lossesMw] = outage;
      return [expect.closeTo(lowest, 6), expect.closeTo(highest, 6), without, expect.closeTo(lossesMw, 5)];
    }),
  );
});
