import * as build from "./build-equipment.ts";
import type {
  Bus, BusId, BusInput, CommonInput, ExternalGrid, ExternalGridId, ExternalGridInput, Generator, GeneratorId,
  GeneratorInput, Line, LineId, LineInput, Load, LoadId, LoadInput, Shunt, ShuntId, ShuntInput, StaticGenerator,
  StaticGeneratorId, StaticGeneratorInput, Transformer, TransformerId, TransformerInput,
} from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import { EquipmentTable } from "./table.ts";

export interface NetworkOptions {
  /** Default 50. */
  frequencyHz?: number | undefined;
  /** Base power for the per-unit calculation. It does not change the results. Default 1. */
  baseMva?: number | undefined;
}

/** An electricity grid, described with real equipment data. Refer to equipment by name, or by the id that add returns. */
export class Network {
  readonly frequencyHz: number;
  readonly baseMva: number;
  readonly buses: EquipmentTable<Bus, BusInput>;
  readonly externalGrids: EquipmentTable<ExternalGrid, ExternalGridInput>;
  readonly lines: EquipmentTable<Line, LineInput>;
  readonly transformers: EquipmentTable<Transformer, TransformerInput>;
  readonly loads: EquipmentTable<Load, LoadInput>;
  readonly staticGenerators: EquipmentTable<StaticGenerator, StaticGeneratorInput>;
  readonly generators: EquipmentTable<Generator, GeneratorInput>;
  readonly shunts: EquipmentTable<Shunt, ShuntInput>;

  constructor(options: NetworkOptions = {}) {
    this.frequencyHz = options.frequencyHz ?? 50;
    this.baseMva = options.baseMva ?? 1;
    if (!(this.frequencyHz > 0)) throw new NetworkError(`frequencyHz must be greater than 0, got ${this.frequencyHz}.`);
    if (!(this.baseMva > 0)) throw new NetworkError(`baseMva must be greater than 0, got ${this.baseMva}.`);

    const table = <T extends { readonly id: number; readonly name: string | undefined }, Input extends CommonInput>(
      kind: string,
      buildItem: (id: number, input: Input, check: build.Checker) => T,
    ) =>
      new EquipmentTable<T, Input>(kind, (id, input, label) =>
        buildItem(id, input, build.checker(label, this.buses)),
      );

    this.buses = table("Bus", build.buildBus);
    this.externalGrids = table("External grid", build.buildExternalGrid);
    this.lines = table("Line", build.buildLine);
    this.transformers = table("Transformer", build.buildTransformer);
    this.loads = table("Load", build.buildLoad);
    this.staticGenerators = table("Static generator", build.buildStaticGenerator);
    this.generators = table("Generator", build.buildGenerator);
    this.shunts = table("Shunt", build.buildShunt);
  }

  addBus(input: BusInput): BusId {
    return this.buses.add(input);
  }

  addExternalGrid(input: ExternalGridInput): ExternalGridId {
    return this.externalGrids.add(input);
  }

  addLine(input: LineInput): LineId {
    return this.lines.add(input);
  }

  addTransformer(input: TransformerInput): TransformerId {
    return this.transformers.add(input);
  }

  addLoad(input: LoadInput): LoadId {
    return this.loads.add(input);
  }

  addStaticGenerator(input: StaticGeneratorInput): StaticGeneratorId {
    return this.staticGenerators.add(input);
  }

  addGenerator(input: GeneratorInput): GeneratorId {
    return this.generators.add(input);
  }

  addShunt(input: ShuntInput): ShuntId {
    return this.shunts.add(input);
  }
}
