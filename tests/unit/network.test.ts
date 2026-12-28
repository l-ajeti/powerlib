import { describe, expect, test } from "vitest";
import { type BusId, type BusInput, type LineInput, type LoadInput, Network, NetworkError, runPowerFlow } from "../../src/index.ts";

const CABLE = { lengthKm: 3, rOhmPerKm: 0.208, xOhmPerKm: 0.08, cNfPerKm: 261 };

function twoBuses() {
  const network = new Network();
  const from = network.addBus({ vnKv: 20 });
  const to = network.addBus({ vnKv: 20, name: "Main street" });
  network.addExternalGrid({ bus: from });
  const line = network.addLine({ fromBus: from, toBus: to, ...CABLE });
  const load = network.addLoad({ bus: to, pMw: 2, qMvar: 0.5 });
  return { network, from, to, line, load };
}

describe("input errors name the equipment and the field", () => {
  const { network, from, to } = twoBuses();
  const line = (changes: Partial<LineInput>) => () =>
    network.addLine({ name: "L7", fromBus: from, toBus: to, ...CABLE, ...changes });

  test.each([
    ["no length", line({ lengthKm: 0 }), 'Line "L7": lengthKm must be greater than 0, got 0.'],
    ["not a number", line({ xOhmPerKm: NaN }), 'Line "L7": xOhmPerKm must be a number, got NaN.'],
    ["a number as text", line({ lengthKm: "3" as unknown as number }), 'Line "L7": lengthKm must be greater than 0, got "3".'],
    ["same bus twice", line({ toBus: from }), 'Line "L7": fromBus and toBus are the same bus.'],
    ["no impedance", line({ rOhmPerKm: 0, xOhmPerKm: 0 }), 'Line "L7": rOhmPerKm and xOhmPerKm cannot both be 0.'],
    ["unknown bus", () => network.addLoad({ bus: 9 as typeof from, pMw: 1 }), "Load 1: bus must be an existing bus, got 9."],
    ["mistyped bus", () => network.addLoad({ bus: "main stret", pMw: 1 }), 'Load 1: bus must be an existing bus, got "main stret". Closest names: "Main street".'],
    ["no bus", () => network.addLoad({ pMw: 1 } as LoadInput), "Load 1: bus is missing."],
    ["no voltage", () => network.addBus({} as BusInput), "Bus 2: vnKv is missing."],
    ["swapped limits", () => network.addGenerator({ bus: to, pMw: 1, minQMvar: 5, maxQMvar: -5 }), "Generator 0: minQMvar (5) is above maxQMvar (-5)."],
    ["bad voltage", () => network.addBus({ vnKv: -20 }), "Bus 2: vnKv must be greater than 0, got -20."],
    ["empty name", () => network.addBus({ name: "", vnKv: 20 }), 'Bus "": name must be some text, got "".'],
    ["text as a switch", () => network.addBus({ vnKv: 20, inService: "false" as unknown as boolean }), 'Bus 2: inService must be true or false, got "false".'],
  ])("%s", (_case, action, message) => {
    expect(action).toThrow(new NetworkError(message));
  });

  test("a rejected item is not added", () => {
    expect([network.buses.size, network.lines.size, network.loads.size, network.generators.size]).toEqual([2, 1, 1, 0]);
  });
});

describe("names", () => {
  const village = () => {
    const network = new Network();
    network.addBus({ name: "Station", vnKv: 20 });
    network.addBus({ name: "Village", vnKv: 20 });
    network.addBus({ name: "Solar park", vnKv: 20 });
    network.addExternalGrid({ name: "Grid", bus: "Station" });
    network.addLine({ name: "Main cable", fromBus: "Station", toBus: "Village", ...CABLE });
    network.addLoad({ name: "Village", bus: "Village", pMw: 2, qMvar: 0.5 });
    return network;
  };

  test("work wherever an id does", () => {
    const { network, from, to, line, load } = twoBuses();
    const byName = village();
    byName.loads.update("Village", { pMw: 3 });
    network.loads.update(load, { pMw: 3 });
    const a = runPowerFlow(byName);
    const b = runPowerFlow(network);
    if (!a.converged || !b.converged) throw new Error("should converge");
    expect(a.bus("Village").vmPu).toBe(b.bus(to).vmPu);
    expect(a.line("Main cable").plMw).toBe(b.line(line).plMw);
    expect(a.externalGrid("Grid").pMw).toBe(b.externalGrids[0].pMw);
    expect(byName.lines.get("Main cable")).toMatchObject({ fromBus: from, toBus: to });
    expect([byName.buses.has("Village"), byName.buses.has("Mill")]).toEqual([true, false]);
  });

  test("are unique per kind of equipment", () => {
    const network = village();
    expect(() => network.addBus({ name: "Village", vnKv: 20 })).toThrow(
      new NetworkError('Bus "Village": another bus already has this name.'),
    );
    expect(network.buses.size).toBe(3);
  });

  test("can change", () => {
    const network = village();
    expect(() => network.buses.update("Village", { name: "Station" })).toThrow('Bus "Station": another bus already has this name.');
    expect(network.buses.get("Village").id).toBe(1);

    network.buses.update("Village", { name: "Mill" });
    expect(network.buses.get("Mill").id).toBe(1);
    expect(network.buses.has("Village")).toBe(false);
    network.addBus({ name: "Village", vnKv: 20 });
    expect(network.buses.get("Village").id).toBe(3);
  });

  test("that do not exist get suggestions, nearest first", () => {
    const network = village();
    const result = runPowerFlow(network);
    if (!result.converged) throw new Error(result.reason);
    const closest = 'There is no bus named "vilage". Closest names: "Village", "Station", "Solar park".';
    expect(() => network.buses.get("vilage")).toThrow(new NetworkError(closest));
    expect(() => result.bus("vilage")).toThrow(new NetworkError(closest));
    expect(() => result.bus("solar")).toThrow('Closest names: "Solar park"');
    expect(() => result.line("x")).toThrow('There is no line named "x". Closest names: "Main cable".');
    expect(() => result.shunt("x")).toThrow(new NetworkError('There is no shunt named "x".'));
    expect(() => result.bus(7 as BusId)).toThrow(new NetworkError("There is no bus 7."));
  });
});

test("a copy and its original can be changed on their own", () => {
  const { network, line, load } = twoBuses();
  network.loads.update(load, { name: "Mill" });
  const before = JSON.stringify(network);
  const copies = [network.copy(), network.copy()];
  const copyOfCopy = copies[0].copy();

  copies[0].loads.update("Mill", { name: "Old mill", pMw: 5 });
  copies[0].addLoad({ name: "Mill", bus: "Main street", pMw: 1 });
  copies[1].lines.update(line, { inService: false });
  for (const same of [network, copyOfCopy]) {
    expect(JSON.stringify(same)).toBe(before);
    expect(() => same.loads.get("Old mill")).toThrow(NetworkError);
    // What was given has to stay the same as well, because later changes build on it.
    same.loads.update("Mill", { qMvar: 1 });
    expect(same.loads.get("Mill")).toMatchObject({ pMw: 2, qMvar: 1 });
  }
  expect(Array.from(copies[0].loads, ({ name, pMw, qMvar }) => [name, pMw, qMvar])).toEqual([["Old mill", 5, 0.5], ["Mill", 1, 0]]);
  expect([copies[1].lines.get(line).inService, copies[1].loads.get("Mill").qMvar]).toEqual([false, 0.5]);

  network.addBus({ name: "New", vnKv: 20 });
  expect([network, ...copies, copyOfCopy].map(({ buses }) => buses.size)).toEqual([3, 2, 2, 2]);
  expect([copies[0].frequencyHz, copies[0].baseMva]).toEqual([network.frequencyHz, network.baseMva]);
});

test("changing a load changes the result", () => {
  const { network, to, load } = twoBuses();
  const before = runPowerFlow(network);
  network.loads.update(load, { pMw: 4 });
  const after = runPowerFlow(network);
  if (!before.converged || !after.converged) throw new Error("should converge");
  expect(network.loads.get(load)).toMatchObject({ pMw: 4, qMvar: 0.5 });
  expect(after.bus(to).vmPu).toBeLessThan(before.bus(to).vmPu);
});

test("an impossible load is reported, not thrown", () => {
  const { network, load } = twoBuses();
  network.loads.update(load, { pMw: 5000 });
  const result = runPowerFlow(network);
  expect(result.converged).toBe(false);
  if (result.converged) return;
  expect(result.reason).toBe(
    'The grid can carry only about 3.1% of this load (5,000 MW). Above that the voltage collapses, first at bus "Main street", where it is 0.547 pu by then. The largest voltage difference is across Line 0 (Bus 0 to Main street). Probable cause: Load 0 (at Main street): pMw is 5000, a current of 144 kA at 20 kV. pMw is in MW, so 5000 kW is 5.',
  );
  expect(result.warnings).toHaveLength(1);
});

test("a network without an external grid is refused", () => {
  const network = new Network();
  network.addBus({ vnKv: 20 });
  expect(() => runPowerFlow(network)).toThrow("needs at least one external grid");
});

test("a bus without supply is marked instead of breaking the calculation", () => {
  const { network, to } = twoBuses();
  const island = network.addBus({ vnKv: 20 });
  network.addLoad({ bus: island, pMw: 1 });
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  expect(result.bus(to).energised).toBe(true);
  expect(result.bus(island)).toMatchObject({ energised: false, vmPu: 0, pMw: 0 });
});

test("another engine can be plugged in", () => {
  const { network } = twoBuses();
  const answer = { converged: false, reason: "stub", carriesPercent: 0, iterations: 0, maxMismatchMva: 0 } as const;
  expect(runPowerFlow(network, { engine: { solve: () => answer } })).toEqual({ ...answer, warnings: [] });
});
