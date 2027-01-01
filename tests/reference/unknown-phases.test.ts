import { expect, test } from "vitest";
import { runTimeSeries, runUnknownPhases, type StaticGeneratorInput, type TimeSeriesResult, type WorstValues } from "../../src/index.ts";
import { randomNumbers } from "../unit/random-numbers.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";
import { columns, follow } from "./over-time.ts";
import { read } from "./short-circuit-data.ts";

const grids = read<GridFile[]>("random-single-phase.json").filter((_, i) => i % 5 === 0);

/** The worst values of a calculation of every step, in the order of valuesOf. */
function worstIn({ lowestVoltage, highestVoltage, highestUnbalance, lines, transformers, threeWindingTransformers }: TimeSeriesResult): Array<number | undefined> {
  const highest = (items: ReadonlyArray<{ highest: { value: number } | undefined }>): number | undefined => {
    const values = items.flatMap((item) => item.highest?.value ?? []);
    return values.length > 0 ? Math.max(...values) : undefined;
  };
  return [lowestVoltage?.value, highestVoltage?.value, highestUnbalance?.value, highest(lines), highest([...transformers, ...threeWindingTransformers])];
}
const valuesOf = ({ lowestVoltage, highestVoltage, highestUnbalance, busiestLine, busiestTransformer }: WorstValues): Array<number | undefined> =>
  [lowestVoltage, highestVoltage, highestUnbalance, busiestLine, busiestTransformer].map((worst) => worst?.value);

// powerlib estimates every step, and then only calculates those that can be the worst ones.
test.each<[string, Array<StaticGeneratorInput["qCurve"]>, number[]]>([
  ["without inverters that set their reactive power", [], []],
  ["with inverters that set it by the voltage or by their power", ["Q(V)", "cosPhi(P)"], []],
  ["with neutrals that carry more or less than the phases", [], [50, 100, 30, 140]],
])("finds the worst of 200 random steps in random grids, %s", (_case, curves, neutrals) => {
  const off: number[] = [];
  let compared = 0;
  grids.forEach((grid, i) => {
    const { network, options } = buildNetwork(grid);
    for (const { id, phase } of network.loads) if (phase !== undefined) network.loads.update(id, { phase: "unknown" });
    for (const { id, phase } of network.staticGenerators) {
      network.staticGenerators.update(id, { phase: phase && "unknown", qCurve: curves[id % 2] });
    }
    if (neutrals.length > 0) for (const { id } of network.lines) network.lines.update(id, { neutralPercent: neutrals[id % neutrals.length] });
    if (![...network.loads, ...network.staticGenerators].some(({ phase }) => phase !== undefined)) return;
    follow(network);
    const random = randomNumbers(i + 1);
    const all = { ...options, toleranceMva: 1e-11, checks: false, profiles: { values: columns(200, () => random()), stepMinutes: 60 } } as const;
    for (const draw of runUnknownPhases(network, { ...all, draws: 2 }).draws) {
      const every = runTimeSeries(draw.network, all);
      expect(draw.converged).toBe(every.hoursWithoutSolution === 0);
      if (!draw.converged) continue;
      const found = valuesOf(draw);
      worstIn(every).forEach((value, k) => {
        compared++;
        expect(found[k] === undefined).toBe(value === undefined);
        // Voltages are in per unit, and everything else is in percent.
        if (value !== undefined) off.push(Math.abs(found[k]! - value) * (k < 2 ? 100 : 1));
      });
    }
  });
  expect(compared).toBeGreaterThan(350);
  expect(off.filter((percent) => percent > 1e-5).length).toBeLessThan(0.005 * compared);
  expect(Math.max(...off)).toBeLessThan(0.05);
});
