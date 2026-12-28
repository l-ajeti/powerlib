import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { changeGrid, type GridInput, Network, type PowerFlowResult, runOutages, runPowerFlow } from "../../src/index.ts";
import { buildNetwork, readGrid } from "./grid-file.ts";

/** Lowest voltage, highest voltage, buses without supply and losses. Null if there is no solution. */
type Outage = [lowest: number, highest: number, without: number, lossesMw: number] | null;

const file = new URL("./outages.json", import.meta.url);
const outages = Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, Outage[]>);

function inShort(result: PowerFlowResult): Outage {
  if (!result.converged) return null;
  const voltages = result.buses.filter(({ energised }) => energised).map(({ vmPu }) => vmPu);
  const without = result.buses.length - voltages.length;
  return [Math.min(...voltages), Math.max(...voltages), without, result.totals.lossesMw];
}

test.each(outages)("%s: every outage matches pandapower", (title, expected) => {
  const [name, list] = title.split(" ") as [string, "lines" | "transformers" | "threeWindingTransformers"];
  const { network } = buildNetwork(readGrid(name));
  const matching = expected.map((outage) => {
    if (outage === null) return null;
    const [lowest, highest, without, lossesMw] = outage;
    return [expect.closeTo(lowest, 6), expect.closeTo(highest, 6), without, expect.closeTo(lossesMw, 5)];
  });

  const grid = JSON.parse(JSON.stringify(network)) as GridInput;
  const items = grid[list]!.map((item, i) => ({ ...item, name: String(i) }));
  const oneByOne = items.map((item) => {
    const { grid: changed } = changeGrid({ ...grid, [list]: items }, { [list]: [{ name: item.name, inService: false }] });
    return inShort(runPowerFlow(Network.fromJSON(changed)));
  });
  expect(oneByOne).toEqual(matching);

  const together = [...runOutages(network, [list === "lines" ? "lines" : "transformers"])].filter((outage) => outage.list === list);
  expect(together.sort((a, b) => a.id - b.id).map(({ result }) => inShort(result))).toEqual(matching);
});
