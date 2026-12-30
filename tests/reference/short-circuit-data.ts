import { readFileSync } from "node:fs";
import type { MotorInput, Network, StaticGeneratorInput } from "../../src/index.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";

/** What a grid needs in addition, by list, with the id that the equipment has in pandapower. */
export type AddedData = Record<string, Array<{ id: number } & Record<string, unknown>>>;

export const read = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`./${file}`, import.meta.url), "utf8")) as T;

/** The random grids by name. */
export const readRandomGrids = (): Map<string, GridFile> =>
  new Map(read<GridFile[]>("random.json").map((grid) => [grid.name, grid]));

/** The grid with all added data. What comes with its bus is new, such as a motor, and everything else gets more values. */
export function withData(file: GridFile, ...added: readonly AddedData[]): Network {
  const { network, idsOf } = buildNetwork(file);
  for (const [list, rows] of added.flatMap((data) => Object.entries(data))) {
    for (const { id, ...values } of rows) {
      const { bus, powerStationTrafo: trafo } = values as Record<string, number | undefined>;
      const input = trafo === undefined ? values : { ...values, powerStationTrafo: idsOf.transformers.get(trafo) };
      if (bus === undefined) network[list as "lines"].update(idsOf[list].get(id) as never, input);
      else if (list === "motors") network.addMotor({ ...input, bus: idsOf.buses.get(bus) } as unknown as MotorInput);
      else network.addStaticGenerator({ ...input, bus: idsOf.buses.get(bus) } as unknown as StaticGeneratorInput);
    }
  }
  return network;
}

export function withoutInverters(network: Network): Network {
  for (const { id } of network.staticGenerators) network.staticGenerators.update(id, { inService: false });
  return network;
}
