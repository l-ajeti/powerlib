import { expect, test } from "vitest";
import { Network, type PowerFlowResult, runPowerFlow } from "../../src/index.ts";
import { buildGridModel, type GridModel } from "../../src/model/grid-model.ts";
import { solveNewtonRaphson } from "../../src/solver/newton-raphson.ts";
import { atShare, raiseLoad } from "../../src/solver/raise-load.ts";

/** Resistance and reactance in ohm per km, capacitance in nF per km. */
type Kind = { name: string; seed: number; kv: number; longestKm: number; r: number; x: number; c: number };

/**
 * With these seeds, every kind has a feeder in which a plain calculation ends at a solution that no real grid would
 * reach, and in which the sign of the determinant of the whole grid does not show it.
 */
const KINDS: Kind[] = [
  { name: "0.4 kV cables", seed: 11, kv: 0.4, longestKm: 0.3, r: 0.208, x: 0.08, c: 261 },
  { name: "20 kV cables", seed: 128, kv: 20, longestKm: 10, r: 0.206, x: 0.116, c: 250 },
  { name: "20 kV lines", seed: 207, kv: 20, longestKm: 30, r: 0.306, x: 0.35, c: 10 },
  { name: "110 kV lines", seed: 211, kv: 110, longestKm: 80, r: 0.12, x: 0.39, c: 9 },
  { name: "380 kV lines", seed: 290, kv: 380, longestKm: 150, r: 0.015, x: 0.253, c: 14 },
  { name: "380 kV cables", seed: 211, kv: 380, longestKm: 60, r: 0.02, x: 0.13, c: 180 },
];

/** Random numbers from 0 to 1 that are the same in every run. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

/**
 * Up to six lines in a row or in branches, with more load or generation than they can carry. With a second source of random
 * numbers, parts of the loads depend on the voltage.
 */
function randomFeeder({ kv, longestKm, r, x, c }: Kind, random: () => number, forShares?: () => number): Network {
  const between = (low: number, high: number): number => low + random() * (high - low);
  const network = new Network();
  network.addBus({ name: "0", vnKv: kv });
  network.addExternalGrid({ bus: "0", vmPu: between(0.95, 1.1) });
  const mva = kv ** 2 / (longestKm * Math.hypot(r, x));
  const direction = random() < 0.7 ? 1 : -1;
  for (let i = 1; i <= 1 + 6 * random(); i++) {
    const bus = String(i);
    network.addBus({ name: bus, vnKv: kv });
    const fromBus = String(Math.floor(i * random()));
    const lengthKm = longestKm * between(0.1, 1);
    network.addLine({ fromBus, toBus: bus, lengthKm, rOhmPerKm: r, xOhmPerKm: x, cNfPerKm: c });
    const load = network.addLoad({ bus, pMw: 2 * direction * mva * random(), qMvar: mva * between(-0.2, 1) });
    if (forShares) {
      const [constZPPercent, constZQPercent] = [100 * forShares(), 100 * forShares()];
      const [constIPPercent, constIQPercent] = [constZPPercent, constZQPercent].map((z) => (100 - z) * forShares());
      network.loads.update(load, { constZPPercent, constZQPercent, constIPPercent, constIQPercent });
    }
    // The resistance of low-voltage cables is too high to hold a voltage with reactive power alone.
    if (random() < 0.2 && kv > 1) network.addGenerator({ bus, pMw: 0, vmPu: between(0.95, 1.08) });
    if (random() < 0.2) network.addShunt({ bus, qMvar: mva * between(-0.4, 0.2) });
  }
  return network;
}

interface Point {
  share: number;
  vm: Float64Array;
  va: Float64Array;
}

/** How far the voltage at any node is from the one at another point, in per unit. */
const distance = (a: Point, b: Point): number =>
  Math.max(
    ...a.vm.map((vm, i) => {
      const turned = a.va[i] - b.va[i];
      return Math.hypot(vm - b.vm[i] * Math.cos(turned), b.vm[i] * Math.sin(turned));
    }),
  );

/**
 * The points that a real grid passes while its load grows from zero to the most it can carry. The steps are too small
 * for the voltages to jump to another solution.
 */
function growLoad(model: GridModel): Point[] {
  const unloaded = raiseLoad(atShare(model, 0, { vm: model.vmStart, va: model.vaStart }), 1e-8, 15)[0].solution;
  if (unloaded.status !== "converged") return [];
  const path: Point[] = [{ share: 0, vm: unloaded.vm, va: unloaded.va }];
  for (let step = 1 / 32; step > 1e-7 && path.at(-1)!.share < 1; ) {
    const last = path.at(-1)!;
    const share = Math.min(1, last.share + step);
    const { status, vm, va } = solveNewtonRaphson(atShare(model, share, last), 1e-8, 20);
    const next = { share, vm, va };
    if (status === "converged" && distance(next, last) < 0.04) path.push(next);
    else step /= 2;
  }
  return path;
}

const VARIANTS = KINDS.flatMap((kind) => [
  { ...kind, loads: "constant power", dependOnVoltage: false, least: 70 },
  { ...kind, loads: "power that depends on the voltage", dependOnVoltage: true, least: 10 },
]);

test.each(VARIANTS)("the voltages in random feeders with $name and $loads are the ones that a real grid reaches", (kind) => {
  const random = randomNumbers(kind.seed);
  const forShares = kind.dependOnVoltage ? randomNumbers(kind.seed + 1) : undefined;
  let checked = 0;
  for (let number = 1; number <= 100; number++) {
    const network = randomFeeder(kind, random, forShares);
    const solveAt = (share: number): PowerFlowResult => {
      for (const { id } of network.loads) network.loads.update(id, { scaling: share });
      return runPowerFlow(network, { checks: false });
    };
    const model = buildGridModel(network);
    let path = growLoad(model);
    // Loads that depend on the voltage can pull a grid down so far that nothing runs any more. powerlib may give up there.
    const tooLow = forShares ? path.findIndex(({ vm }) => vm.some((value) => value < 0.5)) : -1;
    if (tooLow >= 0) path = path.slice(0, tooLow);
    const highest = path.at(-1)?.share ?? 0;
    if (highest === 0) continue;

    for (const part of [0.5, 0.9, 0.98]) {
      const point = path.filter(({ share }) => share <= part * highest).at(-1)!;
      const result = solveAt(point.share);
      if (!result.converged) throw new Error(`feeder ${number} at ${part} of the highest load: ${result.reason}`);
      const found: Point = { ...point, vm: new Float64Array(model.nodeCount), va: new Float64Array(model.nodeCount) };
      for (const { id, vmPu, vaDegree } of result.buses) {
        found.vm[model.nodeOfBus[id]] = vmPu;
        found.va[model.nodeOfBus[id]] = (vaDegree * Math.PI) / 180;
      }
      expect(distance(found, point), `feeder ${number} at ${part} of the highest load`).toBeLessThan(1e-5);
    }
    if (highest === 1 || tooLow >= 0) continue;
    const beyond = solveAt(1.05 * highest);
    if (beyond.converged) throw new Error(`feeder ${number} should have no solution above its highest load`);
    expect(Math.abs((1.05 * beyond.carriesPercent) / 100 - 1), `feeder ${number}`).toBeLessThan(0.03);
    checked++;
  }
  expect(checked).toBeGreaterThan(kind.least);
});
