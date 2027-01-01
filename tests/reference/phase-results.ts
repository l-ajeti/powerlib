import type { ConvergedPowerFlow, Phases } from "../../src/index.ts";
import type { GridFile } from "./grid-file.ts";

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

/** A grid with equipment on a single phase, written by tools/reference/single_phase.py. */
export type PhaseCase = Omit<GridFile, "expected"> & { expected: { "power-grid-model": Found; pandapower?: Found } };

type Item = { readonly phases?: Phases<object> };
const ofEachPhase = ({ phases }: Item, field: string): number[] =>
  (["L1", "L2", "L3"] as const).map((phase) => (phases![phase] as Record<string, number>)[field]);

/** The largest difference of each field from what another program finds, in the unit of the field. */
export function worstOnPhases(result: ConvergedPowerFlow, found: Found): Map<string, number> {
  const worst = new Map<string, number>();
  /** Every row has three numbers for each of the fields, and maybe one more that all phases have together. */
  const compare = (kind: "buses" | "lines" | "transformers" | "threeWindingTransformers", fields: readonly string[], last?: string): void => {
    const rows = found[kind] ?? [];
    if (rows.length !== result[kind].length) throw new Error(`Expected ${rows.length} ${kind}, got ${result[kind].length}.`);
    result[kind].forEach((item: Item, i) => {
      const actual = fields.flatMap((field) => ofEachPhase(item, field).map((value) => ({ field, value })));
      if (rows[i].length > actual.length) actual.push({ field: last!, value: (item as Record<string, number>)[last!] });
      if (rows[i].length !== actual.length) throw new Error(`Expected ${rows[i].length} numbers for one of the ${kind}, got ${actual.length}.`);
      actual.forEach(({ field, value }, k) => {
        const off = Math.abs(value - (rows[i][k] ?? 0));
        const error = field === "vaDegree" ? Math.min(off, Math.abs(360 - off)) : off;
        if (!(error <= (worst.get(field) ?? -1))) worst.set(field, error);
      });
    });
  };
  compare("buses", ["vmPu", "vaDegree"], "unbalancePercent");
  compare("lines", ["pFromMw", "qFromMvar", "iToKa"], "neutralKa");
  compare("transformers", ["pHvMw", "qHvMvar", "iLvKa"], "loadingPercent");
  compare("threeWindingTransformers", ["pHvMw", "qHvMvar", "iLvKa"]);
  return worst;
}
