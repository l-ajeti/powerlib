import { expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildNetwork } from "./grid-file.ts";
import { type AddedData, read, readRandomGrids, withData } from "./short-circuit-data.ts";

/** A random grid whose taps move by themselves, and where they stop in pandapower. Written by tools/reference/tap_changers.py. */
interface Case {
  grid: string;
  data: AddedData;
  expected: { transformers: number[]; threeWindingTransformers: number[]; vmPu: Array<number | null> };
}
const cases = read<Case[]>("tap-changers.json");
const grids = readRandomGrids();

test.each(cases.map((item, i) => [`${i}: ${item.grid}`, item] as const))("%s ends at the same taps as in pandapower", (_, item) => {
  const file = grids.get(item.grid)!;
  const network = withData(file, item.data);
  const before = JSON.stringify(network);
  const result = runPowerFlow(network, buildNetwork(file).options);
  if (!result.converged) throw new Error(result.reason);
  const { vmPu, ...taps } = item.expected;
  expect(tapsIn(result)).toEqual(taps);
  expect(result.buses.map((bus) => (bus.energised ? bus.vmPu : null))).toEqual(vmPu.map((vm) => (vm === null ? null : expect.closeTo(vm, 6))));
  expect(JSON.stringify(network)).toBe(before);
});

const tapsIn = (result: Record<"transformers" | "threeWindingTransformers", ReadonlyArray<{ tapPos: number }>>) => {
  const positions = (list: "transformers" | "threeWindingTransformers"): number[] => result[list].map(({ tapPos }) => tapPos);
  return { transformers: positions("transformers"), threeWindingTransformers: positions("threeWindingTransformers") };
};

test("most of these taps have to move", () => {
  const moved = cases.flatMap(({ data, expected }) =>
    (["transformers", "threeWindingTransformers"] as const).flatMap((list) =>
      (data[list] ?? []).map(({ id, tapPos }) => expected[list][id] !== tapPos),
    ),
  );
  expect(moved.length).toBeGreaterThan(600);
  expect(moved.filter(Boolean).length / moved.length).toBeGreaterThan(0.4);
});
