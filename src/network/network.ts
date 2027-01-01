import type { TransformerModel } from "../model/transformer.ts";
import * as build from "./build-equipment.ts";
import { type Checker, checker } from "./checker.ts";
import type {
  Battery, BatteryId, BatteryInput, Bus, BusId, BusInput, EarthingTransformer, EarthingTransformerId,
  EarthingTransformerInput, ExternalGrid, ExternalGridId, ExternalGridInput, Generator, GeneratorId, GeneratorInput,
  GridInput, Line, LineId, LineInput, Load, LoadId, LoadInput, Motor, MotorId, MotorInput, NamedInput, Shunt, ShuntId,
  ShuntInput, StaticGenerator, StaticGeneratorId, StaticGeneratorInput, Switch, SwitchId, SwitchInput,
  ThreeWindingTransformer, ThreeWindingTransformerId, ThreeWindingTransformerInput, Transformer, TransformerId,
  TransformerInput,
} from "./equipment.ts";
import { NetworkError } from "./errors.ts";
import { addEverything, copyEverything, fieldsOf, KIND_OF, type ListName, parseGrid, writeGrid } from "./grid-json.ts";
import type { Named } from "./names.ts";
import { EquipmentTable } from "./table.ts";

export interface NetworkOptions {
  name?: string | undefined;
  /** Default 50. */
  frequencyHz?: number | undefined;
  /** Circuit used for transformers. Default "t". */
  transformerModel?: TransformerModel | undefined;
  /** Base power for the per-unit calculation. It does not change the results. Default 1. */
  baseMva?: number | undefined;
}

/** An electricity grid, described with real equipment data. Refer to equipment by name, or by the id that add returns. */
export class Network {
  readonly name: string | undefined;
  readonly frequencyHz: number;
  readonly transformerModel: TransformerModel;
  readonly baseMva: number;
  readonly buses: EquipmentTable<Bus, BusInput>;
  readonly externalGrids: EquipmentTable<ExternalGrid, ExternalGridInput>;
  readonly lines: EquipmentTable<Line, LineInput>;
  readonly transformers: EquipmentTable<Transformer, TransformerInput>;
  readonly threeWindingTransformers: EquipmentTable<ThreeWindingTransformer, ThreeWindingTransformerInput>;
  readonly loads: EquipmentTable<Load, LoadInput>;
  readonly motors: EquipmentTable<Motor, MotorInput>;
  readonly staticGenerators: EquipmentTable<StaticGenerator, StaticGeneratorInput>;
  readonly generators: EquipmentTable<Generator, GeneratorInput>;
  readonly shunts: EquipmentTable<Shunt, ShuntInput>;
  readonly switches: EquipmentTable<Switch, SwitchInput>;
  readonly earthingTransformers: EquipmentTable<EarthingTransformer, EarthingTransformerInput>;
  readonly batteries: EquipmentTable<Battery, BatteryInput>;

  constructor(options: NetworkOptions = {}) {
    this.name = options.name ?? undefined;
    this.frequencyHz = options.frequencyHz ?? 50;
    this.transformerModel = options.transformerModel ?? "t";
    this.baseMva = options.baseMva ?? 1;
    const check = checker("The network", undefined);
    if (this.name !== undefined) check.text("name", this.name);
    check.positive("frequencyHz", this.frequencyHz);
    check.oneOf("transformerModel", this.transformerModel, ["t", "pi"]);
    check.positive("baseMva", this.baseMva);
    check.finish();

    const table = <T extends Named, Input extends NamedInput>(
      list: ListName,
      buildItem: (id: number, input: Input, check: Checker, network: Network) => T,
    ) =>
      new EquipmentTable<T, Input>(KIND_OF[list], (id, input, label) => {
        const check = checker(label, this);
        check.onlyKnown(input, fieldsOf(list));
        const item = buildItem(id, input, check, this);
        check.finish();
        return item;
      });

    this.buses = table("buses", build.buildBus);
    this.externalGrids = table("externalGrids", build.buildExternalGrid);
    this.lines = table("lines", build.buildLine);
    this.transformers = table("transformers", build.buildTransformer);
    this.threeWindingTransformers = table("threeWindingTransformers", build.buildThreeWindingTransformer);
    this.loads = table("loads", build.buildLoad);
    this.motors = table("motors", build.buildMotor);
    this.staticGenerators = table("staticGenerators", build.buildStaticGenerator);
    this.generators = table("generators", build.buildGenerator);
    this.shunts = table("shunts", build.buildShunt);
    this.switches = table("switches", build.buildSwitch);
    this.earthingTransformers = table("earthingTransformers", build.buildEarthingTransformer);
    this.batteries = table("batteries", build.buildBattery);
  }

  /** Reads a grid from JSON text or plain data. If there are mistakes, the NetworkError lists all of them. */
  static fromJSON(grid: GridInput | string): Network {
    const data = parseGrid(grid);
    let problems: readonly string[] = [];
    let network = new Network();
    try {
      const { name, frequencyHz, transformerModel } = data;
      network = new Network({ name, frequencyHz, transformerModel });
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error;
      problems = error.problems;
    }
    problems = [...problems, ...addEverything(network, data)];
    if (problems.length > 0) throw new NetworkError(problems);
    return network;
  }

  /** The whole grid as plain data for Network.fromJSON. JSON.stringify(network) uses it too. */
  toJSON(): GridInput {
    return writeGrid(this);
  }

  /** A copy that can be changed on its own. @internal */
  copy(): Network {
    const copy = new Network(this);
    copyEverything(this, copy);
    return copy;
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

  addThreeWindingTransformer(input: ThreeWindingTransformerInput): ThreeWindingTransformerId {
    return this.threeWindingTransformers.add(input);
  }

  addLoad(input: LoadInput): LoadId {
    return this.loads.add(input);
  }

  addMotor(input: MotorInput): MotorId {
    return this.motors.add(input);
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

  addSwitch(input: SwitchInput): SwitchId {
    return this.switches.add(input);
  }

  addEarthingTransformer(input: EarthingTransformerInput): EarthingTransformerId {
    return this.earthingTransformers.add(input);
  }

  addBattery(input: BatteryInput): BatteryId {
    return this.batteries.add(input);
  }
}
