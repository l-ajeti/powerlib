import { describe, expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildGridModel } from "../../src/model/grid-model.ts";
import { PowerFlowEquations } from "../../src/solver/equations.ts";
import { buildNetwork, readGrid } from "../reference/grid-file.ts";
import { READY } from "../reference/ready.ts";

describe.each(READY)("%s", (name) => {
  const { network, options } = buildNetwork(readGrid(name));
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);

  // Buses that closed switches join have one balance together, because nothing says what flows through a switch.
  const group = Array.from(network.buses, ({ id }): number => id);
  for (const { bus, toBus, closed } of network.switches) {
    if (!closed || toBus === undefined) continue;
    const [kept, replaced] = [group[bus], group[toBus]];
    group.forEach((member, id) => (group[id] = member === replaced ? kept : member));
  }

  test("power balances at every bus", () => {
    const p = result.buses.map((bus) => bus.pMw);
    const q = result.buses.map((bus) => bus.qMvar);
    for (const line of network.lines) {
      const flow = result.line(line.id);
      p[line.fromBus] += flow.pFromMw;
      q[line.fromBus] += flow.qFromMvar;
      p[line.toBus] += flow.pToMw;
      q[line.toBus] += flow.qToMvar;
    }
    for (const transformer of network.transformers) {
      const flow = result.transformer(transformer.id);
      p[transformer.hvBus] += flow.pHvMw;
      q[transformer.hvBus] += flow.qHvMvar;
      p[transformer.lvBus] += flow.pLvMw;
      q[transformer.lvBus] += flow.qLvMvar;
    }
    for (const { id, hvBus, mvBus, lvBus } of network.threeWindingTransformers) {
      const flow = result.threeWindingTransformer(id);
      p[hvBus] += flow.pHvMw;
      q[hvBus] += flow.qHvMvar;
      p[mvBus] += flow.pMvMw;
      q[mvBus] += flow.qMvMvar;
      p[lvBus] += flow.pLvMw;
      q[lvBus] += flow.qLvMvar;
    }
    for (const power of [p, q]) {
      const balance = power.map((_, bus) => power.reduce((sum, value, other) => sum + (group[other] === bus ? value : 0), 0));
      expect(Math.max(...balance.map(Math.abs))).toBeLessThan(1e-6);
    }
  });

  test("generation equals load, shunts and losses", () => {
    const { generationMw, loadMw, shuntMw, lossesMw } = result.totals;
    expect(Math.abs(generationMw - loadMw - shuntMw - lossesMw)).toBeLessThan(1e-6);
  });

  test("the derivatives match numerical ones, also with loads that depend on the voltage", () => {
    const { network: other } = buildNetwork(readGrid(name));
    const shares = { constZPPercent: 40, constIPPercent: 35, constZQPercent: 70, constIQPercent: 15 };
    for (const { id } of other.loads) other.loads.update(id, shares);
    const model = buildGridModel(other, options.transformerModel);
    const equations = new PowerFlowEquations(model);
    // Any voltages will do, as long as they are not special.
    const vm = Float64Array.from({ length: model.nodeCount }, (_, i) => 1 + 0.03 * Math.sin(3 * i + 1));
    const va = Float64Array.from({ length: model.nodeCount }, (_, i) => 0.1 * Math.cos(5 * i));
    equations.evaluate(vm, va);
    const { size, start, row, value } = equations.jacobian;
    const analytic = Array.from({ length: size }, () => new Float64Array(size));
    for (let j = 0; j < size; j++) for (let k = start[j]; k < start[j + 1]; k++) analytic[j][row[k]] += value[k];

    const step = 1e-6;
    const mismatchAt = (angle: boolean, node: number, change: number): Float64Array => {
      const v = vm.slice();
      const a = va.slice();
      if (angle) a[node] += change;
      else v[node] *= 1 + change;
      equations.evaluate(v, a);
      return equations.mismatch.slice();
    };
    let worst = 0;
    for (let node = 0; node < model.nodeCount; node++) {
      for (const angle of [true, false]) {
        const j = (angle ? equations.angleIndex : equations.voltageIndex)[node];
        if (j < 0) continue;
        const up = mismatchAt(angle, node, step);
        const down = mismatchAt(angle, node, -step);
        const scale = Math.max(...analytic[j].map(Math.abs));
        for (let i = 0; i < size; i++) {
          // The mismatch is known minus calculated power, so its derivative has the opposite sign.
          worst = Math.max(worst, Math.abs((down[i] - up[i]) / (2 * step) - analytic[j][i]) / scale);
        }
      }
    }
    expect(worst).toBeLessThan(1e-6);
  });
});
