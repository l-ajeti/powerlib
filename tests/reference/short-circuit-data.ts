import { readFileSync } from "node:fs";
import type { MotorInput, Network } from "../../src/index.ts";
import { buildNetwork, type GridFile } from "./grid-file.ts";

/** What a grid needs in addition, by list, with the id that the equipment has in pandapower. */
export type AddedData = Record<string, Array<{ id: number } & Record<string, unknown>>>;

export const read = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`./${file}`, import.meta.url), "utf8")) as T;

/** The random grids by name. */
export const readRandomGrids = (): Map<string, GridFile> =>
  new Map(read<GridFile[]>("random.json").map((grid) => [grid.name, grid]));

/** The grid with all added data. Motors are new, and everything else gets more values. */
export function withData(file: GridFile, ...added: readonly AddedData[]): Network {
  const { network, idsOf } = buildNetwork(file);
  for (const { motors = [], ...data } of added) {
    for (const [list, rows] of Object.entries(data)) {
      for (const { id, ...values } of rows) {
        const trafo = values.powerStationTrafo;
        const input = trafo === undefined ? values : { ...values, powerStationTrafo: idsOf.transformers.get(trafo as number) };
        network[list as "lines"].update(idsOf[list].get(id) as never, input);
      }
    }
    for (const { id, ...motor } of motors) {
      network.addMotor({ ...motor, bus: idsOf.buses.get(motor.bus as number) } as unknown as MotorInput);
    }
  }
  return network;
}

export function withoutInverters(network: Network): Network {
  for (const { id } of network.staticGenerators) network.staticGenerators.update(id, { inService: false });
  return network;
}
