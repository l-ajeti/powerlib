import { readFileSync } from "node:fs";
import {
  type BusId, type ConvergedPowerFlow, Network, type PowerFlowOptions, type TransformerModel,
} from "../../src/index.ts";

type Row = { id: number } & Record<string, number | null>;

/** One pandapower grid with its results, as written by tools/reference/generate.py. */
export interface GridFile {
  name: string;
  frequencyHz: number;
  baseMva: number;
  settings: { transformerModel: TransformerModel; enforceReactiveLimits: boolean };
  expected: Record<string, Row[]>;
  admittance: { buses: number[][]; row: number[]; col: number[]; g: number[]; b: number[] };
  [equipment: string]: unknown;
}

export const readGrid = (name: string): GridFile =>
  JSON.parse(readFileSync(new URL(`./grids/${name}.json`, import.meta.url), "utf8")) as GridFile;

const ADDERS = {
  externalGrids: "addExternalGrid",
  lines: "addLine",
  transformers: "addTransformer",
  threeWindingTransformers: "addThreeWindingTransformer",
  loads: "addLoad",
  staticGenerators: "addStaticGenerator",
  generators: "addGenerator",
  shunts: "addShunt",
  switches: "addSwitch",
} as const;

const BUS_FIELDS = ["bus", "fromBus", "toBus", "hvBus", "mvBus", "lvBus"];

/** pandapower says in et what a switch connects its bus to: a bus (b), a line (l) or a transformer (t, or t3). */
function switchInput(row: Record<string, unknown>, idsOf: Record<string, Map<number, number>>): Record<string, unknown> {
  const { bus, element, et, closed } = row;
  if (et === "b") return { bus, toBus: element, closed };
  if (et === "l") return { bus, line: idsOf.lines.get(element as number), closed };
  if (et === "t") return { bus, transformer: idsOf.transformers.get(element as number), closed };
  if (et === "t3") return { bus, threeWindingTransformer: idsOf.threeWindingTransformers.get(element as number), closed };
  throw new Error(`unknown kind of switch: ${et}`);
}

export function buildNetwork(file: GridFile): {
  network: Network;
  busOf: Map<number, BusId>;
  idsOf: Record<string, Map<number, number>>;
  options: PowerFlowOptions;
} {
  const network = new Network({ frequencyHz: file.frequencyHz, baseMva: file.baseMva });
  const busOf = new Map<number, BusId>();
  for (const { id, ...bus } of file.buses as Array<{ id: number; vnKv: number }>) busOf.set(id, network.addBus(bus));

  /** Our id for each of pandapower's, which can start anywhere and have gaps. */
  const idsOf: Record<string, Map<number, number>> = { buses: busOf };
  for (const [kind, adder] of Object.entries(ADDERS)) {
    const ids = (idsOf[kind] = new Map());
    for (const { id, ...row } of (file[kind] ?? []) as Row[]) {
      const input: Record<string, unknown> = kind === "switches" ? switchInput(row, idsOf) : { ...row };
      for (const field of BUS_FIELDS) if (field in input) input[field] = busOf.get(input[field] as number);
      ids.set(id, (network[adder] as (input: unknown) => number)(input));
    }
  }
  return { network, busOf, idsOf, options: file.settings };
}

export interface Deviation {
  /** For example "lines.pFromMw". */
  quantity: string;
  id: number;
  expected: number;
  actual: number;
  error: number;
  allowed: number;
}

/** The accuracy we promise: see "How results are checked" in docs/validation.md. */
function allowedError(field: string, expected: number): number {
  if (field === "vmPu") return 1e-6;
  if (field === "vaDegree") return 1e-4;
  return Math.max(1e-6, 1e-6 * Math.abs(expected));
}

/** The worst deviation from the expected results for every quantity, compared with what is allowed. */
export function worstDeviations(
  file: Pick<GridFile, "name" | "expected">, result: ConvergedPowerFlow,
): Deviation[] {
  const worst = new Map<string, Deviation>();
  for (const [kind, rows] of Object.entries(file.expected)) {
    const actualRows = result[kind as "buses"] as unknown as Array<Record<string, number | undefined>> | undefined;
    if (rows.length === 0) continue;
    if (actualRows?.length !== rows.length) throw new Error(`${file.name}: expected ${rows.length} ${kind}`);
    rows.forEach((row, i) => {
      for (const [field, expected] of Object.entries(row)) {
        const actual = actualRows[i][field];
        if (field === "id" || expected === null || actual === undefined) continue;
        let error = Math.abs(actual - expected);
        if (field === "vaDegree") error = Math.min(error % 360, 360 - (error % 360));
        const allowed = allowedError(field, expected);
        const quantity = `${kind}.${field}`;
        const previous = worst.get(quantity);
        if (!previous || error / allowed > previous.error / previous.allowed || Number.isNaN(error)) {
          worst.set(quantity, { quantity, id: row.id, expected, actual, error, allowed });
        }
      }
    });
  }
  return [...worst.values()];
}
