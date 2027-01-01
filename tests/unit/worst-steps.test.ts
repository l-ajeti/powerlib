import { expect, test } from "vitest";
import { Network, type Phase } from "../../src/index.ts";
import { PHASES } from "../../src/model/phases.ts";
import { repeatedGrid } from "../../src/moments.ts";
import { emptyMoment } from "../../src/results/collect-over-time.ts";
import { watchPhases } from "../../src/results/measure-moment.ts";
import type { PhaseModel } from "../../src/results/phase-flows.ts";
import { badness, KINDS, worstFinder } from "../../src/results/worst-values.ts";
import { type PowerOnPhases, type ValuesOverTime, worstStepsFinder } from "../../src/worst-steps.ts";
import { randomNumbers } from "./random-numbers.ts";

const HOMES = 12;
/** The first home is on all three phases. Of all after these, nobody knows the phase. */
const KNOWN = [undefined, "L2", "L3"] as const;
const STEPS = 1000;

/** Two streets behind a transformer. Its taps start away from where the rated voltages apply. */
function twoStreets(): Network {
  const network = new Network();
  for (const [name, vnKv] of [["Station", 20], ["Village", 0.4]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "Station", sScMaxMva: 500 });
  network.addTransformer({
    name: "T1", hvBus: "Station", lvBus: "Village", snMva: 0.16, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 4, vkrPercent: 1.4, shiftDegree: 150,
    vectorGroup: "Dyn5", tapSide: "hv", tapPos: 3, tapMin: -6, tapMax: 6, tapStepPercent: 0.01, controlSide: "lv", vmLowerPu: 0.9, vmUpperPu: 1.1,
  });
  for (let i = 0; i < HOMES; i++) {
    network.addBus({ name: `House ${i}`, vnKv: 0.4 });
    network.addLine({
      name: `Cable ${i}`, fromBus: i < 2 ? "Village" : `House ${i - 2}`, toBus: `House ${i}`, lengthKm: 0.05, rOhmPerKm: 0.2, xOhmPerKm: 0.08,
      cNfPerKm: 0, r0OhmPerKm: 0.8, x0OhmPerKm: 0.3, maxIKa: 0.1 + 0.01 * i,
    });
    network.addLoad({ name: `Home ${i}`, bus: `House ${i}`, pMw: 0, phase: i < KNOWN.length ? KNOWN[i] : "unknown" });
  }
  return network;
}

test("with little power, the estimates for the worst steps are as good as a calculation of every step", () => {
  const network = twoStreets();
  const random = randomNumbers(11);
  // Values above 0 draw power, and those below 0 feed in, as batteries do.
  const values = Array.from({ length: STEPS }, () => Float64Array.from({ length: HOMES }, () => 2 * random() - 1));
  const positions = values.map(() => [Math.floor(7 * random())]);
  const over: ValuesOverTime = { steps: Int32Array.from(values.keys()), valuesAt: (step) => values[step], positionsAt: (step) => positions[step] };
  const powers = [...network.loads].map((item, i): PowerOnPhases => ({
    list: "loads", item, column: i, reactiveColumn: (i + 1) % HOMES, size: "pMw", mwPerValue: 5e-5, mvarPerValue: 2e-5, mvarAlways: 0,
    number: i < KNOWN.length ? undefined : i - KNOWN.length,
  }));
  const grid = repeatedGrid(network, { toleranceMva: 1e-13 });
  const worstSteps = worstStepsFinder(grid, network, powers, over)!;
  const [measure, moment, findWorst] = [watchPhases(grid.model as PhaseModel, grid.solver, network), emptyMoment(network), worstFinder(network)];

  for (let draw = 0; draw < 5; draw++) {
    const phases = Array.from({ length: HOMES - KNOWN.length }, (): Phase | undefined => (random() < 0.2 ? undefined : PHASES[Math.floor(3 * random())]));
    const estimated = worstSteps(phases);
    grid.follow(powers.map((power) => (power.number === undefined ? power : { ...power, item: { ...power.item, phase: phases[power.number] } as typeof power.item })));
    const exact = values.map((each, step) => {
      expect(grid.solveAt(each, positions[step])).toBeUndefined();
      measure(moment);
      return findWorst(moment);
    });
    for (const kind of KINDS) {
      const badAt = exact.map((worst) => badness(kind, worst));
      const sorted = [...badAt].sort((a, b) => b - a);
      const close = 0.002 * (sorted[0] - sorted.at(-1)!);
      expect(estimated[kind]).toHaveLength(100);
      for (const [i, { step, value }] of estimated[kind].entries()) {
        expect(Math.abs(value - badAt[step]), `${kind} at step ${step}`).toBeLessThan(close);
        expect(Math.abs(value - sorted[i]), `${kind}, number ${i}`).toBeLessThan(close);
      }
    }
  }
});
