import { type ConvergedPowerFlow, type GridFile, Network, runPowerFlow } from "../../src/index.ts";
import { contentOf, type Row, Tables } from "../../src/files/pandapower-tables.ts";
import { parseJson } from "../../src/files/parse-json.ts";
import { type Deviation, worstDeviations } from "../reference/grid-file.ts";

const camel = (column: string): string => column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());

/**
 * Compares powerlib's results for a pandapower file with those that pandapower has saved, in the same file or in another.
 * Only the buses, lines and so on that are in the file count, and not what else its equipment turns into.
 */
export function compareWithSaved(
  name: string, { grid }: GridFile, saved: string,
): { result: ConvergedPowerFlow; worst: Deviation[] } {
  const result = runPowerFlow(Network.fromJSON(grid));
  if (!result.converged) throw new Error(`${name}: ${result.reason}`);
  const tables = new Tables(contentOf(parseJson(saved) as Record<string, unknown>));

  /** The results of some rows in the order of their table. They can be saved in any other order. */
  const resultsOf = (table: string, columns?: string[], isWanted: (row: Row) => boolean = () => true) => {
    const byNumber = new Map(tables.rows(`res_${table}`).map((row) => [row.index, row]));
    return tables.rows(table).filter(isWanted).map(({ index }) => {
      const values = Object.entries(byNumber.get(index) ?? {}).filter(([column]) => columns?.includes(column) ?? true);
      return { ...Object.fromEntries(values.map(([column, value]) => [camel(column), value as number])), id: index };
    });
  };
  const isSlack = ({ slack }: Row): boolean => slack === true;
  const power = ["p_mw", "q_mvar"];
  const expected = {
    // Without the power at each bus, since a line in the place of an extended ward is not part of it.
    buses: resultsOf("bus", ["vm_pu", "va_degree"]),
    lines: resultsOf("line"),
    transformers: resultsOf("trafo"),
    threeWindingTransformers: resultsOf("trafo3w"),
    externalGrids: [...resultsOf("ext_grid", power), ...resultsOf("gen", power, isSlack)],
    generators: resultsOf("gen", power, (row) => !isSlack(row)),
  };
  const actual = { ...result };
  for (const list of Object.keys(expected) as Array<keyof typeof expected>) {
    actual[list] = result[list].slice(0, expected[list].length) as never;
  }
  const supplied = expected.buses.filter((bus) => "vmPu" in bus).map(({ id }) => id);
  const ours = expected.buses.filter((_, i) => result.buses[i].energised).map(({ id }) => id);
  if (supplied.join() !== ours.join()) throw new Error(`${name}: other buses have a supply`);
  return { result, worst: worstDeviations({ name, expected }, actual) };
}
