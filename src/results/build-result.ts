import { type GridModel, SLACK } from "../model/grid-model.ts";
import type { BusId, Generator, Line } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import type { Network } from "../network/network.ts";
import type { Solution } from "../solver/newton-raphson.ts";
import type {
  BusResult, ConvergedPowerFlow, ExternalGridResult, GeneratorResult, LineResult, ShuntResult,
} from "./result-types.ts";

/** Turns the solved node voltages back into results for each piece of equipment. */
export function buildResult(network: Network, model: GridModel, solution: Solution): ConvergedPowerFlow {
  const { baseMva, nodeOfBus } = model;
  const { vm, va } = solution;
  const isActive = (item: { inService: boolean; bus: BusId }): boolean => item.inService && nodeOfBus[item.bus] >= 0;

  const drawnP = new Float64Array(network.buses.size);
  const drawnQ = new Float64Array(network.buses.size);
  const draw = (bus: BusId, pMw: number, qMvar: number): void => {
    drawnP[bus] += pMw;
    drawnQ[bus] += qMvar;
  };
  let loadMw = 0;
  let shuntMw = 0;
  let generationMw = 0;

  for (const load of network.loads) {
    if (!isActive(load)) continue;
    draw(load.bus, load.pMw * load.scaling, load.qMvar * load.scaling);
    loadMw += load.pMw * load.scaling;
  }
  for (const source of network.staticGenerators) {
    if (!isActive(source)) continue;
    draw(source.bus, -source.pMw * source.scaling, -source.qMvar * source.scaling);
    generationMw += source.pMw * source.scaling;
  }

  const shunts: ShuntResult[] = [];
  for (const shunt of network.shunts) {
    let factor = 0;
    if (isActive(shunt)) {
      const busKv = network.buses.get(shunt.bus).vnKv;
      factor = shunt.step * ((vm[nodeOfBus[shunt.bus]] * busKv) / (shunt.vnKv ?? busKv)) ** 2;
    }
    const pMw = shunt.pMw * factor;
    const qMvar = shunt.qMvar * factor;
    draw(shunt.bus, pMw, qMvar);
    shuntMw += pMw;
    shunts.push({ id: shunt.id, name: shunt.name, pMw, qMvar });
  }

  // Whatever the fixed equipment does not cover comes from the generators and external grids at that node.
  const missingP = (node: number): number => (solution.p[node] - model.p[node]) * baseMva;
  const missingQ = (node: number): number => (solution.q[node] - model.q[node]) * baseMva;

  const generatorsAt = groupByNode(network.generators, nodeOfBus);
  const generatorQ = new Map<number, number>();
  const suppliedQ = new Map<number, number>();
  for (const [node, group] of generatorsAt) {
    const shares = model.type[node] === SLACK ? group.map(closestToZero) : shareReactivePower(group, missingQ(node));
    group.forEach((generator, i) => generatorQ.set(generator.id, shares[i]));
    suppliedQ.set(node, shares.reduce((sum, share) => sum + share, 0));
  }
  const generators: GeneratorResult[] = [];
  for (const generator of network.generators) {
    const pMw = isActive(generator) ? generator.pMw * generator.scaling : 0;
    const qMvar = generatorQ.get(generator.id) ?? 0;
    draw(generator.bus, -pMw, -qMvar);
    generationMw += pMw;
    generators.push({ id: generator.id, name: generator.name, pMw, qMvar });
  }

  const gridsAt = groupByNode(network.externalGrids, nodeOfBus);
  const externalGrids: ExternalGridResult[] = [];
  for (const grid of network.externalGrids) {
    let pMw = 0;
    let qMvar = 0;
    if (isActive(grid)) {
      const node = nodeOfBus[grid.bus];
      const sharedBy = gridsAt.get(node)?.length ?? 1;
      pMw = missingP(node) / sharedBy;
      qMvar = (missingQ(node) - (suppliedQ.get(node) ?? 0)) / sharedBy;
    }
    draw(grid.bus, -pMw, -qMvar);
    generationMw += pMw;
    externalGrids.push({ id: grid.id, name: grid.name, pMw, qMvar });
  }

  const lines = Array.from(network.lines, (line) => lineResult(network, model, solution, line));
  const buses = Array.from(network.buses, (bus): BusResult => {
    const node = nodeOfBus[bus.id];
    const energised = node >= 0;
    return {
      id: bus.id,
      name: bus.name,
      energised,
      vmPu: energised ? vm[node] : 0,
      vaDegree: energised ? (va[node] * 180) / Math.PI : 0,
      pMw: drawnP[bus.id],
      qMvar: drawnQ[bus.id],
    };
  });

  return {
    converged: true,
    iterations: solution.iterations,
    maxMismatchMva: solution.mismatch * baseMva,
    buses,
    lines,
    externalGrids,
    generators,
    shunts,
    totals: { generationMw, loadMw, shuntMw, lossesMw: lines.reduce((sum, line) => sum + line.plMw, 0) },
    bus: (id) => find(buses, id, "bus"),
    line: (id) => find(lines, id, "line"),
    externalGrid: (id) => find(externalGrids, id, "external grid"),
    generator: (id) => find(generators, id, "generator"),
    shunt: (id) => find(shunts, id, "shunt"),
  };
}

function find<T>(results: readonly T[], id: number, kind: string): T {
  const result = results[id];
  if (result === undefined) throw new NetworkError(`There is no result for ${kind} ${id}.`);
  return result;
}

function groupByNode<T extends { inService: boolean; bus: BusId }>(
  items: Iterable<T>,
  nodeOfBus: Int32Array,
): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const node = nodeOfBus[item.bus];
    if (!item.inService || node < 0) continue;
    const group = groups.get(node);
    if (group) group.push(item);
    else groups.set(node, [item]);
  }
  return groups;
}

/** At a bus with an external grid, generators stay as near to zero as their limits allow. */
const closestToZero = (generator: Generator): number =>
  Math.min(Math.max(0, generator.minQMvar ?? -Infinity), generator.maxQMvar ?? Infinity);

/** Generators on one bus share by the size of their reactive range, or equally if any range is unknown. */
function shareReactivePower(group: readonly Generator[], total: number): number[] {
  const ranges = group.map(({ minQMvar, maxQMvar }) => (maxQMvar ?? NaN) - (minQMvar ?? NaN));
  const wholeRange = ranges.reduce((sum, range) => sum + range, 0);
  if (!(wholeRange > 0)) return group.map(() => total / group.length);
  const aboveMinimum = total - group.reduce((sum, { minQMvar }) => sum + (minQMvar ?? 0), 0);
  return group.map(({ minQMvar }, i) => (minQMvar ?? 0) + (aboveMinimum * ranges[i]) / wholeRange);
}

function lineResult(network: Network, model: GridModel, solution: Solution, line: Line): LineResult {
  const flow = branchFlow(model, solution, line.id);
  const current = (bus: BusId, p: number, q: number): number => {
    const node = model.nodeOfBus[bus];
    if (p === 0 && q === 0) return 0;
    return Math.hypot(p, q) / (Math.sqrt(3) * solution.vm[node] * network.buses.get(bus).vnKv);
  };
  const iFromKa = current(line.fromBus, flow.pFrom, flow.qFrom);
  const iToKa = current(line.toBus, flow.pTo, flow.qTo);
  return {
    id: line.id,
    name: line.name,
    pFromMw: flow.pFrom,
    qFromMvar: flow.qFrom,
    pToMw: flow.pTo,
    qToMvar: flow.qTo,
    plMw: flow.pFrom + flow.pTo,
    qlMvar: flow.qFrom + flow.qTo,
    iFromKa,
    iToKa,
    loadingPercent:
      line.maxIKa === undefined ? undefined : (Math.max(iFromKa, iToKa) / (line.maxIKa * line.df * line.parallel)) * 100,
  };
}

/** Power entering a branch at each end, in MW and Mvar. */
function branchFlow(
  { branches, baseMva }: GridModel,
  { vm, va }: Solution,
  k: number,
): { pFrom: number; qFrom: number; pTo: number; qTo: number } {
  const f = branches.from[k];
  const t = branches.to[k];
  if (f < 0) return { pFrom: 0, qFrom: 0, pTo: 0, qTo: 0 };
  const y = branches.y.subarray(8 * k, 8 * k + 8);
  const across = vm[f] * vm[t] * baseMva;
  const cos = across * Math.cos(va[f] - va[t]);
  const sin = across * Math.sin(va[f] - va[t]);
  const squareF = vm[f] * vm[f] * baseMva;
  const squareT = vm[t] * vm[t] * baseMva;
  return {
    pFrom: squareF * y[0] + y[2] * cos + y[3] * sin,
    qFrom: -squareF * y[1] + y[2] * sin - y[3] * cos,
    pTo: squareT * y[6] + y[4] * cos - y[5] * sin,
    qTo: -squareT * y[7] - y[4] * sin - y[5] * cos,
  };
}
