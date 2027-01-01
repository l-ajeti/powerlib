import { describe, expect, test } from "vitest";
import {
  type BusId, type ConvergedPowerFlow, type Load, type LoadInput, Network, type Phase, runPowerFlow, type StaticGeneratorInput,
} from "../../src/index.ts";
import { buildNetwork, type GridFile } from "../reference/grid-file.ts";
import { converged } from "../reference/over-time.ts";
import { read } from "../reference/short-circuit-data.ts";

const PHASES = ["L1", "L2", "L3"] as const;
const grids = [...read<GridFile[]>("single-phase.json"), ...read<GridFile[]>("random-single-phase.json")];
const solve = (network: Network): ConvergedPowerFlow => converged(runPowerFlow(network, { toleranceMva: 1e-11, checks: false }));
const highest = (values: readonly number[]): number => Math.max(...values.map(Math.abs));

/** The same grid with other loads and static generators in place of those on a single phase. */
function withOthers(network: Network, others: <T extends LoadInput | StaticGeneratorInput>(item: T) => T[]): Network {
  const { loads = [], staticGenerators = [], ...grid } = network.toJSON();
  const replace = <T extends LoadInput | StaticGeneratorInput>(list: readonly T[]): T[] =>
    list.flatMap((item) => (item.phase === undefined ? [item] : others(item)));
  return Network.fromJSON({ ...grid, loads: replace(loads), staticGenerators: replace(staticGenerators) });
}

/** What a load draws on one of its phases, and 0 on the others. */
function drawn(load: Load, phase: Phase, vmPu: number): [pMw: number, qMvar: number] {
  if (load.phase !== undefined && load.phase !== phase) return [0, 0];
  const at = (power: number, z: number, i: number): number =>
    (load.scaling * power * (1 - (z + i) / 100 + (i / 100) * vmPu + (z / 100) * vmPu ** 2)) / (load.phase === undefined ? 3 : 1);
  return [at(load.pMw, load.constZPPercent, load.constIPPercent), at(load.qMvar, load.constZQPercent, load.constIQPercent)];
}

describe.each(grids)("$name", (grid) => {
  const { network } = buildNetwork(grid);
  const result = solve(network);

  test("the power of each phase balances at every bus", () => {
    // Buses that closed switches join have one balance together.
    const group = Array.from(network.buses, ({ id }): number => id);
    for (const { bus, toBus, closed } of network.switches) {
      if (!closed || toBus === undefined) continue;
      const [kept, replaced] = [group[bus], group[toBus]];
      group.forEach((member, id) => (group[id] = member === replaced ? kept : member));
    }
    // Nothing says what each phase gets from a source, or what a shunt takes from it.
    const isLeftOut = new Set([...network.externalGrids, ...network.shunts].map(({ bus }) => group[bus]));
    const sums = group.map(() => [0, 0, 0, 0, 0, 0]);
    const add = (bus: BusId, k: number, pMw: number, qMvar: number): void => {
      sums[group[bus]][k] += pMw;
      sums[group[bus]][k + 3] += qMvar;
    };
    PHASES.forEach((phase, k) => {
      for (const { id, fromBus, toBus } of network.lines) {
        const flow = result.line(id).phases![phase];
        add(fromBus, k, flow.pFromMw, flow.qFromMvar);
        add(toBus, k, flow.pToMw, flow.qToMvar);
      }
      for (const { id, hvBus, lvBus } of network.transformers) {
        const flow = result.transformer(id).phases![phase];
        add(hvBus, k, flow.pHvMw, flow.qHvMvar);
        add(lvBus, k, flow.pLvMw, flow.qLvMvar);
      }
      for (const { id, hvBus, mvBus, lvBus } of network.threeWindingTransformers) {
        const flow = result.threeWindingTransformer(id).phases![phase];
        add(hvBus, k, flow.pHvMw, flow.qHvMvar);
        add(mvBus, k, flow.pMvMw, flow.qMvMvar);
        add(lvBus, k, flow.pLvMw, flow.qLvMvar);
      }
      for (const load of network.loads) {
        const { energised, phases } = result.bus(load.bus);
        if (load.inService && energised) add(load.bus, k, ...drawn(load, phase, phases![phase].vmPu));
      }
      for (const { id, bus, phase: own } of network.staticGenerators) {
        const { pMw, qMvar } = result.staticGenerator(id);
        if (own === undefined || own === phase) add(bus, k, -pMw / (own === undefined ? 3 : 1), -qMvar / (own === undefined ? 3 : 1));
      }
    });
    const rest = sums.filter((_, bus) => group[bus] === bus && !isLeftOut.has(bus));
    expect(highest(rest.flat())).toBeLessThan(1e-9);
  });

  test("the phases add up, and so does everything in the grid", () => {
    const sum = (phases: Record<Phase, object>, field: string): number =>
      PHASES.reduce((total, phase) => total + (phases[phase] as Record<string, number>)[field], 0);
    const off = [
      ...result.lines.flatMap((line) => [sum(line.phases!, "pFromMw") - line.pFromMw, sum(line.phases!, "qToMvar") - line.qToMvar]),
      ...result.transformers.flatMap((item) => [sum(item.phases!, "pHvMw") - item.pHvMw, sum(item.phases!, "qLvMvar") - item.qLvMvar]),
      ...result.threeWindingTransformers.flatMap((item) => [sum(item.phases!, "pMvMw") - item.pMvMw, sum(item.phases!, "qLvMvar") - item.qLvMvar]),
      ...[...network.loads].map((load) => {
        const { energised, phases } = result.bus(load.bus);
        const each = PHASES.map((phase) => (load.inService && energised ? drawn(load, phase, phases![phase].vmPu)[0] : 0));
        return result.load(load.id).pMw - each[0] - each[1] - each[2];
      }),
    ];
    expect(highest(off)).toBeLessThan(1e-12);
    const { generationMw, loadMw, shuntMw, lossesMw } = result.totals;
    expect(Math.abs(generationMw - loadMw - shuntMw - lossesMw)).toBeLessThan(1e-9);
  });

  test("everything moves along if each phase takes the place of the next one", () => {
    const next = { L1: "L2", L2: "L3", L3: "L1" } as const;
    const turned = solve(withOthers(network, (item) => [{ ...item, phase: next[item.phase as Phase] }]));
    for (const phase of PHASES) {
      const off = result.buses.map(({ phases }, i) => turned.buses[i].phases![next[phase]].vmPu - phases![phase].vmPu);
      const currents = result.lines.map(({ phases }, i) => turned.lines[i].phases![next[phase]].iFromKa - phases![phase].iFromKa);
      expect(highest([...off, ...currents])).toBeLessThan(1e-9);
      // Each phase lags a third of a turn behind the one before.
      const angles = result.buses.filter(({ energised }) => energised).map(({ id, phases }) =>
        Math.cos(((turned.bus(id).phases![next[phase]].vaDegree - phases![phase].vaDegree + 120) * Math.PI) / 180) - 1);
      expect(highest(angles)).toBeLessThan(1e-12);
    }
  });

  test("a third on each phase is the same as no phase", () => {
    const thirds = solve(withOthers(network, (item) =>
      PHASES.map((phase) => ({ ...item, name: undefined, pMw: item.pMw! / 3, qMvar: (item.qMvar ?? 0) / 3, phase }))));
    const even = solve(withOthers(network, (item) => [{ ...item, phase: undefined }]));
    expect(even.buses[0].phases).toBeUndefined();
    const numbersIn = ({ buses, lines, transformers, threeWindingTransformers, totals, externalGrids }: ConvergedPowerFlow): number[] =>
      [...buses, ...lines, ...transformers, ...threeWindingTransformers, ...externalGrids, totals].flatMap((item) => {
        const { phases, unbalancePercent, neutralKa, name, ...usual } = item as unknown as Record<string, number>;
        return Object.values(usual).filter((value) => typeof value === "number");
      });
    const [found, wanted] = [numbersIn(thirds), numbersIn(even)];
    expect(found.length).toBe(wanted.length);
    expect(highest(found.map((value, i) => value - wanted[i]))).toBeLessThan(1e-7);
    expect(highest([...thirds.buses.map((bus) => bus.unbalancePercent!), ...thirds.lines.map((line) => line.neutralKa!)])).toBeLessThan(1e-8);
  });
});
