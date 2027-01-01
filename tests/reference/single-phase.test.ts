import { describe, expect, test } from "vitest";
import { type ConvergedPowerFlow, type Phases, runPowerFlow } from "../../src/index.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";
import { converged } from "./over-time.ts";
import { read } from "./short-circuit-data.ts";

/** What a program finds for each bus, line or transformer. Three numbers belong to L1, L2 and L3. Null without supply. */
interface Found {
  /** Voltage in per unit, angle in degrees. In pandapower also how uneven they are, in percent. */
  buses: Row[];
  /** Active and reactive power into the from end, and current at the to end. In pandapower also the one in the neutral. */
  lines: Row[];
  /** The same for the sides with high and low voltage. In pandapower also the loading in percent. */
  transformers: Row[];
  threeWindingTransformers?: Row[];
}
type Row = ReadonlyArray<number | null>;

/** Written by tools/reference/single_phase.py. */
type Case = Omit<GridFile, "expected"> & { expected: { "power-grid-model": Found; pandapower?: Found } };
const known = read<Case[]>("single-phase.json");
const random = read<Case[]>("random-single-phase.json");

/** Both circuits of a transformer have a program of their own, and the only reason for a difference is the last digit. */
const PROGRAMS = [
  { program: "power-grid-model", transformerModel: "pi", pu: 2e-9, degrees: 1e-7, mw: 2e-9, ka: 2e-9 },
  { program: "pandapower", transformerModel: "t", pu: 6e-8, degrees: 6e-6, mw: 6e-9, ka: 2e-7 },
] as const;
const PERCENT = 1e-5;

type Item = { readonly phases?: Phases<object> };
const each = ({ phases }: Item, field: string): number[] =>
  (["L1", "L2", "L3"] as const).map((phase) => (phases![phase] as Record<string, number>)[field]);

/** The worst difference for each quantity, in multiples of what is allowed. */
function differences(result: ConvergedPowerFlow, found: Found, { pu, degrees, mw, ka }: (typeof PROGRAMS)[number]): string[] {
  const worst = new Map<string, number>();
  const compare = (
    list: readonly Item[], rows: readonly Row[], fields: ReadonlyArray<readonly [name: string, allowed: number]>,
    last?: readonly [name: string, allowed: number, valueOf: (item: never) => number],
  ): void => {
    expect(rows.length).toBe(list.length);
    rows.forEach((row, i) => {
      const actual = fields.flatMap(([name, allowed]) => each(list[i], name).map((value) => ({ name, allowed, value })));
      if (row.length > actual.length) actual.push({ name: last![0], allowed: last![1], value: last![2](list[i] as never) });
      expect(actual.length).toBe(row.length);
      actual.forEach(({ name, allowed, value }, k) => {
        const off = Math.abs(value - (row[k] ?? 0));
        const error = (name === "vaDegree" ? Math.min(off, Math.abs(360 - off)) : off) / allowed;
        if (!(error <= (worst.get(name) ?? 1))) worst.set(name, error);
      });
    });
  };
  expect(result.buses.map(({ energised }) => energised)).toEqual(found.buses.map(([voltage]) => voltage !== null));
  compare(result.buses, found.buses, [["vmPu", pu], ["vaDegree", degrees]],
    ["unbalancePercent", PERCENT, (bus: ConvergedPowerFlow["buses"][number]) => bus.unbalancePercent!]);
  compare(result.lines, found.lines, [["pFromMw", mw], ["qFromMvar", mw], ["iToKa", ka]],
    ["neutralKa", ka, (line: ConvergedPowerFlow["lines"][number]) => line.neutralKa!]);
  compare(result.transformers, found.transformers, [["pHvMw", mw], ["qHvMvar", mw], ["iLvKa", ka]],
    ["loadingPercent", PERCENT, (item: ConvergedPowerFlow["transformers"][number]) => item.loadingPercent!]);
  compare(result.threeWindingTransformers, found.threeWindingTransformers ?? [], [["pHvMw", mw], ["qHvMvar", mw], ["iLvKa", ka]]);
  return [...worst].map(([name, error]) => `${name} is off by ${error.toPrecision(3)} times as much as allowed`);
}

describe.each(PROGRAMS)("$program finds the same for each phase", (settings) => {
  const { program, transformerModel } = settings;
  test.each([...known, ...random].filter(({ expected }) => expected[program] !== undefined))("$name", (grid) => {
    const { network } = buildNetwork(grid as unknown as GridFile);
    const result = converged(runPowerFlow(network, { transformerModel, toleranceMva: 1e-11, checks: false }));
    expect(differences(result, grid.expected[program]!, settings)).toEqual([]);
  });
});
