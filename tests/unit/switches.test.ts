import { describe, expect, test } from "vitest";
import {
  type ConvergedPowerFlow, type GridInput, Network, NetworkError, runPowerFlow, type SwitchInput,
} from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";

const GRID: GridInput = TOWN;

function solve(network: Network): ConvergedPowerFlow {
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  return result;
}
const withSwitches = (...switches: SwitchInput[]): Network => Network.fromJSON({ ...GRID, switches });

describe("a switch is refused", () => {
  test.each([
    ["without a second end", { bus: "Market" }, "it needs one of toBus, line, transformer and threeWindingTransformer."],
    ["with two of them", { bus: "Market", toBus: "Mill", line: "Solar cable" }, "it needs only one of toBus, line, transformer and threeWindingTransformer."],
    ["between a bus and itself", { bus: "Market", toBus: "Market" }, "bus and toBus are the same bus."],
    ["on a line that ends elsewhere", { bus: "Mill", line: "Solar cable" }, 'bus is Mill, but Line "Solar cable" connects Market and Solar park.'],
    [
      "on a transformer that ends elsewhere", { bus: "Mill", transformer: "Local transformer" },
      'bus is Mill, but Transformer "Local transformer" connects Market and Station.',
    ],
    [
      "on a line that does not exist", { bus: "Market", line: "Solar cabel" },
      'line must be an existing line, got "Solar cabel". Closest names: "Solar cable", "Street cable", "Overhead line".',
    ],
    ["with a word for closed", { bus: "Market", line: "Solar cable", closed: "no" }, 'closed must be true or false, got "no".'],
    [
      "with inService", { bus: "Market", line: "Solar cable", inService: false },
      '"inService" is not a field here. The fields are name, bus, toBus, line, transformer, threeWindingTransformer and closed.',
    ],
    [
      "between two voltages", { bus: "Market", toBus: "Mill" },
      "it joins Market (20 kV) and Mill (0.4 kV). That takes a transformer, or one of them has the wrong vnKv.",
    ],
  ])("%s", (_case, input, message) => {
    const solveIt = () => solve(withSwitches({ name: "Tie", ...input } as SwitchInput));
    expect(solveIt).toThrow(new NetworkError(`Switch "Tie": ${message}`));
  });

  test("if its line has moved away since", () => {
    const network = withSwitches({ name: "Tie", bus: "Solar park", line: "Solar cable" });
    network.lines.update("Solar cable", { toBus: "Substation" });
    const message = 'Switch "Tie": bus is Solar park, but Line "Solar cable" connects Market and Substation.';
    expect(() => runPowerFlow(network)).toThrow(new NetworkError(message));
    expect(() => runPowerFlow(network, { checks: false })).toThrow(new NetworkError(message));
  });

  test("but not if it is open between two voltages, or if one of them is out of service", () => {
    expect(solve(withSwitches({ bus: "Market", toBus: "Mill", closed: false })).warnings).toEqual([]);
    const buses = [...GRID.buses, { name: "Spare", vnKv: 6, inService: false }];
    const network = Network.fromJSON({ ...GRID, buses, switches: [{ bus: "Market", toBus: "Spare" }] });
    expect(solve(network).bus("Spare").energised).toBe(false);
  });

  test("once, if its line has a mistake as well", () => {
    const [overhead, , street] = TOWN.lines;
    const lines = [overhead, { ...TOWN.lines[1], lengthKm: 0 }, street];
    const switches = [{ name: "Tie", bus: "Market", line: "Solar cable" }];
    const read = () => Network.fromJSON({ ...GRID, lines, switches });
    expect(read).toThrow(new NetworkError('Line "Solar cable": lengthKm must be greater than 0, got 0.'));
  });
});

describe("buses that a closed switch joins", () => {
  /** The town with its market split into two busbars. The solar cable and half of the load are at the second one. */
  const split = (closed: boolean): Network => {
    const [overhead, solar, street] = TOWN.lines;
    return Network.fromJSON({
      ...GRID,
      buses: [...GRID.buses, { name: "Market 2", vnKv: 20 }],
      lines: [overhead, { ...solar, fromBus: "Market 2" }, street],
      loads: [
        { name: "Town load", bus: "Market", pMw: 2, qMvar: 0.6 },
        { name: "Town load 2", bus: "Market 2", pMw: 2, qMvar: 0.6 },
        TOWN.loads[1],
      ],
      switches: [{ name: "Coupler", bus: "Market", toBus: "Market 2", closed }],
    });
  };

  test("act as one bus", () => {
    const [together, joined] = [solve(Network.fromJSON(GRID)), solve(split(true))];
    for (const { name, vmPu, vaDegree } of together.buses) {
      expect([joined.bus(name!).vmPu, joined.bus(name!).vaDegree]).toEqual([expect.closeTo(vmPu, 10), expect.closeTo(vaDegree, 8)]);
    }
    expect(joined.bus("Market 2").vmPu).toBe(joined.bus("Market").vmPu);
    expect([joined.bus("Market").pMw, joined.bus("Market 2").pMw]).toEqual([2, 2]);
    expect(joined.totals.lossesMw).toBeCloseTo(together.totals.lossesMw, 9);
  });

  test("come apart when it opens", () => {
    const { warnings, totals, ...open } = solve(split(false));
    expect([open.bus("Market").energised, open.bus("Market 2").energised]).toEqual([true, false]);
    expect([totals.loadMw, totals.unsuppliedLoadMw]).toEqual([2.05, 2]);
    expect(warnings).toEqual([
      'Bus "Solar park" and Bus "Market 2": no voltage, because this is cut off from every external grid. 2 MW of load there gets no power.',
    ]);
  });

  test("cannot hold two different voltages or angles", () => {
    const grids = (...externalGrids: object[]) => (): unknown => {
      const network = split(true);
      network.addGenerator({ bus: "Market", pMw: 1, vmPu: 1 });
      for (const grid of externalGrids) network.addExternalGrid({ bus: "Market 2", ...grid });
      return runPowerFlow(network);
    };
    const where = 'at Bus "Market" and Bus "Market 2", which closed switches join';
    expect(grids({ vmPu: 1.02 })).toThrow(new NetworkError(`Two different voltages are held ${where}: 1.02 and 1 pu.`));
    expect(grids({ vaDegree: 10 }, { vaDegree: 20 })).toThrow(
      new NetworkError(`Two different voltage angles are held ${where}: 10 and 20 degrees.`),
    );
  });
});

describe("an open switch", () => {
  test("at one end of a line leaves it charged from the other end", () => {
    const network = new Network({ frequencyHz: 50 });
    for (const name of ["A", "B"]) network.addBus({ name, vnKv: 110 });
    network.addExternalGrid({ name: "Grid", bus: "A", vmPu: 1.05 });
    network.addLine({ name: "Line", fromBus: "A", toBus: "B", lengthKm: 80, rOhmPerKm: 0, xOhmPerKm: 0.4, cNfPerKm: 200, maxIKa: 0.5 });
    network.addSwitch({ bus: "B", line: "Line", closed: false });
    const result = solve(network);

    // Half of the capacitance is at the open end, behind the reactance. The other half is at A.
    const halfB = (2 * Math.PI * 50 * 200e-9 * 80) / 2;
    const chargingMvar = (1.05 * 110) ** 2 * (halfB + halfB / (1 - 0.4 * 80 * halfB));
    expect(result.line("Line").qFromMvar).toBeCloseTo(-chargingMvar, 9);
    expect(result.externalGrid("Grid").qMvar).toBeCloseTo(-chargingMvar, 9);
    expect(result.line("Line")).toMatchObject({ pToMw: expect.closeTo(0, 12), qToMvar: expect.closeTo(0, 12), iToKa: 0 });
    expect(result.bus("B").energised).toBe(false);
  });

  test("on the low-voltage side of a transformer leaves its iron losses", () => {
    const network = withSwitches({ bus: "Station", transformer: "Local transformer", closed: false });
    network.transformers.update("Local transformer", { i0Percent: 0.5 });
    const { pHvMw, qHvMvar, pLvMw, iLvKa } = solve(network).transformer("Local transformer");
    const vm = solve(network).bus("Market").vmPu;
    expect(pHvMw).toBeCloseTo(0.00135 * vm ** 2, 6);
    expect(Math.hypot(pHvMw, qHvMvar)).toBeCloseTo(0.4 * 0.005 * vm ** 2, 6);
    expect([pLvMw, iLvKa]).toEqual([0, 0]);
  });

  test("at both ends takes everything away", () => {
    const network = withSwitches(
      { bus: "Station", transformer: "Local transformer", closed: false },
      { bus: "Market", transformer: "Local transformer", closed: false },
    );
    expect(solve(network).transformer("Local transformer")).toMatchObject({ pHvMw: 0, qHvMvar: 0, plMw: 0, loadingPercent: 0 });
  });

  test("changes nothing else than a closed one or none", () => {
    const closed = solve(withSwitches(
      { bus: "Market", line: "Solar cable" }, { bus: "Mill", line: "Street cable" }, { bus: "Market", transformer: "Local transformer" },
    ));
    const none = solve(Network.fromJSON(GRID));
    expect(closed.buses).toEqual(none.buses);
    expect(closed.lines).toEqual(none.lines);
  });
});

test("a grid with switches survives being written as JSON, even if its lines have no names", () => {
  const network = new Network({ frequencyHz: 50 });
  const [a, b, c] = ["A", "B", "Line 0"].map((name) => network.addBus({ name, vnKv: 20 }));
  network.addExternalGrid({ bus: a });
  const cable = { lengthKm: 2, stdType: "NA2XS2Y 1x240 RM/25 12/20 kV" } as const;
  const lines = [network.addLine({ fromBus: a, toBus: b, ...cable }), network.addLine({ fromBus: b, toBus: c, ...cable })];
  network.addSwitch({ bus: b, line: lines[1], closed: false });
  network.addSwitch({ name: "Tie", bus: a, toBus: c });
  network.addLoad({ bus: c, pMw: 2 });

  const written = JSON.parse(JSON.stringify(network)) as GridInput;
  expect(written.lines!.map(({ name }) => name)).toEqual([undefined, "Line 1"]);
  expect(written.switches).toEqual([
    { bus: "B", line: "Line 1", closed: false },
    { name: "Tie", bus: "A", toBus: "Line 0" },
  ]);
  expect(solve(Network.fromJSON(written)).buses).toEqual(solve(network).buses);
});
