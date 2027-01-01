import {
  type ConvergedPowerFlow, type Fault, type GridFile, type GridInput, Network, type Phase, type Phases, type PowerFlowOptions,
  runPowerFlow, runShortCircuit, runTimeSeries, type TimeSeriesResult,
} from "../../src/index.ts";
import { contentOf, Tables } from "../../src/files/pandapower-tables.ts";
import { parseJson } from "../../src/files/parse-json.ts";
import { type Deviation, worstDeviations } from "../reference/grid-file.ts";

const camel = (column: string): string => column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());

/** Without any phase, as pandapower does unless it is asked for the phases (runpp_3ph). */
const spreadEvenly = ({ loads = [], staticGenerators = [], ...grid }: GridInput): GridInput => ({
  ...grid,
  loads: loads.map((load) => ({ ...load, phase: undefined })),
  staticGenerators: staticGenerators.map((generator) => ({ ...generator, phase: undefined })),
});

/**
 * Compares powerlib's results for a pandapower file with those that pandapower has saved, in the same file or in another.
 * Only the buses, lines and so on that are in the file count, and not what else its equipment turns into. Without other
 * options, taps stay where they are, because pandapower only moves them if it is asked to.
 */
export function compareWithSaved(
  name: string, { grid }: GridFile, saved: string, options: PowerFlowOptions = { moveTaps: false },
): { result: ConvergedPowerFlow; worst: Deviation[] } {
  const result = runPowerFlow(Network.fromJSON(spreadEvenly(grid)), options);
  if (!result.converged) throw new Error(`${name}: ${result.reason}`);
  const tables = new Tables(contentOf(parseJson(saved) as Record<string, unknown>));

  /** The results of some rows in the order of their table. They can be saved in any other order. */
  const resultsOf = (table: string, columns?: string[]) => {
    const byNumber = new Map(tables.rows(`res_${table}`).map((row) => [row.index, row]));
    return tables.rows(table).map(({ index }) => {
      const values = Object.entries(byNumber.get(index) ?? {}).filter(([column]) => columns?.includes(column) ?? true);
      return { ...Object.fromEntries(values.map(([column, value]) => [camel(column), value as number])), id: index };
    });
  };
  const power = ["p_mw", "q_mvar"];
  const expected = {
    // Without the power at each bus, since a line in the place of an extended ward is not part of it.
    buses: resultsOf("bus", ["vm_pu", "va_degree"]),
    lines: resultsOf("line"),
    transformers: resultsOf("trafo"),
    threeWindingTransformers: resultsOf("trafo3w"),
    externalGrids: resultsOf("ext_grid", power),
    generators: resultsOf("gen", power),
    batteries: resultsOf("storage", power),
  };
  const actual = { ...result };
  for (const list of Object.keys(expected) as Array<keyof typeof expected>) {
    actual[list] = result[list]?.slice(0, expected[list].length) as never;
  }
  const supplied = expected.buses.filter((bus) => "vmPu" in bus).map(({ id }) => id);
  const ours = expected.buses.filter((_, i) => result.buses[i].energised).map(({ id }) => id);
  if (supplied.join() !== ours.join()) throw new Error(`${name}: other buses have a supply`);
  return { result, worst: worstDeviations({ name, expected }, actual) };
}

/**
 * Compares voltages and loadings at each step with those that pandapower has calculated over time and saved in tables such
 * as res_over_time_bus. Returns the largest differences in per unit and percent.
 */
export function compareOverTime(
  { grid, profiles }: GridFile, saved: string,
): { result: TimeSeriesResult; steps: number; worst: Record<"bus" | "line", number> } {
  const net = contentOf(parseJson(saved) as Record<string, unknown>);
  const rowsOf = (table: string): number[][] => contentOf(net[`res_over_time_${table}`] as Record<string, unknown>).data as number[][];
  const expected = { bus: rowsOf("bus"), line: rowsOf("line") };
  const worst = { bus: 0, line: 0 };
  const result = runTimeSeries(Network.fromJSON(grid), {
    profiles,
    onMoment: ({ step, result: moment }) => {
      if (!moment.converged) throw new Error(moment.reason);
      const actual = { bus: moment.buses.map(({ vmPu }) => vmPu), line: moment.lines.map(({ loadingPercent }) => loadingPercent ?? NaN) };
      for (const table of ["bus", "line"] as const) {
        expected[table][step].forEach((value, i) => (worst[table] = Math.max(worst[table], Math.abs(actual[table][i] - value))));
      }
    },
  });
  return { result, steps: expected.bus.length, worst };
}

/** Columns such as p_a_from_mw in tables such as res_line_3ph, without the letter of the phase. */
const ON_PHASES = {
  bus: ["vm_pu", "va_degree"],
  line: ["p_from_mw", "q_from_mvar", "p_to_mw", "q_to_mvar", "i_from_ka", "i_to_ka"],
  trafo: ["p_hv_mw", "q_hv_mvar", "p_lv_mw", "q_lv_mvar", "i_hv_ka", "i_lv_ka", "loading_percent"],
} as const;

/**
 * Compares the results of each phase with those that pandapower has saved in such tables. Returns the largest difference for each
 * column, and how many values there were.
 */
export function compareOnPhases({ grid }: GridFile, saved: string): { worst: Record<string, number>; compared: number } {
  const tables = new Tables(contentOf(parseJson(saved) as Record<string, unknown>));
  const result = runPowerFlow(Network.fromJSON(grid), { toleranceMva: 1e-11 });
  if (!result.converged) throw new Error(result.reason);
  const ours = { bus: result.buses, line: result.lines, trafo: result.transformers };
  const worst: Record<string, number> = {};
  let compared = 0;
  const note = (column: string, actual: number | undefined, expected: unknown): void => {
    worst[column] = Math.max(worst[column] ?? 0, Math.abs(actual! - Number(expected)));
    compared++;
  };
  for (const table of ["bus", "line", "trafo"] as const) {
    tables.rows(`res_${table}_3ph`).forEach((row, i) => {
      const { phases } = ours[table][i] as { phases: Phases<Record<string, number>> };
      for (const column of ON_PHASES[table]) {
        for (const [letter, phase] of [["a", "L1"], ["b", "L2"], ["c", "L3"]] as ReadonlyArray<[string, Phase]>) {
          note(`${table} ${column}`, phases[phase][camel(column)], row[column.replace("_", `_${letter}_`)]);
        }
      }
      if (table === "bus") note("unbalance_percent", result.buses[i].unbalancePercent, row.unbalance_percent);
      if (table === "line") note("i_n_ka", result.lines[i].neutralKa, Math.max(Number(row.i_n_from_ka), Number(row.i_n_to_ka)));
    });
  }
  return { worst, compared };
}

/** A current that powerlib calculates in another way than pandapower. */
export interface Difference {
  readonly what: string;
  readonly bus: number;
  readonly ours: number;
  readonly saved: number;
  /** As a share of the saved one. */
  readonly relative: number;
}

/**
 * Compares short-circuit currents with those that pandapower has saved in tables such as res_bus_sc_3ph_max. Returns the
 * largest difference in each table and column. Some columns can be left out at some buses, by their number in the file.
 */
export function compareCurrents(
  name: string, { grid }: GridFile, saved: string, isWanted: (bus: number, column: string) => boolean = () => true,
): Difference[] {
  const tables = new Tables(contentOf(parseJson(saved) as Record<string, unknown>));
  const network = Network.fromJSON(grid);
  return tables.names.flatMap((table) => {
    const [, fault, extreme] = /^res_bus_sc_(3ph|2ph|1ph)_(max|min)$/.exec(table) ?? [];
    if (fault === undefined) return [];
    const { buses } = runShortCircuit(network, { fault: fault as Fault, case: extreme as "max" });
    const expected = new Map(tables.rows(table).map((row) => [row.index, row]));
    const numbers = tables.rows("bus").map(({ index }) => index);
    const other = numbers.find((number, i) => buses[i].energised !== (expected.get(number)?.ikss_ka !== undefined));
    if (other !== undefined) throw new Error(`${name}: only one of the two has a current at bus ${other} in ${table}`);
    // pandapower has no peak and no heat for faults to earth.
    const columns = ([["ikssKa", "ikss_ka"], ["ipKa", "ip_ka"], ["ithKa", "ith_ka"]] as const).slice(0, fault === "1ph" ? 1 : 3);
    return columns.flatMap(([field, column]) => {
      const differences = numbers.flatMap((bus, i): Difference[] => {
        if (!buses[i].energised || !isWanted(bus, column)) return [];
        const [ours, theirs] = [buses[i][field], Number(expected.get(bus)?.[column])];
        const relative = ours === theirs ? 0 : Math.abs(ours / theirs - 1);
        return [{ what: `${table} ${column}`, bus, ours, saved: theirs, relative }];
      });
      // NaN comes first, because one of the two does not know the current then.
      return differences.length === 0 ? [] : differences.reduce((a, b) => (a.relative >= b.relative || Number.isNaN(a.relative) ? a : b));
    });
  });
}
