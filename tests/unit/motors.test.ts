import { describe, expect, test } from "vitest";
import { changeGrid, type GridInput, type MotorInput, Network, NetworkError, runPowerFlow, summarize } from "../../src/index.ts";
import { TOWN } from "../checks/town.ts";

/** It draws 15 kW and 9.2965 kvar. */
const SAW: MotorInput & { name: string } = {
  name: "Saw", bus: "Mill", pnMechMw: 0.02, cosPhi: 0.85, efficiencyPercent: 80, loadingPercent: 60,
};
const AS_LOAD = { name: "Saw", bus: "Mill", pMw: 0.015, qMvar: 0.015 * Math.sqrt(1 / 0.85 ** 2 - 1) };
const withMotors = (...motors: MotorInput[]): Network => Network.fromJSON({ ...TOWN, motors });
const solve = (network: Network) => {
  const result = runPowerFlow(network);
  if (!result.converged) throw new Error(result.reason);
  return result;
};

describe("a motor", () => {
  test("is a load in the power flow", () => {
    const asLoad = solve(Network.fromJSON({ ...TOWN, loads: [...TOWN.loads, AS_LOAD] }));
    const motor = solve(withMotors(SAW));
    expect(motor.warnings).toEqual([]);
    expect(motor.buses).toEqual(asLoad.buses);
    expect(motor.totals).toEqual(asLoad.totals);
    expect(motor.bus("Mill").pMw).toBeCloseTo(0.065, 12);

    const half = solve(withMotors({ ...SAW, scaling: 0.5 }));
    expect(half.bus("Mill").qMvar).toBeCloseTo(0.01 + AS_LOAD.qMvar / 2, 12);
    expect(solve(withMotors({ ...SAW, inService: false })).buses).toEqual(solve(Network.fromJSON(TOWN)).buses);
  });

  test("draws its rated power unless told otherwise", () => {
    const { pMw, qMvar } = solve(withMotors({ bus: "Mill", pnMechMw: 0.02, cosPhi: 1 })).bus("Mill");
    expect(pMw).toBeCloseTo(0.07, 12);
    expect(qMvar).toBeCloseTo(0.01, 12);
  });

  test("counts as load that gets no power, and as load that the grid cannot carry", () => {
    const network = withMotors(SAW);
    network.lines.update("Street cable", { inService: false });
    const result = solve(network);
    expect(result.totals.unsuppliedLoadMw).toBeCloseTo(0.065, 12);
    expect(summarize(network, result)).toContain("0.065 MW of load there gets no power.");
    const tooLarge = runPowerFlow(withMotors({ ...SAW, pnMechMw: 100 }), { checks: false });
    expect(tooLarge).toMatchObject({ converged: false, reason: expect.stringMatching(/ of this load \(79\.\d MW/) });
  });

  test("comes back out of JSON as it went in, with its values for short circuits", () => {
    const grid: GridInput = {
      ...TOWN,
      motors: [SAW, { ...SAW, name: "Pump", cosPhiN: 0.9, efficiencyNPercent: 95, vnKv: 0.4, lrcPu: 6, rx: 0.42, scaling: 0.5, inService: false }],
    };
    expect(Network.fromJSON(grid).toJSON()).toEqual(grid);
    expect(Network.fromJSON(grid).copy().toJSON()).toEqual(grid);
  });

  test("is found if a change looks for it among the loads, and the other way round", () => {
    const { grid, notes } = changeGrid(withMotors(SAW).toJSON(), {
      loads: [{ name: "Saw", scaling: 0 }], motors: [{ name: "Mill load", inService: false }, { name: "Saw", loadingPercent: "+10%" }],
    });
    expect(notes).toEqual([
      'Motor "Saw": loadingPercent 60 -> 66.', 'Motor "Saw": scaling unset -> 0.', 'Load "Mill load": inService true -> false.',
    ]);
    expect(grid.motors).toEqual([{ ...SAW, loadingPercent: 66, scaling: 0 }]);
    const { notes: relative } = changeGrid({ ...TOWN, motors: [{ bus: "Mill", name: "Pump", pnMechMw: 0.1, cosPhi: 0.9 }] }, {
      motors: [{ name: "*", loadingPercent: "-25%" }],
    });
    expect(relative).toEqual(["Every motor (1): loadingPercent unset -> 75."]);
  });
});

describe("mistakes with motors", () => {
  test.each<[string, Partial<MotorInput>, string]>([
    ["in kW", { pnMechMw: 20 }, "pnMechMw is in MW, so 20 kW is 0.02."],
    ["with an efficiency as a share", { efficiencyPercent: 0.8 }, "efficiencyPercent is 0.8. It is in percent, so a share of 0.8 is 80."],
    ["with a loading as a share", { loadingPercent: 0.6 }, "loadingPercent is 0.6. It is in percent, so a share of 0.6 is 60."],
    ["with a scaling in percent", { scaling: 50 }, "scaling is 50. It is a factor, so 50% is 0.5."],
  ])("%s get a warning", (_mistake, change, says) => {
    const { warnings } = runPowerFlow(withMotors({ ...SAW, ...change }));
    expect(warnings.filter((text) => text.startsWith('Motor "Saw": '))).toEqual([expect.stringContaining(says)]);
  });

  test("that cannot be right are refused", () => {
    const wrong = { ...SAW, cosPhi: 85, efficiencyPercent: 0, loadingPercent: -5, lrcPu: 0 };
    expect(() => withMotors(wrong)).toThrow(NetworkError);
    expect(() => withMotors(wrong)).toThrow(
      'Motor "Saw": cosPhi must be above 0 and at most 1, got 85. efficiencyPercent must be greater than 0, got 0. ' +
        "loadingPercent must be 0 or more, got -5. lrcPu must be greater than 0, got 0.",
    );
    expect(() => withMotors({ bus: "Mill" } as MotorInput)).toThrow("motors[0]: pnMechMw and cosPhi are missing.");
  });
});
