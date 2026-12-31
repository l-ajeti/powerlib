import { expect, test } from "vitest";
import {
  type Network, type PowerFlowOptions, type QCurvePoint, runPowerFlow, runTimeSeries, type StaticGeneratorId, type StaticGeneratorInput,
} from "../../src/index.ts";
import { randomNumbers } from "../unit/random-numbers.ts";
import { buildNetwork, worstDeviations } from "./grid-file.ts";
import { columns, converged, differences, follow, voltagesIn } from "./over-time.ts";
import { read, readRandomGrids } from "./short-circuit-data.ts";

/** A random grid with inverters that set their reactive power by themselves. Written by tools/reference/inverters.py. */
interface Case {
  readonly grid: string;
  readonly data: ReadonlyArray<StaticGeneratorInput & { bus: number; pMw: number }>;
  readonly expected: { readonly vmPu: Array<number | null>; readonly qMvar: number[] };
}
const cases = read<Case[]>("random-inverters.json");
const grids = readRandomGrids();

function build({ grid, data }: Case): { network: Network; options: PowerFlowOptions; ids: StaticGeneratorId[] } {
  const { network, busOf, options } = buildNetwork(grids.get(grid)!);
  return { network, options, ids: data.map(({ bus, ...item }) => network.addStaticGenerator({ ...item, bus: busOf.get(bus)! })) };
}

test.each(cases)("$grid: inverters match pandapower", (item) => {
  const { grid, expected: { vmPu, qMvar } } = item;
  const { network, options, ids } = build(item);
  const result = converged(runPowerFlow(network, options));
  const buses = vmPu.map((vm, id) => ({ id, vmPu: vm }));
  const staticGenerators = qMvar.map((q, i) => ({ id: ids[i], qMvar: q }));
  const ours = { ...result, staticGenerators: ids.map((id) => result.staticGenerator(id)) };
  const deviations = worstDeviations({ name: grid, expected: { buses, staticGenerators } }, ours);
  expect(deviations.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
});

test("these inverters use every part of their curves", () => {
  /** How many are at a part of each curve, such as "Q(V) steep". */
  const found: Record<string, number> = {};
  for (const { data, expected } of cases) {
    data.forEach(({ bus, pMw, snMva = pMw, qCurve, inService }, i) => {
      const vm = expected.vmPu[bus];
      if (vm === null || inService === false) return;
      const share = Math.abs(expected.qMvar[i]) / snMva;
      const points: readonly QCurvePoint[] = Array.isArray(qCurve) ? qCurve : [[0.93, 1], [1.07, -1]];
      const isOutside = vm < points[0][0] || vm > points.at(-1)![0];
      const isAtItsMost = qCurve === "cosPhi(P)" ? pMw >= snMva : isOutside;
      const part = `${Array.isArray(qCurve) ? "own" : qCurve} ${isAtItsMost ? "most" : share < 1e-9 ? "nothing" : "steep"}`;
      found[part] = (found[part] ?? 0) + 1;
    });
  }
  expect(found["own most"]).toBeGreaterThan(50);
  expect(found["own steep"]).toBeGreaterThan(200);
  expect(found["own nothing"]).toBeGreaterThan(100);
  expect(found["Q(V) steep"]).toBeGreaterThan(100);
  expect(found["Q(V) nothing"]).toBeGreaterThan(100);
  expect(found["cosPhi(P) most"]).toBeGreaterThan(100);
  expect(found["cosPhi(P) steep"]).toBeGreaterThan(100);
  expect(found["cosPhi(P) nothing"]).toBeGreaterThan(40);
});

// With tap changers, limits and everything else that these grids have. At night, half of the generators are off.
test.each(cases.filter((_, i) => i % 4 === 0))("$grid: over a day, every moment is the same as when calculated alone", (item) => {
  const { network, options } = build(item);
  follow(network);
  const random = randomNumbers(network.staticGenerators.size + 1);
  const values = columns(12, (step, column) => (column === 6 && step % 6 < 2 ? 0 : 0.4 + 0.6 * random()));
  const moments: number[][] = [];
  const { networkAt } = runTimeSeries(network, {
    ...options, profiles: { values, stepMinutes: 120 }, checks: false,
    onMoment: ({ result }) => void moments.push(result.converged ? [...voltagesIn(result), ...reactiveIn(result)] : []),
  });
  const alone = moments.map((_, step) => runPowerFlow(networkAt(step), { ...options, checks: false }));
  const wrong = alone.flatMap((result, step) => {
    const expected = result.converged ? [...voltagesIn(result), ...reactiveIn(result)] : [];
    return differences({ lowestVmPu: moments[step] }, { lowestVmPu: expected });
  });
  expect(wrong).toEqual([]);
  expect(alone.filter((result) => result.converged).length).toBeGreaterThan(8);
});

const reactiveIn = ({ staticGenerators }: ReturnType<typeof converged>): number[] => staticGenerators.map(({ qMvar }) => qMvar);
