import { expect, test } from "vitest";
import { readGridFile, runPowerFlow } from "../../src/index.ts";
import { pandapowerFile } from "../files/pandapower-file.ts";
import { buildNetwork, worstDeviations } from "./grid-file.ts";
import { read, readRandomGrids } from "./short-circuit-data.ts";

type Table = "svc" | "ssc";
/** A random grid with an SVC or a STATCOM (ssc), as pandapower describes them. Written by tools/reference/more_equipment.py. */
interface Case {
  grid: string;
  data: Partial<Record<Table, Array<{ bus: number; controllable: boolean }>>>;
  /** What each of them feeds in goes by their table. */
  expected: { vmPu: Array<number | null>; vaDegree: Array<number | null>; qMvar: Partial<Record<Table, Array<number | null>>> };
}
const cases = read<Case[]>("random-voltage-control.json");
const grids = readRandomGrids();

test.each(cases)("$grid: SVC and STATCOM match pandapower", ({ grid, data, expected: { vmPu, vaDegree, qMvar } }) => {
  const { network, options } = buildNetwork(grids.get(grid)!);
  const bus = [...network.buses].map(({ vnKv }) => ({ vn_kv: vnKv }));
  const { grid: added } = readGridFile(pandapowerFile({ bus, ...data }));
  for (const { id } of network.buses) network.buses.update(id, { name: added.buses[id].name });
  for (const item of added.buses.slice(bus.length)) network.addBus(item);
  for (const item of added.generators ?? []) network.addGenerator(item);
  for (const item of added.shunts ?? []) network.addShunt(item);
  for (const item of added.lines ?? []) network.addLine(item);

  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  const buses = vmPu.map((vm, id) => ({ id, vmPu: vm, vaDegree: vaDegree[id] }));
  const deviations = worstDeviations({ name: grid, expected: { buses } }, { ...result, buses: result.buses.slice(0, bus.length) });
  expect(deviations.filter(({ error, allowed }) => !(error <= allowed))).toEqual([]);
  for (const [table, items] of Object.entries(data)) {
    items.forEach(({ controllable }, i) => {
      const name = `${table} ${i}`;
      const drawn = () => (table === "svc" ? result.shunt(name).qMvar : result.line(name).qFromMvar);
      const [ours, theirs] = [controllable ? result.generator(name).qMvar : -drawn(), qMvar[table as Table]![i]];
      expect(ours).toBeCloseTo(theirs ?? 0, 5);
    });
  }
});
