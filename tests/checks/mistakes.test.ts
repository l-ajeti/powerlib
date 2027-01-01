import { describe, expect, test } from "vitest";
import { type GridInput, Network, NetworkError, runPowerFlow } from "../../src/index.ts";
import { TOWN as WITHOUT_BATTERY } from "./town.ts";

const TOWN = {
  ...WITHOUT_BATTERY,
  batteries: [{ name: "Mill battery", bus: "Mill", capacityMwh: 0.1, snMva: 0.05, efficiencyPercent: 90, pMw: -0.02 }],
} satisfies GridInput;
type Lists = Omit<typeof TOWN, "name" | "frequencyHz">;
/** Changes one named piece of equipment. A function gets the old value of its field. */
type Change = Record<string, unknown>;

function messagesFor(grid: unknown): readonly string[] {
  try {
    return runPowerFlow(Network.fromJSON(grid as GridInput)).warnings;
  } catch (error) {
    if (error instanceof NetworkError) return error.problems;
    throw error;
  }
}

function town(list: keyof Lists, name: string, change: Change): unknown {
  const items = TOWN[list] as ReadonlyArray<{ name: string }>;
  if (!items.some((item) => item.name === name)) throw new Error(`the town has no ${name}`);
  const spoil = (item: Record<string, unknown>): Change =>
    Object.fromEntries(
      Object.entries(change).map(([field, value]) => [field, typeof value === "function" ? value(item[field]) : value]),
    );
  return { ...TOWN, [list]: items.map((item) => (item.name === name ? { ...item, ...spoil(item) } : item)) };
}

const times = (factor: number) => (value: number): number => Number((value * factor).toPrecision(12));

test("the town itself is fine", () => {
  const result = runPowerFlow(Network.fromJSON(TOWN));
  expect(result.converged).toBe(true);
  expect(result.warnings).toEqual([]);
});

describe("a wrong unit is caught, with the right value", () => {
  test.each<[mistake: string, list: keyof Lists, name: string, change: Change, says: string]>([
    ["bus voltage in V", "buses", "Market", { vnKv: times(1000) }, "vnKv is 20000. It is in kV, so 20000 V is 20."],
    ["length in m, overhead line", "lines", "Overhead line", { lengthKm: times(1000) }, "8000 m is 8."],
    ["length in m, cable", "lines", "Solar cable", { lengthKm: times(1000) }, "4500 m is 4.5."],
    ["length in m, low voltage", "lines", "Street cable", { lengthKm: times(1000) }, "200 m is 0.2."],
    ["current limit in A, overhead line", "lines", "Overhead line", { maxIKa: times(1000) }, "470 A is 0.47."],
    ["current limit in A, cable", "lines", "Solar cable", { maxIKa: times(1000) }, "319 A is 0.319."],
    ["current limit in A, low voltage", "lines", "Street cable", { maxIKa: times(1000) }, "270 A is 0.27."],
    ["current limit ten times too high", "lines", "Solar cable", { maxIKa: times(10) }, "maxIKa 3.19 does not fit rOhmPerKm 0.206"],
    ["current limit ten times too low", "lines", "Solar cable", { maxIKa: times(0.1) }, "maxIKa 0.0319 does not fit rOhmPerKm 0.206"],
    ["impedance of the whole line", "lines", "Overhead line", { rOhmPerKm: times(8), xOhmPerKm: times(8) }, "2.696 ohm over 8 km is 0.337."],
    ["impedance per m", "lines", "Solar cable", { rOhmPerKm: times(0.001), xOhmPerKm: times(0.001) }, "0.000116 ohm per m is 0.116."],
    ["impedance per m, low voltage", "lines", "Street cable", { rOhmPerKm: times(0.001), xOhmPerKm: times(0.001) }, "0.000208 ohm per m is 0.208."],
    ["capacitance in uF", "lines", "Solar cable", { cNfPerKm: times(0.001) }, "0.25 uF per km is 250."],
    ["capacitance in uF, overhead line", "lines", "Overhead line", { cNfPerKm: times(0.001) }, "0.01125 uF per km is 11.25."],
    ["capacitance in pF", "lines", "Solar cable", { cNfPerKm: times(1000) }, "250000 pF per km is 250."],
    ["capacitance in F", "lines", "Solar cable", { cNfPerKm: times(1e-9) }, "cNfPerKm is in nF per km."],
    ["derating in percent", "lines", "Overhead line", { df: 95 }, "95% is 0.95."],
    ["neutral as a share", "lines", "Street cable", { neutralPercent: 0.5 }, "a share of 0.5 is 50."],
    ["rating in kVA", "transformers", "Local transformer", { snMva: times(1000) }, "400 kVA is 0.4."],
    ["rating in kVA, large", "transformers", "Main transformer", { snMva: times(1000) }, "25000 kVA is 25."],
    ["rating in kVA, small", "transformers", "Local transformer", { snMva: 25, vkPercent: 4, vkrPercent: 2.4, pfeKw: 0.1, i0Percent: 1 }, "25 kVA is 0.025."],
    ["short-circuit voltage as a share", "transformers", "Local transformer", { vkPercent: times(0.01), vkrPercent: times(0.01) }, "a share of 0.06 is 6."],
    ["short-circuit voltage as a share, large", "transformers", "Main transformer", { vkPercent: times(0.01), vkrPercent: times(0.01) }, "a share of 0.12 is 12."],
    ["resistive part as a share", "transformers", "Local transformer", { vkrPercent: times(0.01) }, "a share of 0.01425 is 1.425."],
    ["iron losses in W", "transformers", "Local transformer", { pfeKw: times(1000) }, "1350 W is 1.35."],
    ["iron losses in W, large", "transformers", "Main transformer", { pfeKw: times(1000) }, "14000 W is 14."],
    ["iron losses in MW", "transformers", "Local transformer", { pfeKw: times(0.001) }, "0.00135 MW is 1.35."],
    ["no-load current as a share", "transformers", "Local transformer", { i0Percent: times(0.01) }, "a share of 0.003375 is 0.3375."],
    ["no-load current 100 times too high", "transformers", "Local transformer", { i0Percent: times(100) }, "i0Percent is 33.75, where 0.05 to 3 is normal."],
    ["vector group as a number", "transformers", "Local transformer", { shiftDegree: 5 }, "vector group number 5 is 150."],
    ["tap step as a share", "transformers", "Local transformer", { tapStepPercent: times(0.01) }, "a share of 0.025 is 2.5."],
    ["rated voltages in V", "transformers", "Local transformer", { vnHvKv: times(1000), vnLvKv: times(1000) }, "vnHvKv is 20000, but hvBus Market has 20 kV. One of them looks like V instead of kV. vnLvKv is 400"],
    ["load in kW", "loads", "Town load", { pMw: times(1000), qMvar: times(1000) }, "4000 kW is 4."],
    ["load in kW, low voltage", "loads", "Mill load", { pMw: times(1000), qMvar: times(1000) }, "50 kW is 0.05."],
    ["load in kW that is scaled", "loads", "Town load", { pMw: times(1000), scaling: 0.6 }, "pMw is 4000 and scaling 0.6, 86.5 times what the lines and transformers at Market can carry. pMw is in MW, so 4000 kW is 4."],
    ["scaling in percent", "loads", "Town load", { scaling: 60 }, "scaling is 60. It is a factor, so 60% is 0.6."],
    ["scaling in percent, small", "loads", "Mill load", { pMw: 0.001, qMvar: 0, scaling: 80 }, "80% is 0.8."],
    ["load in kW and scaling in percent", "loads", "Town load", { pMw: times(1000), scaling: 60 }, "pMw is 4000, 144 times what the lines and transformers at Market can carry."],
    ["load in kW that is scaled up", "loads", "Town load", { pMw: times(1000), scaling: 5 }, "pMw is in MW, so 4000 kW is 4."],
    ["load that is too large with a normal scaling", "loads", "Town load", { pMw: 50, scaling: 2 }, "pMw is in MW, so 50 kW is 0.05."],
    ["reactive load in kvar", "loads", "Town load", { qMvar: times(1000) }, "1200 kvar is 1.2."],
    ["solar power in kW", "staticGenerators", "Solar", { pMw: times(1000) }, "3000 kW is 3."],
    ["capacitor in kvar", "shunts", "Capacitor", { qMvar: times(1000) }, "1000 kvar is 1."],
    ["capacitor in kvar, with steps", "shunts", "Capacitor", { qMvar: -200, step: 5 }, "qMvar is -200 and step 5, 24.2 times what the lines and transformers at Substation can carry. qMvar is in Mvar per step, so 200 kvar is 0.2."],
    ["generator in kW", "generators", "Power plant", { pMw: times(1000) }, "5000 kW is 5."],
    ["reactive limit in kvar", "generators", "Power plant", { maxQMvar: times(1000) }, "maxQMvar is 15000, 363 times what the lines and transformers at Substation can carry. maxQMvar is in Mvar, so 15000 kvar is 15."],
    ["lower reactive limit in kvar", "generators", "Power plant", { minQMvar: -7500 }, "minQMvar is in Mvar, so 7500 kvar is 7.5."],
    ["battery in kWh", "batteries", "Mill battery", { capacityMwh: times(1000), snMva: undefined }, "capacityMwh is 100, so its highest power is 50 MW, 267 times what the lines and transformers at Mill can carry. capacityMwh is in MWh, so 100 kWh is 0.1."],
    ["battery in kWh, with a right power", "batteries", "Mill battery", { capacityMwh: times(1000) }, "capacityMwh is 100 and snMva 0.05, so it would fill up in 2,000 hours, where 1 to 10 is normal. capacityMwh is in MWh, so 100 kWh is 0.1."],
    ["battery converted to MWh twice", "batteries", "Mill battery", { capacityMwh: times(0.001) }, "capacityMwh is 0.0001, which is only 0.1 kWh. It is in MWh, so 100 kWh is 0.1."],
    ["power of a battery in kVA", "batteries", "Mill battery", { snMva: times(1000) }, "snMva is 50, 267 times what the lines and transformers at Mill can carry. snMva is in MVA, so 50 kVA is 0.05."],
    ["power of a battery in kVA, in a strong grid", "batteries", "Mill battery", { bus: "Market", snMva: times(1000) }, "capacityMwh is 0.1 and snMva 50, so it would fill up in 0.002 hours, where 1 to 10 is normal. snMva is in MVA, so 50 kVA is 0.05."],
    ["present power of a battery in kW", "batteries", "Mill battery", { pMw: times(1000) }, "pMw is -20, 107 times what the lines and transformers at Mill can carry. pMw is in MW, so 20 kW is 0.02."],
    ["efficiency of a battery as a share", "batteries", "Mill battery", { efficiencyPercent: times(0.01) }, "efficiencyPercent is 0.9. It is in percent, so a share of 0.9 is 90."],
    ["held voltage in kV", "generators", "Power plant", { vmPu: 20.2 }, "20.2 kV is 1.01."],
    ["held voltage in percent", "externalGrids", "Supply", { vmPu: times(100) }, "vmPu is 102. It is a share of the bus voltage"],
  ])("%s", (_mistake, list, name, change, says) => {
    const about = messagesFor(town(list, name, change)).filter((message) => message.includes(`"${name}"`));
    expect(about.join("\n")).toContain(says);
  });

  test("length in m at 110 kV, where the number alone could be right", () => {
    const cable = { name: "Cable", fromBus: "A", toBus: "B", rOhmPerKm: 0.0366, xOhmPerKm: 0.119, cNfPerKm: 188 };
    const grid = (lengthKm: number) => ({
      buses: [{ name: "A", vnKv: 110 }, { name: "B", vnKv: 110 }], externalGrids: [{ bus: "A" }], lines: [{ ...cable, lengthKm }],
    });
    expect(messagesFor(grid(800))[0]).toBe('Line "Cable": lengthKm is 800, too long for 110 kV. It is in km, so 800 m is 0.8.');
    expect(messagesFor(grid(0.8))).toEqual([]);
  });

  test("impedance of the whole line on short cables, where every value looks normal by itself", () => {
    const cable = (name: string, lengthKm: number, factor: number) => ({
      ...TOWN.lines[1], name, lengthKm, rOhmPerKm: times(factor)(0.206), xOhmPerKm: times(factor)(0.116),
    });
    const grid = (cables: object[]) => ({ ...TOWN, lines: [TOWN.lines[0], ...cables, TOWN.lines[2]], switches: [] });
    expect(messagesFor(grid([cable("A", 0.6, 0.6), cable("B", 1.4, 1.4), cable("C", 2.5, 2.5)]))).toEqual([
      'Line "A", Line "B" and Line "C": rOhmPerKm and xOhmPerKm grow with the length, like values of the whole line. They belong to one km, so 0.1236 ohm over 0.6 km is 0.206.',
    ]);
    expect(messagesFor(grid([cable("A", 0.6, 1), cable("B", 1.4, 1), cable("C", 2.5, 1)]))).toEqual([]);
  });

  test("everything in the smaller unit, so that no wrong value can be compared with a right one", () => {
    const all = (list: keyof Lists, ...fields: string[]) => ({
      [list]: TOWN[list].map((item: Record<string, unknown>) => ({
        ...item, ...Object.fromEntries(fields.flatMap((field) => (field in item ? [[field, Number(item[field]) * 1000]] : []))),
      })),
    });
    const messages = messagesFor({
      ...TOWN, ...all("lines", "maxIKa", "lengthKm"), ...all("transformers", "snMva", "pfeKw"),
      ...all("loads", "pMw", "qMvar"), ...all("staticGenerators", "pMw"), ...all("generators", "pMw"), ...all("shunts", "qMvar"),
    }).join("\n");
    const units = ["470 A is 0.47", "8000 m is 8", "400 kVA is 0.4", "25000 kVA is 25", "4000 kW is 4", "50 kW is 0.05", "3000 kW is 3", "5000 kW is 5", "1000 kvar is 1"];
    expect(units.filter((text) => !messages.includes(text))).toEqual([]);
  });

  test.each([
    ["a transformer that is rated in kVA", "transformers", "Local transformer", { snMva: 400 }, "400 kVA is 0.4."],
    ["a transformer with df in percent", "transformers", "Local transformer", { df: 90 }, "90% is 0.9."],
    ["a line with df in percent", "lines", "Street cable", { df: 90 }, "90% is 0.9."],
  ] as const)("a load in kW next to %s, which seems able to carry it", (_what, list, name, change, says) => {
    const messages = messagesFor({ ...(town(list, name, change) as object), loads: [{ bus: "Station", pMw: 50 }] }).join("\n");
    expect(messages).toContain(says);
    expect(messages).toContain("pMw is 50, a current of 72.2 kA at 0.4 kV. pMw is in MW, so 50 kW is 0.05.");
  });

  test("frequency in rad/s", () => {
    expect(messagesFor({ ...TOWN, frequencyHz: 314 })).toContain("The network: frequencyHz is 314, where 50 or 60 is normal.");
  });
});

describe("a wrong connection is caught, with the cause", () => {
  test.each<[mistake: string, list: keyof Lists, name: string, change: Change, says: string | RegExp]>([
    ["line between voltage levels", "lines", "Solar cable", { toBus: "Station" }, "it joins Market (20 kV) and Station (0.4 kV). That takes a transformer"],
    ["wrong voltage at one bus", "buses", "Solar park", { vnKv: 10 }, "one of them has the wrong vnKv."],
    ["phase voltage in place of line voltage", "buses", "Station", { vnKv: 0.23 }, "vnLvKv is 0.4, but lvBus Station has 0.23 kV."],
    ["transformer the wrong way round", "transformers", "Local transformer", { hvBus: "Station", lvBus: "Market" }, "hvBus and lvBus look swapped."],
    ["rated voltages the wrong way round", "transformers", "Local transformer", { vnHvKv: 0.4, vnLvKv: 20 }, "vnHvKv and vnLvKv look swapped."],
    ["transformer for another voltage", "transformers", "Local transformer", { vnHvKv: 10 }, "vnHvKv is 10, but hvBus Market has 20 kV."],
    ["transformer for a slightly different voltage", "transformers", "Local transformer", { vnLvKv: 0.48 }, "vnLvKv is 0.48, 20% off the 0.4 kV of its bus."],
    ["neutral tap position left out", "transformers", "Main transformer", { tapPos: 8, tapNeutral: undefined, tapMin: 1, tapMax: 19 }, "tapNeutral is 0, not between tapMin 1 and tapMax 19."],
    ["tap position far too high", "transformers", "Main transformer", { tapPos: 25, tapMax: 30 }, "tapPos 25 changes the voltage by 37.5%."],
    ["line left out of service", "lines", "Street cable", { inService: false }, 'Bus "Mill": no voltage, because this is cut off from every external grid. 0.05 MW of load there gets no power.'],
    ["solar power with the sign of a load", "staticGenerators", "Solar", { pMw: -3 }, "it draws power. Power fed in is positive."],
    ["switch left open", "switches", "Solar switch", { closed: false }, 'Bus "Solar park": no voltage, because this is cut off from every external grid.'],
    ["switch at the wrong end", "switches", "Solar switch", { bus: "Mill" }, 'bus is Mill, but Line "Solar cable" connects Market and Solar park.'],
    ["switch between voltage levels", "switches", "Solar switch", { line: undefined, toBus: "Station" }, "it joins Market (20 kV) and Station (0.4 kV). That takes a transformer"],
    ["low-voltage cable at 20 kV", "lines", "Solar cable", { stdType: "NAYY 4x150 SE" }, 'stdType "NAYY 4x150 SE" is made for 1 kV, but the line has 20 kV.'],
  ])("%s", (_mistake, list, name, change, says) => {
    expect(messagesFor(town(list, name, change)).join("\n")).toMatch(says);
  });

  const second = { ...TOWN.transformers[1], name: "Second transformer" };
  test("transformers in parallel with different phase shifts", () => {
    const messages = messagesFor({ ...TOWN, transformers: [...TOWN.transformers, { ...second, shiftDegree: 0 }] });
    expect(messages[0]).toBe(
      'Transformer "Second transformer": shiftDegree is 0, but Transformer "Local transformer" next to it has 150. That would drive a huge current. Transformers in parallel need the same shiftDegree.',
    );
    expect(messagesFor({ ...TOWN, transformers: [...TOWN.transformers, second] })).toEqual([]);
  });

  test("an external grid that ignores the phase shift in between", () => {
    const grid = (vaDegree: number) => ({ ...TOWN, externalGrids: [...TOWN.externalGrids, { bus: "Market", vmPu: 1, vaDegree }] });
    expect(messagesFor(grid(0)).join("\n")).toContain("vaDegree of external grids includes the shift between them");
    expect(messagesFor(grid(-150))).toEqual([]);
  });

  test("a line that closes a loop between transformers with different phase shifts", () => {
    const messages = messagesFor({
      ...TOWN,
      buses: [...TOWN.buses, { name: "Other station", vnKv: 0.4 }],
      transformers: [...TOWN.transformers, { ...second, lvBus: "Other station", shiftDegree: 330 }],
      lines: [...TOWN.lines, { ...TOWN.lines[2], name: "Tie", fromBus: "Station", toBus: "Other station" }],
    });
    expect(messages.join("\n")).toMatch(/^Line "Tie": the phase shifts do not add up in the loop it closes, 180 degrees are left over\./);
  });

  test("standard lines in a 60 Hz grid", () => {
    const line = { name: "Solar cable", fromBus: "Market", toBus: "Solar park", lengthKm: 4.5, stdType: "NA2XS2Y 1x150 RM/25 12/20 kV" };
    const grid = (changes: object) => ({ ...TOWN, frequencyHz: 60, lines: [TOWN.lines[0], { ...line, ...changes }, TOWN.lines[2]] });
    expect(messagesFor(grid({}))).toEqual([
      'Line "Solar cable": stdType "NA2XS2Y 1x150 RM/25 12/20 kV" is for 50 Hz. At 60 Hz, xOhmPerKm is 0.1392.',
    ]);
    expect(messagesFor(grid({ xOhmPerKm: 0.1392 }))).toEqual([]);
  });
});

describe("results that no real grid would show", () => {
  const lineOf = (lengthKm: number) => TOWN.lines.map((line, i) => (i === 0 ? { ...line, lengthKm } : line));

  test("a voltage that is far too low", () => {
    const messages = messagesFor({ ...TOWN, lines: lineOf(45), loads: [{ bus: "Market", pMw: 6, qMvar: 2.1 }], staticGenerators: [] });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(
      /^Bus "[\w ]+": 0\.\d+ pu is far below what a real grid runs at\. Also below 0\.8 pu: Bus .* The largest voltage difference is 0\.\d+ pu, across Line "Overhead line"\.$/,
    );
  });

  test("the lowest voltage first, also with a dead bus in the list", () => {
    const line = { rOhmPerKm: 0.194, xOhmPerKm: 0.337, cNfPerKm: 11 };
    const messages = messagesFor({
      buses: ["Low", "Dead", "Lowest", "Grid"].map((name) => ({ name, vnKv: 20 })),
      externalGrids: [{ bus: "Grid" }],
      lines: [{ fromBus: "Grid", toBus: "Low", lengthKm: 20, ...line }, { fromBus: "Low", toBus: "Lowest", lengthKm: 4, ...line }],
      loads: [{ bus: "Lowest", pMw: 13 }],
    });
    expect(messages[0]).toMatch(/^Bus "Dead": no voltage/);
    expect(messages[1]).toMatch(/^Bus "Lowest": 0\.\d+ pu is far below what a real grid runs at\. Also below 0\.8 pu: Bus "Low"\./);
  });

  test("a voltage that is far too high", () => {
    const generators = [{ bus: "Substation", pMw: 5, vmPu: 1.01 }];
    const staticGenerators = [{ bus: "Solar park", pMw: 14, qMvar: 5 }];
    const messages = messagesFor({ ...TOWN, lines: lineOf(30), loads: [], generators, staticGenerators });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^Bus "Solar park": 1\.\d+ pu is far above what a real grid runs at\..* across Line "Overhead line"\.$/);
  });

  test("equipment loaded to many times its limit", () => {
    const small = town("transformers", "Local transformer", { snMva: 0.05, pfeKw: 0.2, i0Percent: 0.5 }) as object;
    expect(messagesFor({ ...small, loads: [{ bus: "Station", pMw: 0.26 }] })).toEqual([
      expect.stringMatching(/^Transformer "Local transformer": 5\d\d% loaded\. Check its rating and the power that flows through it\.$/),
    ]);
  });

  test("the highest loading first, and the others without a value", () => {
    const [near, far] = [{ maxIKa: 0.02 }, { maxIKa: 0.015 }].map((limit) => ({ ...TOWN.lines[1], lengthKm: 0.1, ...limit }));
    const messages = messagesFor({
      buses: ["Grid", "Near", "Far"].map((name) => ({ name, vnKv: 20 })),
      externalGrids: [{ bus: "Grid" }],
      lines: [{ ...near, name: "First", fromBus: "Grid", toBus: "Near" }, { ...far, name: "Second", fromBus: "Near", toBus: "Far" }],
      loads: [{ bus: "Far", pMw: 4 }],
    }).filter((message) => message.includes("loaded"));
    expect(messages).toEqual([
      expect.stringMatching(/^Line "Second": 7\d\d% loaded\. Check its rating and the power that flows through it\. Also above 500%: Line "First"\.$/),
    ]);
  });
});

describe("a grid that is converted from per unit", () => {
  const ohm = 110 ** 2 / 100;
  const line = (fromBus: string, toBus: string) => ({ fromBus, toBus, lengthKm: 1, rOhmPerKm: 0.02 * ohm, xOhmPerKm: 0.06 * ohm, cNfPerKm: 90 });
  const rated = { hvBus: "B", lvBus: "D", vnHvKv: 110, vnLvKv: 20, vkrPercent: 0, i0Percent: 0, pfeKw: 0 };
  const grid = (transformer: object, load: object = { bus: "D", pMw: 10 }) => ({
    buses: ["A", "B", "C", "D"].map((name) => ({ name, vnKv: name === "D" ? 20 : 110 })),
    externalGrids: [{ bus: "A" }],
    lines: [line("A", "B"), line("B", "C"), line("C", "A")],
    transformers: [{ ...rated, name: "Transformer", ...transformer }],
    loads: [load],
  });
  /** With a limit in place of a rating, the other values do not have to fit it. */
  const unusual = { snMva: 700, vkPercent: 75, tapSide: "hv", tapStepPercent: 0.05, tapPos: 3 };

  test("can have unusual values", () => {
    expect(messagesFor(grid(unusual))).toEqual([]);
    expect(messagesFor(grid(unusual, { bus: "B", pMw: -900, qMvar: 1200, scaling: 0.01 }))).toEqual([]);
    expect(messagesFor({ ...grid(unusual), lines: grid(unusual).lines.map((item) => ({ ...item, lengthKm: 2 })) })).not.toEqual([]);
  });

  test("names them if there is no solution", () => {
    const result = runPowerFlow(Network.fromJSON(grid(unusual, { name: "Works", bus: "D", pMw: 4200 }) as GridInput));
    expect(result).toMatchObject({
      converged: false,
      reason: expect.stringContaining('Probable cause: Load "Works": pMw is 4200, 6 times what the lines and transformers at D can carry.'),
    });
    expect(result.warnings.join("\n")).toContain('Transformer "Transformer": vkPercent is 75, where 4 to 20 is normal.');
  });

  test("still has short-circuit voltages in percent", () => {
    expect(messagesFor(grid({ snMva: 100, vkPercent: 0.2091 }))).toEqual([
      'Transformer "Transformer": vkPercent is 0.2091, where 4 to 20 is normal. It is in percent, so a share of 0.2091 is 20.91.',
    ]);
  });

  test("is also one if it is small and says so with its circuit", () => {
    const small = { ...grid({ snMva: 9999, vkPercent: 900 }), lines: [line("A", "B")], buses: grid({}).buses.filter(({ name }) => name !== "C") };
    expect(messagesFor(small).join()).toContain("xOhmPerKm is 7.26");
    expect(messagesFor({ ...small, transformerModel: "pi" })).toEqual([]);
  });
});

describe("the checks", () => {
  test("shorten a mistake that is everywhere", () => {
    const buses = Array.from({ length: 12 }, (_, i) => ({ name: `Station ${i}`, vnKv: 20 }));
    const lines = buses.slice(1).map((bus, i) => ({ ...TOWN.lines[1], name: undefined, fromBus: buses[i].name, toBus: bus.name, maxIKa: 319 }));
    expect(messagesFor({ buses, externalGrids: [{ bus: "Station 0" }], lines })).toEqual([
      "Line 0 (Station 0 to Station 1): maxIKa is 319. It is in kA, so 319 A is 0.319. The same goes for Line 1 (Station 1 to Station 2), Line 2 (Station 2 to Station 3), Line 3 (Station 3 to Station 4), Line 4 (Station 4 to Station 5), Line 5 (Station 5 to Station 6) and 5 more.",
    ]);
  });

  test("do not say that others have the same values if they have not", () => {
    const buses = Array.from({ length: 9 }, (_, i) => ({ name: `Station ${i}`, vnKv: 20 }));
    const lines = buses.slice(1).map((bus, i) => {
      return { ...TOWN.lines[1], name: `L${i}`, fromBus: buses[i].name, toBus: bus.name, maxIKa: i < 2 ? 319 : 250 + i };
    });
    const [message, ...more] = messagesFor({ buses, externalGrids: [{ bus: "Station 0" }], lines });
    expect(more).toEqual([]);
    expect(message).toBe(
      'Line "L0": maxIKa is 319. It is in kA, so 319 A is 0.319. The same goes for Line "L1". Others have the same problem with other values: Line "L2", Line "L3", Line "L4", Line "L5", Line "L6" and Line "L7".',
    );
  });

  test("accept a number that stands for no reactive limit", () => {
    expect(messagesFor(town("generators", "Power plant", { minQMvar: -9999, maxQMvar: 1e9 }))).toEqual([]);
  });

  test("ignore equipment that is out of service", () => {
    const spare = { ...TOWN.lines[1], name: "Spare", toBus: "Station", maxIKa: 319, inService: false };
    expect(messagesFor({ ...TOWN, lines: [...TOWN.lines, spare] })).toEqual([]);
  });

  test("accept a large load next to an external grid, and one that is scaled down", () => {
    const loads = [{ bus: "National grid", pMw: 400 }, { bus: "Market", pMw: 400, scaling: 0.01 }];
    expect(messagesFor({ ...TOWN, loads })).toEqual([]);
  });

  test("can be switched off", () => {
    const network = Network.fromJSON(town("lines", "Solar cable", { toBus: "Station", maxIKa: 319 }) as GridInput);
    expect(() => runPowerFlow(network)).toThrow(NetworkError);
    expect(runPowerFlow(network, { checks: false }).warnings).toEqual([]);
  });
});
