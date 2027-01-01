import { assumedForPhases } from "../checks/check-phases.ts";
import { batteriesAsLoads } from "../model/batteries.ts";
import { type GridModel, knownP, knownQ, nodesOf, type Placed, SLACK } from "../model/grid-model.ts";
import { allLoads, atVoltage, type Consumer, drawnParts } from "../model/loads.ts";
import { neutralShare } from "../model/neutral.ts";
import { mvarAt } from "../model/q-curve.ts";
import { firstPairOf } from "../model/three-windings.ts";
import type { BusId, ExternalGrid, Generator, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import { lookupIn } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import type { LimitedSolution } from "../solver/reactive-limits.ts";
import { isPhaseModel } from "./phase-flows.ts";
import { byPhase, type Flow, readSolution } from "./read-solution.ts";
import type {
  BatteryResult, BusResult, EngineResult, ExternalGridResult, GeneratorResult, LineResult, LoadResult, Phases,
  ShuntResult, StaticGeneratorResult, ThreeWindingTransformerResult, TransformerResult,
} from "./result-types.ts";

/** Turns the solved node voltages back into results for each piece of equipment. */
export function buildResult(network: Network, model: GridModel, solution: LimitedSolution): EngineResult {
  const { baseMva, nodeOfBus } = model;
  const { vm } = solution;
  const { voltageAt, flowsInto } = readSolution(network, model, solution);
  /**
   * The mean over the phases that something is on. Everything about a node counts as if the other phases were the same, so a
   * power on all three is the mean of what the nodes say.
   */
  const overPhases = (item: Placed, valueAt: (node: number) => number): number =>
    isPhaseModel(model) ? meanOf(nodesOf(model, item).map(valueAt)) : valueAt(nodeOfBus[item.bus]);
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
    return {
      pMw: overPhases(load, (node) => atVoltage(p, vm[node])), qMvar: overPhases(load, (node) => atVoltage(q, vm[node])),
    };
  };
  for (const load of allLoads(network)) {
    const { pMw, qMvar } = drawnBy(load);
    draw(load.bus, pMw, qMvar);
    loadMw += pMw;
    if (load.inService && !isActive(load)) unsuppliedLoadMw += load.pMw * load.scaling;
  }
  const loads = Array.from(network.loads, (load): LoadResult => ({ id: load.id, name: load.name, ...drawnBy(load) }));
  const batteries = batteriesAsLoads(network).map((battery): BatteryResult => {
    const { pMw, qMvar } = drawnBy(battery);
    draw(battery.bus, pMw, qMvar);
    return { id: battery.id, name: battery.name, pMw, qMvar };
  });
  const staticGenerators = Array.from(network.staticGenerators, (source): StaticGeneratorResult => {
    const { id, name, bus } = source;
    if (!isActive(source)) return { id, name, pMw: 0, qMvar: 0 };
    const [pMw, qMvar] = [source.pMw * source.scaling, overPhases(source, (node) => mvarAt(source, vm[node]))];
    supply(bus, pMw, qMvar);
    return { id, name, pMw, qMvar };
  });

  const shunts: ShuntResult[] = [];
  for (const shunt of network.shunts) {
    let factor = 0;
    if (isActive(shunt)) {
      const busKv = network.buses.get(shunt.bus).vnKv;
      const { vmPu, unbalancePercent = 0 } = voltageAt(shunt.bus);
      factor = shunt.step * ((vmPu * busKv) / (shunt.vnKv ?? busKv)) ** 2 * (1 + (unbalancePercent / 100) ** 2);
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
  /** What each of these generators at a node supplies. */
  const reactiveShares = (group: readonly Generator[], node: number): number[] => {
    const limit = LIMITS[solution.limit[node]];
    if (limit !== undefined) return group.map((generator) => generator[limit]!);
    const shares = shareReactivePower(group, missingQ(node));
    // An external grid at the same bus takes over what is beyond their limits.
    return model.type[node] === SLACK ? shares.map((share, i) => withinLimits(group[i], share)) : shares;
  };
  for (const [node, group] of generatorsAt) {
    const onPhases = nodesOf(model, group[0]).map((each) => reactiveShares(group, each));
    const shares = group.map((_, i) => meanOf(onPhases.map((each) => each[i])));
    group.forEach((generator, i) => generatorQ.set(generator.id, shares[i]));
    suppliedQ.set(node, sum(shares));
  }
  const limitOf = (generator: Generator): GeneratorResult["limitedBy"] => {
    const limits = isActive(generator) ? nodesOf(model, generator).map((node) => solution.limit[node]) : [];
    return LIMITS[limits.find((limit) => limit !== 0) ?? 0];
  };
  const slackGenerators = [...network.generators].filter(({ slack }) => slack);
  const coveringAt = groupByNode([...network.externalGrids, ...slackGenerators], nodeOfBus);
  /** What an external grid or slack generator supplies: an equal share of what nothing else at its node covers. */
  const coveredBy = (item: ExternalGrid | Generator): { pMw: number; qMvar: number } => {
    if (!isActive(item)) return { pMw: 0, qMvar: 0 };
    const node = nodeOfBus[item.bus];
    const sharedBy = coveringAt.get(node)!.length;
    return {
      pMw: overPhases(item, missingP) / sharedBy, qMvar: (overPhases(item, missingQ) - (suppliedQ.get(node) ?? 0)) / sharedBy,
    };
  };
  const generators = Array.from(network.generators, (generator): GeneratorResult => {
    const { id, name, bus, slack, scaling } = generator;
    const fixed = { pMw: isActive(generator) ? generator.pMw * scaling : 0, qMvar: generatorQ.get(id) ?? 0 };
    const { pMw, qMvar } = slack ? coveredBy(generator) : fixed;
    supply(bus, pMw, qMvar);
    return { id, name, pMw, qMvar, limitedBy: limitOf(generator) };
  });
  const externalGrids = Array.from(network.externalGrids, (grid): ExternalGridResult => {
    const { pMw, qMvar } = coveredBy(grid);
    supply(grid.bus, pMw, qMvar);
    return { id: grid.id, name: grid.name, pMw, qMvar };
  });

  const lines = Array.from(network.lines, (line) => lineResult(line, flowsInto(line.id, [line.fromBus, line.toBus])));
  const transformers = Array.from(network.transformers, (item) => {
    return transformerResult(item, flowsInto(network.lines.size + item.id, [item.hvBus, item.lvBus]));
  });
  const threeWindingTransformers = Array.from(network.threeWindingTransformers, (item) => {
    return threeWindingResult(item, flowsInto(firstPairOf(network, item), [item.hvBus, item.mvBus, item.lvBus]));
  });
  const lossesMw = sum([...lines, ...transformers, ...threeWindingTransformers].map(({ plMw }) => plMw));
  const withoutVoltage = { vmPu: 0, vaDegree: 0 };
  const phasesWithoutVoltage = { ...withoutVoltage, phases: byPhase(() => withoutVoltage), unbalancePercent: 0 };
  const buses = Array.from(network.buses, ({ id, name }): BusResult => {
    const energised = nodeOfBus[id] >= 0;
    const voltage = energised ? voltageAt(id) : isPhaseModel(model) ? phasesWithoutVoltage : withoutVoltage;
    return { id, name, energised, ...voltage, pMw: drawnP[id], qMvar: drawnQ[id] };
  });

  const hasBatteries = batteries.length > 0;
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
    ...(hasBatteries ? { batteries } : {}),
    totals: {
      generationMw, loadMw, unsuppliedLoadMw, ...(hasBatteries ? { batteriesMw: sum(batteries.map(({ pMw }) => pMw)) } : {}),
      shuntMw, lossesMw,
    },
    ...(isPhaseModel(model) ? { assumptions: assumedForPhases(network, model) } : {}),
    bus: lookupIn("bus", buses),
    line: lookupIn("line", lines),
    transformer: lookupIn("transformer", transformers),
    threeWindingTransformer: lookupIn("three-winding transformer", threeWindingTransformers),
    externalGrid: lookupIn("external grid", externalGrids),
    generator: lookupIn("generator", generators),
    staticGenerator: lookupIn("static generator", staticGenerators),
    load: lookupIn("load", loads),
    shunt: lookupIn("shunt", shunts),
    battery: lookupIn("battery", batteries),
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
const meanOf = (values: readonly number[]): number => (values.length === 1 ? values[0] : sum(values) / values.length);

function lineResult(line: Line, flows: readonly Flow[]): LineResult {
  const { id, name, maxIKa, df, parallel } = line;
  const [from, to] = flows;
  const neutralKa = Math.max(from.onPhases?.neutralKa ?? 0, to.onPhases?.neutralKa ?? 0);
  const loadingAt = (ka: number): number | undefined => (maxIKa === undefined ? undefined : (ka / (maxIKa * df * parallel)) * 100);
  const result = {
    id, name, pFromMw: from.pMw, qFromMvar: from.qMvar, pToMw: to.pMw, qToMvar: to.qMvar, plMw: from.pMw + to.pMw,
    qlMvar: from.qMvar + to.qMvar, iFromKa: from.ka, iToKa: to.ka,
    loadingPercent: loadingAt(Math.max(from.ka, to.ka, neutralKa / neutralShare(line))),
  };
  if (from.onPhases === undefined) return result;
  const phases = onEachPhase(flows, ([one, other]) => ({
    pFromMw: one.pMw, qFromMvar: one.qMvar, pToMw: other.pMw, qToMvar: other.qMvar, iFromKa: one.ka, iToKa: other.ka,
    loadingPercent: loadingAt(Math.max(one.ka, other.ka)),
  }));
  return { ...result, phases, neutralKa };
}

function transformerResult(transformer: Transformer, flows: readonly Flow[]): TransformerResult {
  const { id, name, snMva, vnHvKv, vnLvKv, df, parallel, tapPos } = transformer;
  const [hv, lv] = flows;
  // Power at rated voltage, so this compares the current with the rated current.
  const loadingAt = (hvKa: number, lvKa: number): number =>
    ((Math.sqrt(3) * Math.max(hvKa * vnHvKv, lvKa * vnLvKv)) / (snMva * df * parallel)) * 100;
  const result = {
    id, name, pHvMw: hv.pMw, qHvMvar: hv.qMvar, pLvMw: lv.pMw, qLvMvar: lv.qMvar, plMw: hv.pMw + lv.pMw,
    qlMvar: hv.qMvar + lv.qMvar, iHvKa: hv.ka, iLvKa: lv.ka, loadingPercent: loadingAt(hv.ka, lv.ka), tapPos,
  };
  if (hv.onPhases === undefined) return result;
  const phases = onEachPhase(flows, ([one, other]) => ({
    pHvMw: one.pMw, qHvMvar: one.qMvar, pLvMw: other.pMw, qLvMvar: other.qMvar, iHvKa: one.ka, iLvKa: other.ka,
    loadingPercent: loadingAt(one.ka, other.ka),
  }));
  return { ...result, phases };
}

function threeWindingResult(transformer: ThreeWindingTransformer, flows: readonly Flow[]): ThreeWindingTransformerResult {
  const { id, name, snHvMva, snMvMva, snLvMva, vnHvKv, vnMvKv, vnLvKv, tapPos } = transformer;
  const ratedKa = [snHvMva / vnHvKv, snMvMva / vnMvKv, snLvMva / vnLvKv].map((ratio) => ratio / Math.sqrt(3));
  const windings = ([hv, mv, lv]: readonly Values[]) => {
    const loading = [hv, mv, lv].map(({ ka }, side) => (ka / ratedKa[side]) * 100);
    return {
      powers: { pHvMw: hv.pMw, qHvMvar: hv.qMvar, pMvMw: mv.pMw, qMvMvar: mv.qMvar, pLvMw: lv.pMw, qLvMvar: lv.qMvar },
      currents: {
        iHvKa: hv.ka, iMvKa: mv.ka, iLvKa: lv.ka,
        loadingHvPercent: loading[0], loadingMvPercent: loading[1], loadingLvPercent: loading[2],
        loadingPercent: Math.max(...loading),
      },
    };
  };
  const { powers, currents } = windings(flows);
  const losses = { plMw: sum(flows.map(({ pMw }) => pMw)), qlMvar: sum(flows.map(({ qMvar }) => qMvar)) };
  const result = { id, name, ...powers, ...losses, ...currents, tapPos };
  if (flows[0].onPhases === undefined) return result;
  const phases = onEachPhase(flows, (values) => {
    const each = windings(values);
    return { ...each.powers, ...each.currents };
  });
  return { ...result, phases };
}

type Values = Pick<Flow, "pMw" | "qMvar" | "ka">;

/** What follows for each phase from its values at all ends. */
const onEachPhase = <T>(flows: readonly Flow[], valuesFor: (ends: readonly Values[]) => T): Phases<T> =>
  byPhase((k) => valuesFor(flows.map(({ onPhases }) => onPhases!.each[k])));
