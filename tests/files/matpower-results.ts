import { type GridFile, Network, runPowerFlow } from "../../src/index.ts";
import { type Deviation, worstDeviations } from "../reference/grid-file.ts";

/** What tools/reference/matpower.py writes next to a file. */
interface Saved {
  /** Voltage in pu and angle in degrees, by the number of the bus. Without the buses that are isolated. */
  buses: Record<string, [vmPu: number, vaDegree: number]>;
  /** Active and reactive power into the from end and into the to end. Nothing for a branch that is out of service. */
  branches: Record<string, Array<number | null>>;
}

const numberOf = (name: unknown): string => /\d+/.exec(String(name))![0];

/** Compares powerlib's results for a MATPOWER file with those that MATPOWER's equations give. */
export function compareWithMatpower(name: string, { grid }: GridFile, saved: string): Deviation[] {
  const { buses, branches } = JSON.parse(saved) as Saved;
  const result = runPowerFlow(Network.fromJSON(grid));
  if (!result.converged) throw new Error(`${name}: ${result.reason}`);
  const { lines = [], transformers = [] } = grid;
  if (lines.length + transformers.length !== Object.keys(branches).length) throw new Error(`${name}: other branches`);

  const expected = {
    buses: grid.buses.map((bus, id) => {
      const [vmPu, vaDegree] = buses[numberOf(bus.name)] ?? [0, null];
      return { id, vmPu, vaDegree };
    }),
    lines: lines.map((line, id) => {
      const [pFromMw, qFromMvar, pToMw, qToMvar] = branches[line.name!];
      return { id, pFromMw, qFromMvar, pToMw, qToMvar };
    }),
    transformers: transformers.map((transformer, id) => {
      const flows = branches[transformer.name!];
      // The from end comes first in the name and in the results. It can be the side with the lower voltage.
      const [pHvMw, qHvMvar, pLvMw, qLvMvar] =
        numberOf(transformer.name) === numberOf(transformer.hvBus) ? flows : [...flows.slice(2), ...flows];
      return { id, pHvMw, qHvMvar, pLvMw, qLvMvar };
    }),
  };
  return worstDeviations({ name, expected }, result);
}
