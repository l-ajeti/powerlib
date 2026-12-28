import { describe, expect, test } from "vitest";
import { type ConvergedPowerFlow, Network, runOutages, runPowerFlow } from "../../src/index.ts";
import { countLimited } from "./count-limited.ts";

/** Long 110 kV lines from an external grid at A, some with a lot of capacitance. Loads and generators are in MW and Mvar. */
interface Stressed {
  vmPu: number;
  lines: Array<[ends: string, lengthKm: number, cNfPerKm: number]>;
  loads: Array<[bus: string, pMw: number, qMvar: number]>;
  generators?: Array<[bus: string, pMw: number, vmPu: number, minQMvar: number, maxQMvar: number]>;
  shunts?: Array<[bus: string, qMvar: number]>;
}

function build({ vmPu, lines, loads, generators = [], shunts = [] }: Stressed): Network {
  const network = new Network({ frequencyHz: 50 });
  for (const name of new Set(lines.flatMap(([ends]) => [...ends]))) network.addBus({ name, vnKv: 110 });
  network.addExternalGrid({ bus: "A", vmPu });
  for (const [[fromBus, toBus], lengthKm, cNfPerKm] of lines) {
    network.addLine({ fromBus, toBus, lengthKm, rOhmPerKm: 0.06, xOhmPerKm: 0.4, cNfPerKm });
  }
  for (const [bus, pMw, qMvar] of loads) network.addLoad({ bus, pMw, qMvar });
  for (const [bus, pMw, vm, minQMvar, maxQMvar] of generators) network.addGenerator({ bus, pMw, vmPu: vm, minQMvar, maxQMvar });
  for (const [bus, qMvar] of shunts) network.addShunt({ bus, qMvar });
  return network;
}

const LIMITED = { enforceReactiveLimits: true, checks: false };

/** Solves it, and checks that every generator at a limit has a reason to be there. */
function solve(network: Network): ConvergedPowerFlow {
  const result = runPowerFlow(network, LIMITED);
  if (!result.converged) throw new Error(result.reason);
  expect(countLimited(network, result)).toBeGreaterThan(0);
  expect(result.maxMismatchMva).toBeLessThan(1e-8);
  return result;
}
const range = ({ buses }: ConvergedPowerFlow): [lowest: number, highest: number] => {
  const voltages = buses.map(({ vmPu }) => vmPu);
  return [Math.min(...voltages), Math.max(...voltages)];
};

describe("a solution inside reactive limits", () => {
  test("turns up if generators stop at them from the first step on", () => {
    const [lowest, highest] = range(solve(build({
      vmPu: 1.1,
      lines: [["AB", 20, 9], ["BC", 100, 9], ["CD", 130, 9], ["CE", 10, 60], ["EB", 50, 60], ["EC", 30, 60]],
      loads: [["B", 10, 20], ["D", 85, 5]], generators: [["B", 5, 1, -20, 10]], shunts: [["E", -35]],
    })));
    expect(lowest).toBeGreaterThan(0.85);
    expect(highest).toBe(1.1);
  });

  test("turns up if the load grows from the highest share that worked", () => {
    const [lowest, highest] = range(solve(build({
      vmPu: 1.05, lines: [["AB", 130, 9], ["BC", 110, 9], ["CD", 150, 60], ["CE", 120, 9]],
      loads: [["C", 30, 5], ["D", 30, 10], ["E", 10, 25]], generators: [["C", 30, 1, -10, 30], ["E", 50, 1.05, -15, 5]],
    })));
    expect(lowest).toBeGreaterThan(0.85);
    expect(highest).toBeLessThan(1.15);
  });
});

describe("an outage that starts from the solved grid", () => {
  const afterLosing = (network: Network, line: number): ConvergedPowerFlow => {
    const { result } = [...runOutages(network, ["lines"], LIMITED)].find(({ id }) => id === line)!;
    if (!result.converged) throw new Error(result.reason);
    network.lines.update(line as never, { inService: false });
    const alone = runPowerFlow(network, LIMITED);
    expect(result.buses.map(({ vmPu }) => vmPu)).toEqual(
      alone.converged && alone.buses.map(({ vmPu }) => expect.closeTo(vmPu, 9)),
    );
    return result;
  };

  test("does not end at a voltage near zero", () => {
    const network = build({
      vmPu: 1, lines: [["AB", 74, 60], ["AC", 99, 9], ["BC", 170, 60]], loads: [["C", 70, 16]], shunts: [["B", -33]],
    });
    expect(range(afterLosing(network, 0))[0]).toBeGreaterThan(0.9);
  });

  test("does not end far above normal voltages if generators can still hold theirs", () => {
    const network = build({
      vmPu: 1, lines: [["AB", 90, 60], ["AC", 150, 9], ["CD", 150, 60], ["DB", 110, 9], ["BD", 80, 60]],
      loads: [["D", 20, 5]], generators: [["B", 45, 1, -10, 10], ["D", 50, 1, -15, 10]],
    });
    expect(range(solve(network))[1]).toBeLessThan(1.15);
    expect(range(afterLosing(network, 0))[1]).toBeLessThan(1.15);
  });

  test("needs few steps, also if buses before others are cut off", () => {
    // Bus A comes first in the list, but B to D get other places in the calculation once E is gone.
    const network = build({
      vmPu: 1.02, lines: [["AE", 10, 9], ["AB", 60, 9], ["BC", 60, 9], ["CD", 60, 9]], loads: [["E", 0.01, 0], ["D", 30, 10]],
    });
    const [outage] = [...runOutages(network, ["lines"], LIMITED)].filter(({ id }) => id === 0);
    const alone = runPowerFlow(outage.network, LIMITED);
    expect(outage.network.buses.get("E").id).toBe(1);
    expect(alone.converged && alone.iterations).toBeGreaterThan(2);
    expect(outage.result.converged && outage.result.iterations).toBeLessThan(2);
  });
});
