import { describe } from "../network/describe.ts";
import type { BusId, ExternalGrid, Generator, Motor, StaticGenerator, Transformer } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import type { Network } from "../network/network.ts";
import { highestVoltageFactor, isLowVoltage, type ShortCircuitCase, USUAL, voltageFactor } from "./short-circuit-case.ts";
import { isMachine, type Supply } from "./supply.ts";

/** Something that feeds a fault, as an impedance in ohm with a voltage behind it. */
export interface Source {
  readonly bus: BusId;
  readonly r: number;
  readonly x: number;
  /** The resistance that tells how fast the first peak fades. */
  readonly rFading: number;
}

/**
 * A generator with a transformer of its own. The voltage inside depends on the load of both, so the standard corrects
 * their impedances together.
 */
export interface PowerStationUnit {
  readonly generator: Generator;
  readonly transformer: Transformer;
  /** The generator before any correction. */
  readonly source: Source;
  /** Multiplies both impedances. The standard calls it K_S, or K_SO without taps that change under load. */
  readonly correction: number;
  /** Multiplies the one of the generator for a fault right at it. The one of the transformer then stays as it is. */
  readonly ownCorrection: number;
}

/** External grids, generators, motors and asynchronous generators, with their corrected impedances. */
export function findSources(
  network: Network, { nodeOfBus }: Supply, which: ShortCircuitCase, units: readonly PowerStationUnit[],
): Source[] {
  const { externalGrids, generators, motors, staticGenerators } = network;
  const isActive = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOfBus[item.bus] >= 0;
  const unitOf = new Map(units.map((unit) => [unit.generator.id, unit]));
  const sources = [...externalGrids].filter(isActive).map((grid) => gridImpedance(network, grid, which));
  for (const generator of generators) {
    if (!isActive(generator) || !isMachine(generator)) continue;
    const factor = unitOf.get(generator.id)?.correction ?? generatorCorrection(network, generator, which);
    const { bus, r, x, rFading } = generatorImpedance(network, generator);
    sources.push({ bus, r: r * factor, x: x * factor, rFading: rFading * factor });
  }
  // Motors may be off and the wind may be calm, so the lowest current has to do without them.
  if (which.extreme === "min") return sources;
  const asynchronous = [...staticGenerators].filter((generator) => isActive(generator) && !isInverter(generator));
  return [
    ...sources,
    ...[...motors].filter(isActive).map((motor) => motorImpedance(network, motor)),
    ...asynchronous.map((generator) => asynchronousImpedance(network, generator)),
  ];
}

/** Behind this impedance, the wider grid has its nominal voltage. */
export function gridImpedance(network: Network, grid: ExternalGrid, which: ShortCircuitCase): Source {
  const { bus, sScMaxMva, sScMinMva, rxMax = USUAL.rx, rxMin = rxMax } = grid;
  const { vnKv } = network.buses.get(bus);
  const [sScMva, rx] = which.extreme === "max" ? [sScMaxMva, rxMax] : [sScMinMva, rxMin];
  return withRatio(bus, (voltageFactor(vnKv, which) * vnKv ** 2) / sScMva!, rx);
}

/** What the motor is while it starts. A fault makes it feed in as much as it draws then. */
function motorImpedance(network: Network, motor: Motor): Source {
  const { bus, lrcPu, vnKv = network.buses.get(bus).vnKv, rx = usualMotorRx(vnKv) } = motor;
  return withRatio(bus, vnKv ** 2 / (lrcPu! * ratedMvaOfMotor(motor)), rx);
}

export const usualMotorRx = (vnKv: number): number => (isLowVoltage(vnKv) ? USUAL.lowVoltageMotorRx : USUAL.rx);

export const ratedMvaOfMotor = ({
  pnMechMw, cosPhi, efficiencyPercent, cosPhiN = cosPhi, efficiencyNPercent = efficiencyPercent,
}: Motor): number => pnMechMw / ((efficiencyNPercent / 100) * cosPhiN);

/** Whether an inverter carries all of its power. Then that one decides how much current flows in a short circuit. */
export const isInverter = ({ generatorType }: StaticGenerator): boolean => generatorType === "current_source";

/**
 * A generator that a fault makes feed in like a motor. With an inverter for a part of its power, it depends on that one too,
 * so its maker states the highest current at a fault right there. This is the impedance that lets as much through.
 */
function asynchronousImpedance(network: Network, generator: StaticGenerator): Source {
  const { bus, generatorType, lrcPu, maxIkKa, kappa = USUAL.kappa, rx = USUAL.rx } = generator;
  const { vnKv } = network.buses.get(bus);
  const z =
    generatorType === "async"
      ? vnKv ** 2 / (lrcPu! * ratedMvaOf(generator))
      : (kappa * Math.SQRT2 * vnKv) / (Math.sqrt(3) * maxIkKa!);
  return withRatio(bus, z, rx);
}

function withRatio(bus: BusId, z: number, rx: number): Source {
  const x = z / Math.hypot(1, rx);
  return { bus, r: rx * x, x, rFading: rx * x };
}

function generatorImpedance(network: Network, generator: Generator): Source {
  const { bus, snMva, xdssPu, vnKv = network.buses.get(bus).vnKv } = generator;
  const x = (xdssPu! * vnKv ** 2) / snMva!;
  // The first peak fades faster than the resistance of the winding explains. The standard gives these shares for it.
  const rFading = x * (isLowVoltage(vnKv) ? 0.15 : snMva! < 100 ? 0.07 : 0.05);
  return { bus, r: generator.rdssOhm ?? rFading, x, rFading };
}

/** The load of a generator raises the voltage inside. The standard covers that with this factor, which it calls K_G. */
function generatorCorrection(network: Network, generator: Generator, which: ShortCircuitCase): number {
  const { vnKv } = network.buses.get(generator.bus);
  return (vnKv / highestKv(network, generator)) * loadCorrection(network, generator, which);
}

/** The voltage at the generator can stay this high for good. */
const highestKv = (network: Network, { bus, vnKv = network.buses.get(bus).vnKv, pgPercent = 0 }: Generator): number =>
  vnKv * (1 + pgPercent / 100);

function loadCorrection(
  network: Network, { bus, xdssPu, cosPhi = USUAL.cosPhi }: Generator, which: ShortCircuitCase, x = xdssPu!,
): number {
  return highestVoltageFactor(network.buses.get(bus).vnKv, which) / (1 + x * Math.sqrt(1 - cosPhi ** 2));
}

/** The generators with a transformer of their own. If that one is switched off, a generator is like any other. */
export function findUnits(network: Network, supply: Supply, which: ShortCircuitCase): PowerStationUnit[] {
  const { nodeOfBus, from, to } = supply;
  const unitAt = new Map<number, PowerStationUnit>();
  for (const generator of network.generators) {
    if (!generator.inService || !isMachine(generator) || generator.powerStationTrafo === undefined) continue;
    const transformer = network.transformers.get(generator.powerStationTrafo);
    const branch = network.lines.size + transformer.id;
    const node = nodeOfBus[generator.bus];
    if (node < 0 || to[branch] !== node || from[branch] < 0) continue;
    const other = unitAt.get(node)?.generator;
    if (other !== undefined) {
      const both = [other, generator].map((item) => describe(network, "Generator", item)).join(" and ");
      throw new NetworkError(`${both} share a bus, so neither has a transformer of its own. Leave out powerStationTrafo.`);
    }
    const source = generatorImpedance(network, generator);
    unitAt.set(node, { generator, transformer, source, ...unitCorrections(network, generator, transformer, which) });
  }
  return [...unitAt.values()];
}

function unitCorrections(
  network: Network, generator: Generator, transformer: Transformer, which: ShortCircuitCase,
): Pick<PowerStationUnit, "correction" | "ownCorrection"> {
  const { vkPercent, vkrPercent, oltc = false, ptPercent = 0 } = transformer;
  const { vnKv: hvKv } = network.buses.get(transformer.hvBus);
  const ratio = transformer.vnLvKv / transformer.vnHvKv;
  const ownCorrection = loadCorrection(network, generator, which);
  if (oltc) {
    const { vnKv = network.buses.get(generator.bus).vnKv, xdssPu } = generator;
    const x = Math.abs(xdssPu! - Math.sqrt(vkPercent ** 2 - vkrPercent ** 2) / 100);
    return { correction: ((hvKv / vnKv) * ratio) ** 2 * loadCorrection(network, generator, which, x), ownCorrection };
  }
  const correction = (hvKv / highestKv(network, generator)) * ratio * (1 - ptPercent / 100) * ownCorrection;
  return { correction, ownCorrection: ownCorrection / (1 + (generator.pgPercent ?? 0) / 100) };
}

/**
 * The current of solar plants, batteries and other inverters at each node that has some. They limit it themselves, no
 * matter how low the voltage gets. It is given as the power in MVA that it would carry at the nominal voltage.
 */
export function inverterCurrents(network: Network, { nodeOfBus }: Supply): Map<number, number> {
  const currentAt = new Map<number, number>();
  for (const inverter of [...[...network.staticGenerators].filter(isInverter), ...findInverters(network)]) {
    const { inService, bus, k = USUAL.k } = inverter;
    const node = nodeOfBus[bus];
    if (inService && node >= 0) currentAt.set(node, (currentAt.get(node) ?? 0) + k * ratedMvaOf(inverter));
  }
  return currentAt;
}

/** The generators that are inverters and hold the voltage. */
export const findInverters = (network: Network): Generator[] =>
  [...network.generators].filter((generator) => !isMachine(generator));

/** The power that it feeds in, before its scaling. */
export const feedsMva = (generator: StaticGenerator | Generator): number =>
  "qMvar" in generator ? Math.hypot(generator.pMw, generator.qMvar) : Math.abs(generator.pMw);

/** If the rated power is unknown, the power that it feeds in. One that feeds in less at present can still give all of it. */
const ratedMvaOf = (generator: StaticGenerator | Generator): number =>
  generator.snMva ?? feedsMva(generator) * Math.max(1, generator.scaling);
