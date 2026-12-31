import { type GridModel, knownP, knownQ, SLACK } from "../model/grid-model.ts";
import { allLoads, atVoltage, type Consumer, drawnParts } from "../model/loads.ts";
import { mvarAt } from "../model/q-curve.ts";
import { firstPairOf, PAIRS } from "../model/three-windings.ts";
import type {
  BusId, ExternalGrid, Generator, Line, ThreeWindingTransformer, Transformer,
} from "../network/equipment.ts";
import { lookupIn } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { Solution } from "../solver/newton-raphson.ts";
import type { LimitedSolution } from "../solver/reactive-limits.ts";
import type {
  BusResult, EngineResult, ExternalGridResult, GeneratorResult, LineResult, LoadResult, ShuntResult, StaticGeneratorResult,
  ThreeWindingTransformerResult, TransformerResult,
} from "./result-types.ts";

/** Turns the solved node voltages back into results for each piece of equipment. */
export function buildResult(network: Network, model: GridModel, solution: LimitedSolution): EngineResult {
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
  let unsuppliedLoadMw = 0;
  let shuntMw = 0;
  let generationMw = 0;
  const supply = (bus: BusId, pMw: number, qMvar: number): void => {
    draw(bus, -pMw, -qMvar);
    generationMw += pMw;
  };

  const drawnBy = (load: Consumer): { pMw: number; qMvar: number } => {
    if (!isActive(load)) return { pMw: 0, qMvar: 0 };
    const { p, q } = drawnParts(load);
    const vmPu = vm[nodeOfBus[load.bus]];
    return { pMw: atVoltage(p, vmPu), qMvar: atVoltage(q, vmPu) };
  };
  for (const load of allLoads(network)) {
    const { pMw, qMvar } = drawnBy(load);
    draw(load.bus, pMw, qMvar);
    loadMw += pMw;
    if (load.inService && !isActive(load)) unsuppliedLoadMw += load.pMw * load.scaling;
  }
  const loads = Array.from(network.loads, (load): LoadResult => ({ id: load.id, name: load.name, ...drawnBy(load) }));
  const staticGenerators = Array.from(network.staticGenerators, (source): StaticGeneratorResult => {
    const { id, name, bus } = source;
    if (!isActive(source)) return { id, name, pMw: 0, qMvar: 0 };
    const [pMw, qMvar] = [source.pMw * source.scaling, mvarAt(source, vm[nodeOfBus[bus]])];
    supply(bus, pMw, qMvar);
    return { id, name, pMw, qMvar };
  });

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
  const missingP = (node: number): number => (solution.p[node] - knownP(model, node, vm[node])) * baseMva;
  const missingQ = (node: number): number => (solution.q[node] - knownQ(model, node, vm[node])) * baseMva;

  const generatorsAt = groupByNode([...network.generators].filter(({ slack }) => !slack), nodeOfBus);
  const generatorQ = new Map<number, number>();
  const suppliedQ = new Map<number, number>();
  for (const [node, group] of generatorsAt) {
    const limit = LIMITS[solution.limit[node]];
    let shares = shareReactivePower(group, missingQ(node));
    if (limit !== undefined) shares = group.map((generator) => generator[limit]!);
    // An external grid at the same bus takes over what is beyond their limits.
    else if (model.type[node] === SLACK) shares = shares.map((share, i) => withinLimits(group[i], share));
    group.forEach((generator, i) => generatorQ.set(generator.id, shares[i]));
    suppliedQ.set(node, sum(shares));
  }
  const slackGenerators = [...network.generators].filter(({ slack }) => slack);
  const coveringAt = groupByNode([...network.externalGrids, ...slackGenerators], nodeOfBus);
  /** What an external grid or slack generator supplies: an equal share of what nothing else at its node covers. */
  const coveredBy = (item: ExternalGrid | Generator): { pMw: number; qMvar: number } => {
    if (!isActive(item)) return { pMw: 0, qMvar: 0 };
    const node = nodeOfBus[item.bus];
    const sharedBy = coveringAt.get(node)!.length;
    return { pMw: missingP(node) / sharedBy, qMvar: (missingQ(node) - (suppliedQ.get(node) ?? 0)) / sharedBy };
  };
  const generators = Array.from(network.generators, (generator): GeneratorResult => {
    const { id, name, bus, slack, scaling } = generator;
    const fixed = { pMw: isActive(generator) ? generator.pMw * scaling : 0, qMvar: generatorQ.get(id) ?? 0 };
    const { pMw, qMvar } = slack ? coveredBy(generator) : fixed;
    supply(bus, pMw, qMvar);
    return { id, name, pMw, qMvar, limitedBy: isActive(generator) ? LIMITS[solution.limit[nodeOfBus[bus]]] : undefined };
  });
  const externalGrids = Array.from(network.externalGrids, (grid): ExternalGridResult => {
    const { pMw, qMvar } = coveredBy(grid);
    supply(grid.bus, pMw, qMvar);
    return { id: grid.id, name: grid.name, pMw, qMvar };
  });

  const lines = Array.from(network.lines, (line) => lineResult(network, model, solution, line));
  const transformers = Array.from(network.transformers, (item) => transformerResult(network, model, solution, item));
  const threeWindingTransformers = Array.from(network.threeWindingTransformers, (item) => {
    return threeWindingResult(network, model, solution, item);
  });
  const lossesMw = sum([...lines, ...transformers, ...threeWindingTransformers].map(({ plMw }) => plMw));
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
    transformers,
    threeWindingTransformers,
    externalGrids,
    generators,
    staticGenerators,
    loads,
    shunts,
    totals: { generationMw, loadMw, unsuppliedLoadMw, shuntMw, lossesMw },
    bus: lookupIn("bus", buses),
    line: lookupIn("line", lines),
    transformer: lookupIn("transformer", transformers),
    threeWindingTransformer: lookupIn("three-winding transformer", threeWindingTransformers),
    externalGrid: lookupIn("external grid", externalGrids),
    generator: lookupIn("generator", generators),
    staticGenerator: lookupIn("static generator", staticGenerators),
    load: lookupIn("load", loads),
    shunt: lookupIn("shunt", shunts),
  };
}

/** What the solver writes at a node whose generators run at a limit. */
const LIMITS: Record<number, "minQMvar" | "maxQMvar" | undefined> = { [-1]: "minQMvar", 1: "maxQMvar" };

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

const withinLimits = ({ minQMvar = -Infinity, maxQMvar = Infinity }: Generator, qMvar: number): number =>
  Math.min(Math.max(qMvar, minQMvar), maxQMvar);

/** pandapower counts a missing limit as this many Mvar. */
const NO_LIMIT = 1e9;

/** Generators on one bus share by the size of their reactive range. One without limits therefore takes nearly all. */
function shareReactivePower(group: readonly Generator[], total: number): number[] {
  const middle = group.map(({ minQMvar = -NO_LIMIT, maxQMvar = NO_LIMIT }) => (minQMvar + maxQMvar) / 2);
  const reach = group.map(({ minQMvar = -NO_LIMIT, maxQMvar = NO_LIMIT }) => (maxQMvar - minQMvar) / 2);
  const wholeReach = sum(reach);
  if (group.length === 1 || wholeReach === 0) return group.map(() => total / group.length);
  const aboveMiddle = total - sum(middle);
  return group.map((_, i) => middle[i] + (aboveMiddle * reach[i]) / wholeReach);
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function lineResult(network: Network, model: GridModel, solution: Solution, line: Line): LineResult {
  const flow = branchFlow(model, solution, line.id);
  const iFromKa = currentAt(network, model, solution, line.fromBus, flow.pFrom, flow.qFrom);
  const iToKa = currentAt(network, model, solution, line.toBus, flow.pTo, flow.qTo);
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

function transformerResult(
  network: Network,
  model: GridModel,
  solution: Solution,
  transformer: Transformer,
): TransformerResult {
  const { id, name, hvBus, lvBus, snMva, vnHvKv, vnLvKv, df, parallel } = transformer;
  const flow = branchFlow(model, solution, network.lines.size + id);
  const iHvKa = currentAt(network, model, solution, hvBus, flow.pFrom, flow.qFrom);
  const iLvKa = currentAt(network, model, solution, lvBus, flow.pTo, flow.qTo);
  // Power at rated voltage, so this compares the current with the rated current.
  const throughputMva = Math.sqrt(3) * Math.max(iHvKa * vnHvKv, iLvKa * vnLvKv);
  return {
    id,
    name,
    pHvMw: flow.pFrom,
    qHvMvar: flow.qFrom,
    pLvMw: flow.pTo,
    qLvMvar: flow.qTo,
    plMw: flow.pFrom + flow.pTo,
    qlMvar: flow.qFrom + flow.qTo,
    iHvKa,
    iLvKa,
    loadingPercent: (throughputMva / (snMva * df * parallel)) * 100,
    tapPos: transformer.tapPos,
  };
}

function threeWindingResult(
  network: Network,
  model: GridModel,
  solution: Solution,
  transformer: ThreeWindingTransformer,
): ThreeWindingTransformerResult {
  const { id, name, hvBus, mvBus, lvBus, snHvMva, snMvMva, snLvMva, vnHvKv, vnMvKv, vnLvKv } = transformer;
  const p = [0, 0, 0];
  const q = [0, 0, 0];
  PAIRS.forEach(([a, b], k) => {
    const flow = branchFlow(model, solution, firstPairOf(network, transformer) + k);
    p[a] += flow.pFrom;
    q[a] += flow.qFrom;
    p[b] += flow.pTo;
    q[b] += flow.qTo;
  });
  const i = [hvBus, mvBus, lvBus].map((bus, side) => currentAt(network, model, solution, bus, p[side], q[side]));
  const ratedKa = [snHvMva / vnHvKv, snMvMva / vnMvKv, snLvMva / vnLvKv].map((ratio) => ratio / Math.sqrt(3));
  const loading = i.map((ka, side) => (ka / ratedKa[side]) * 100);
  return {
    id,
    name,
    pHvMw: p[0],
    qHvMvar: q[0],
    pMvMw: p[1],
    qMvMvar: q[1],
    pLvMw: p[2],
    qLvMvar: q[2],
    plMw: sum(p),
    qlMvar: sum(q),
    iHvKa: i[0],
    iMvKa: i[1],
    iLvKa: i[2],
    loadingHvPercent: loading[0],
    loadingMvPercent: loading[1],
    loadingLvPercent: loading[2],
    loadingPercent: Math.max(...loading),
    tapPos: transformer.tapPos,
  };
}

function currentAt(network: Network, model: GridModel, solution: Solution, bus: BusId, p: number, q: number): number {
  if (p === 0 && q === 0) return 0;
  const kv = solution.vm[model.nodeOfBus[bus]] * network.buses.get(bus).vnKv;
  return Math.hypot(p, q) / (Math.sqrt(3) * kv);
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
