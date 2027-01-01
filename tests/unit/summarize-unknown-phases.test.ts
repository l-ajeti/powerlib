import { describe, expect, test } from "vitest";
import {
  type BusId, type GridInput, Network, type Phase, type PowerFlowResult, type Profiles, runPowerFlow, runTimeSeries, runUnknownPhases,
  summarizeTimeSeries, summarizeUnknownPhases, summarizeVariants, summarizeVariantsOnPhases, summarizeVariantsOverTime,
  type UnknownPhasesOptions, type UnknownPhasesResult, type VariantOnPhases,
} from "../../src/index.ts";

const PHASES = ["L1", "L2", "L3"] as const;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Everyone is at home from 18:00 to 22:00, but not with the same power, and the sun is highest at 12:00. */
const DAY: Profiles = {
  values: {
    home: HOURS.map((hour) => (hour >= 18 && hour < 22 ? 1 - (hour - 18) / 10 : 0.2)),
    sun: HOURS.map((hour) => Math.max(0, 1 - Math.abs(hour - 12) / 6)),
  },
  stepMinutes: 60,
};
const HOUSES = [1, 2, 3, 4, 5, 6];
const CABLE = { rOhmPerKm: 0.32, xOhmPerKm: 0.08, cNfPerKm: 0, r0OhmPerKm: 1.28, x0OhmPerKm: 0.32, maxIKa: 0.1 };
/** A street with a charger at every house and solar on some roofs. Nobody knows their phases. */
const STREET: GridInput = {
  buses: [{ name: "Station", vnKv: 20 }, { name: "Busbar", vnKv: 0.4 }, ...HOUSES.map((house) => ({ name: `House ${house}`, vnKv: 0.4 }))],
  externalGrids: [{ name: "Grid", bus: "Station" }],
  transformers: [{ name: "T1", hvBus: "Station", lvBus: "Busbar", stdType: "0.25 MVA 20/0.4 kV", vectorGroup: "Dyn5" }],
  lines: HOUSES.map((house) => ({
    name: `Cable ${house}`, fromBus: house === 1 ? "Busbar" : `House ${house - 1}`, toBus: `House ${house}`, lengthKm: 0.1, ...CABLE,
  })),
  loads: HOUSES.map((house) => ({ name: `Charger ${house}`, bus: `House ${house}`, pMw: 0.0037, phase: "unknown", profile: "home" })),
  staticGenerators: [2, 4, 6].map((house) => ({ name: `Roof ${house}`, bus: `House ${house}`, pMw: 0.0046, phase: "unknown", profile: "sun" })),
};
const NO_SUN: GridInput = { ...STREET, staticGenerators: [] };
const draw = (grid: GridInput, options: UnknownPhasesOptions = {}): UnknownPhasesResult =>
  runUnknownPhases(Network.fromJSON(grid), { draws: 40, ...options });
const overDay = { profiles: DAY };

/** The rows of the table whose title starts with a word, by their first cell. */
function table(text: string, start: string): Map<string, string[]> {
  const lines = text.split("\n");
  const first = lines.findIndex((one) => one.startsWith(start));
  const length = lines.slice(first).findIndex((one) => !one.includes(" | "));
  return new Map(lines.slice(first, length < 0 ? undefined : first + length).map((row) => row.split(" | ")).map(([name, ...cells]) => [name, cells]));
}
const line = (text: string, start: string): string | undefined => text.split("\n").find((one) => one.startsWith(start));

interface Found {
  readonly value: number;
  readonly cell: string;
}
/** The cells of a row, from a calculation of this grid alone. */
type Cells = readonly [lowest: Found, highest: Found, line: Found, transformer: Found, uneven: Found];
/** Over a day, it also says when, in the same words as the other answers about a day. */
const inPlace = (phase: Phase | "neutral" | undefined, hour?: number): string => {
  if (hour !== undefined) return `${phase === undefined ? "" : ` (${phase})`} at ${String(hour).padStart(2, "0")}:00`;
  return phase === undefined ? "" : phase === "neutral" ? " in the neutral" : ` on ${phase}`;
};
const inTable = (vmPu: number, network: Network, id: BusId, phase: Phase | undefined, hour?: number): Found => {
  const { name, vnKv } = network.buses.get(id);
  const unit = vnKv === 0.4 ? `${(230 * vmPu).toFixed(0)} V` : `${Number((vmPu * vnKv).toPrecision(4))} kV`;
  // The external grid keeps its voltage all day, so no hour stands out.
  return { value: vmPu, cell: `${vmPu.toFixed(4)} (${unit}) ${name}${name === "Station" ? "" : inPlace(phase, hour)}` };
};
const highestOf = (all: readonly Found[]): Found => all.reduce((most, one) => (one.value > most.value + 1e-9 ? one : most));

function cellsNow(network: Network, result: PowerFlowResult = runPowerFlow(network), hour?: number): Cells {
  if (!result.converged) throw new Error(result.reason);
  const voltages = result.buses.flatMap(({ id, vmPu, phases }) => {
    const each = PHASES.map((phase) => phases?.[phase].vmPu ?? vmPu);
    const isEven = Math.max(...each) - Math.min(...each) < 1e-6;
    return each.map((value, i) => inTable(value, network, id, isEven ? undefined : PHASES[i], hour));
  });
  const loading = (what: string, one: typeof result.lines[number] | typeof result.transformers[number]): Found => {
    const { loadingPercent: value = NaN, name, phases } = one;
    const each = PHASES.map((phase) => phases?.[phase].loadingPercent ?? value);
    const isEven = Math.max(...each, value) - Math.min(...each) < 0.05;
    const phase = Math.max(...each) < value * (1 - 1e-6) ? "neutral" : PHASES[each.indexOf(Math.max(...each))];
    return { value, cell: `${value.toFixed(1)} ${what} "${name}"${inPlace(isEven ? undefined : phase, hour)}` };
  };
  return [
    voltages.reduce((least, one) => (one.value < least.value - 1e-9 ? one : least)), highestOf(voltages),
    highestOf(result.lines.map((one) => loading("Line", one))), highestOf(result.transformers.map((one) => loading("Transformer", one))),
    highestOf(result.buses.map(({ id, unbalancePercent: value = 0 }) => {
      return { value, cell: value < 1e-6 ? "0" : `${value.toFixed(2)} ${network.buses.get(id).name}${inPlace(undefined, hour)}` };
    })),
  ];
}
/** The worst one of each column. A lower voltage is worse in the first one. */
const worstOf = (rows: readonly Cells[]): Cells =>
  rows[0].map((_, i) => rows.map((row) => row[i]).reduce((worst, one) => ((i === 0 ? one.value < worst.value - 1e-9 : one.value > worst.value + 1e-9) ? one : worst))) as unknown as Cells;
/** The same over the whole day. */
const cellsOver = (network: Network, profiles: Profiles): Cells => {
  const result = runTimeSeries(network, { profiles });
  return worstOf(HOURS.map((hour) => cellsNow(network, result.resultAt(hour), hour)));
};
/** The cells that 95 of 100 draws are no worse than. */
const nineteenOf20 = (rows: readonly Cells[]): string[] =>
  rows[0].map((_, i) => {
    const sorted = rows.map((row) => row[i]).sort((a, b) => (i === 0 ? b.value - a.value : a.value - b.value));
    return sorted[Math.ceil(0.95 * rows.length) - 1].cell;
  });
const textsIn = (cells: Cells): string[] => cells.map(({ cell }) => cell);
/** The numbers in some cells, which do not say which of two equal places it is. */
const numbersIn = (cells: readonly string[]): string[] => cells.map((cell) => cell.split(" ")[0]);

/** The grid with all loads on one phase and all generation on another, together with batteries that have a phase of their own. */
const onOne = ({ loads = [], staticGenerators = [], batteries = [], ...grid }: GridInput, load: Phase, sun: Phase): Network =>
  Network.fromJSON({
    ...grid, loads: loads.map((item) => ({ ...item, phase: load })), staticGenerators: staticGenerators.map((item) => ({ ...item, phase: sun })),
    batteries: batteries.map((item) => (item.phase === undefined ? item : { ...item, phase: sun })),
  });
/** Two batteries that have a phase of their own, and one on that of its roof. */
const BATTERIES: GridInput["batteries"] = [
  { bus: "House 1", capacityMwh: 0.01, pMw: 0.003, phase: "unknown" }, { bus: "House 3", capacityMwh: 0.01, pMw: 0.003, phase: "unknown" },
  { bus: "House 4", capacityMwh: 0.01, pMw: -0.002 },
];

describe("what unknown phases can lead to", () => {
  const TITLE = ["lowest voltage pu", "highest voltage pu", "busiest line %", "busiest transformer %", "most uneven bus %"];
  const ALL_ON_ONE = "all loads on one phase, and all generation on one";

  test.each<[string, UnknownPhasesOptions, (network: Network) => Cells]>([
    ["at one moment", {}, (network) => cellsNow(network)],
    ["over time", overDay, (network) => cellsOver(network, DAY)],
  ])("is in one table %s, and all its numbers are those of full calculations", (_, options, cellsOf) => {
    const result = draw(STREET, options);
    const rows = table(summarizeUnknownPhases(result), "phases | ");
    expect([...rows.keys()]).toEqual([
      "phases", "95 of 100 draws are no worse than this", "a typical draw", "the worst draw", "phases in turn along each street",
      ALL_ON_ONE, "spread evenly over all three phases",
    ]);
    expect(rows.get("phases")).toEqual(TITLE);
    const draws = result.draws.map(({ network }) => cellsOf(network));
    expect(rows.get("a typical draw")).toEqual(textsIn(cellsOf(result.typical.network)));
    expect(rows.get("phases in turn along each street")).toEqual(textsIn(cellsOf(result.inTurn.network)));
    expect(rows.get("spread evenly over all three phases")).toEqual(textsIn(cellsOf(result.evenly.network)));
    expect(numbersIn(rows.get("the worst draw")!)).toEqual(numbersIn(textsIn(worstOf(draws))));
    expect(numbersIn(rows.get("95 of 100 draws are no worse than this")!)).toEqual(numbersIn(nineteenOf20(draws)));
    const together = worstOf(PHASES.flatMap((load) => PHASES.map((sun) => cellsOf(onOne(STREET, load, sun)))));
    expect(numbersIn(rows.get(ALL_ON_ONE)!)).toEqual(numbersIn(textsIn(together)));
  });

  // Two of three answers of models said that the voltage is lowest on winter evenings. In the worst draw, it was at midday in April.
  test("says when each of the worst values comes up, if it is about a year", () => {
    const values = { home: HOURS.map((hour) => (hour === 13 ? 1 : 0.1)), sun: HOURS.map((hour) => (hour === 13 ? 1 : 0)) };
    const result = draw(STREET, { profiles: { values, stepMinutes: 60, start: "2025-04-01" } });
    for (const row of ["95 of 100", "a typical draw", "the worst draw", "phases in turn", ALL_ON_ONE]) {
      const cells = line(summarizeUnknownPhases(result), row)!.split(" | ").slice(1);
      for (const cell of cells) expect(cell).toMatch(/^[\d.]+ .* on 2025-04-01 13:00$/);
      expect(cells[0]).toMatch(/^0\.\d{4} \(\d{3} V\) House \d \(L[123]\) on /);
    }
    const evenly = line(summarizeUnknownPhases(draw(NO_SUN, overDay)), "spread evenly")!.split(" | ");
    expect(evenly[1]).toMatch(/^0\.\d{4} \(\d{3} V\) House 6 at 18:00$/);
    expect(evenly[2]).toBe("1.0000 (20 kV) Station");
  });

  test("says what was drawn, and how many draws are beyond a limit", () => {
    const limits = { vmLowerPu: 0.95, vmUpperPu: 1.005, loadingPercent: 30, unbalancePercent: 0.8 };
    const result = draw(STREET, { limits });
    const text = summarizeUnknownPhases(result);
    expect(text).toMatch(/^Solved, no warnings\.\n\nThe phases of 6 loads and 3 static generators are unknown, so they were drawn by chance 40 times\. These are the worst values anywhere in the grid:\nphases \| /);
    const draws = result.draws.map(({ network }) => cellsNow(network));
    const count = (isBeyond: (cells: Cells) => boolean): number => draws.filter(isBeyond).length;
    const counts = [
      count(([{ value }]) => value < 0.95), count(([, { value }]) => value > 1.005),
      count(([, , one, other]) => Math.max(one.value, other.value) > 30), count(([, , , , { value }]) => value > 0.8),
    ];
    for (const one of counts) expect(one).toBeGreaterThan(0);
    expect(line(text, "Draws")).toBe(
      `Draws beyond a limit, out of 40: ${counts[0]} below 0.95 pu, ${counts[1]} above 1.005 pu, ${counts[2]} above 30% loading, ${counts[3]} more than 0.8% uneven.`,
    );
    expect(summarizeUnknownPhases(draw(STREET, overDay))).toContain(" drawn by chance 40 times. These are the worst values anywhere in the grid at any time:\n");
  });

  test("counts in thousands, and knows a single charger", () => {
    const one: GridInput = { ...NO_SUN, loads: [NO_SUN.loads![5]] };
    const text = summarizeUnknownPhases(runUnknownPhases(Network.fromJSON(one), { limits: { vmUpperPu: 0.95 } }));
    expect(text).toContain("The phase of 1 load is unknown, so it was drawn by chance 1,000 times.");
    expect(text).toContain("out of 1,000: 0 below 0.9 pu, 1,000 above 0.95 pu,");
    expect(text).toContain("\nall on the same phase | ");
  });

  test.each<[string, GridInput, string, string]>([
    [
      "loads and generation", { ...STREET, batteries: BATTERIES }, "The phases of 6 loads, 3 static generators and 2 batteries are unknown",
      "all loads on one phase, and all generation and batteries on one",
    ],
    [
      "loads", { ...NO_SUN, batteries: BATTERIES }, "The phases of 6 loads and 2 batteries are unknown",
      "all loads on one phase, and all batteries on one",
    ],
    [
      "generation", { ...STREET, loads: [], batteries: BATTERIES }, "The phases of 3 static generators and 2 batteries are unknown",
      "all on the same phase",
    ],
    ["nothing else", { ...NO_SUN, loads: [], batteries: BATTERIES.slice(1) }, "The phase of 1 battery is unknown", "all on the same phase"],
  ])("counts the batteries with a phase of their own next to %s", (_, grid, who, allOnOne) => {
    const text = summarizeUnknownPhases(draw(grid));
    expect(text).toContain(`\n\n${who}, so `);
    const rows = table(text, "phases | ");
    expect([...rows.keys()].at(-2)).toBe(allOnOne);
    const together = worstOf(PHASES.flatMap((load) => PHASES.map((sun) => cellsNow(onOne(grid, load, sun)))));
    expect(numbersIn(rows.get(allOnOne)!)).toEqual(numbersIn(textsIn(together)));
  });

  test("repeats warnings at the top, and what was assumed below the table", () => {
    const heavy: GridInput = {
      ...NO_SUN, loads: NO_SUN.loads!.map((load) => ({ ...load, pMw: 0.011 })),
      lines: STREET.lines!.map(({ r0OhmPerKm: _r0, x0OhmPerKm: _x0, ...others }) => others),
    };
    const result = draw(heavy);
    const [warnings, rest] = summarizeUnknownPhases(result).split("\n\nThe phases of ");
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(warnings).toBe(["Solved, but check this before you trust the numbers:", ...result.warnings.map((text) => `- ${text}`)].join("\n"));
    expect(result.assumptions).toHaveLength(1);
    expect(rest).toMatch(/uneven\.\n\nAssumed, because the grid does not say it:\n- 100 as neutralPercent, .* the voltages are worse\.\n- 1 pu is 230 V to the neutral.*$/);
    expect(summarizeUnknownPhases(draw(STREET, { profiles: { ...DAY, notes: ["From a meter."] } }))).toMatch(
      /uneven\.\n\nAssumed about the grid and the values over time:\n- /,
    );
  });

  test("puts draws without a solution first, which count as the worst ones", () => {
    const tooMuch: GridInput = { ...NO_SUN, loads: NO_SUN.loads!.map((load) => ({ ...load, pMw: 0.0172 })) };
    const now = draw(tooMuch);
    expect(now.drawsWithoutSolution).toBeGreaterThan(2);
    expect(now.drawsWithoutSolution).toBeLessThan(38);
    const text = summarizeUnknownPhases(now);
    expect(text).toMatch(new RegExp(
      `^Solved, but check this before you trust the numbers:\\n- No solution in ${now.drawsWithoutSolution} of 40 draws, because the grid cannot carry so much on one phase\\. They count as the worst draws\\.\\n`,
    ));
    expect(table(text, "phases | ").get("the worst draw")).toEqual(["no solution", "-", "-", "-", "-"]);
    expect(table(text, "phases | ").get("a typical draw")![0]).toMatch(/^0\.\d{4} \(\d+ V\) House 6 on L\d$/);
    const day = draw(tooMuch, overDay);
    expect(summarizeUnknownPhases(day)).toContain(`\n- No solution at some moment in ${day.drawsWithoutSolution} of 40 draws, because `);
  });

  test("says so if not even an even spread has a solution", () => {
    const tooMuch: GridInput = { ...NO_SUN, loads: NO_SUN.loads!.map((load) => ({ ...load, pMw: 0.12 })) };
    const why = "Even if everything is spread evenly, there is no solution, so the unknown phases were not drawn.";
    const now = draw(tooMuch);
    expect(summarizeUnknownPhases(now)).toBe(why);
    const inFull = runPowerFlow(now.evenly.network);
    expect(summarizeUnknownPhases(now, { inFull })).toMatch(/^.* were not drawn\. This is the even spread:\nNo solution\. /);
    const day = draw(tooMuch, overDay);
    const text = summarizeUnknownPhases(day, { inFull: runTimeSeries(day.evenly.network, overDay) });
    expect(text).toMatch(/ This is the even spread:\nSolved only in part, but check this before you trust the numbers:\n- No solution in \d+ of 24 hours, /);
  });
});

describe("the typical draw in full", () => {
  /** Everything in the usual answer but the first lines and what was assumed, which are about all draws. */
  const withoutStart = (usual: string): string => usual.split("\n").slice(2).join("\n").replace(/\n\nAssumed[^]*?(?=\n\n|$)/, "");

  test("adds everything about that one, without saying anything twice", () => {
    const result = draw(STREET);
    const usual = runPowerFlow(result.typical.network);
    const text = summarizeUnknownPhases(result, { inFull: usual });
    const [all, full] = text.split("\n\nThe typical draw in full:\n");
    expect(all).toBe(summarizeUnknownPhases(result));
    expect(full).toMatch(/^Voltage: from 0\.\d+ pu \(\d+ V\) at House \d on L\d to /);
    for (const start of ["Loading", "Phases", "Losses", "External grid"]) expect(line(full, start)).toBeDefined();
    expect(full).toContain("\n\nbus, voltage pu on L1, on L2, on L3, unevenness %, ");
    expect(text.match(/Solved/g)).toHaveLength(1);
  });

  test("adds the hours and the energy over time", () => {
    const limits = { unbalancePercent: 0.1 };
    const result = draw(STREET, { ...overDay, limits });
    const inFull = runTimeSeries(result.typical.network, { ...overDay, limits });
    const show = ["buses"];
    const [, full] = summarizeUnknownPhases(result, { inFull, show }).split("\n\nThe typical draw in full:\n");
    expect(full).toBe(withoutStart(summarizeTimeSeries(inFull, { show })));
    expect(line(full, "Phases")).toContain(`more than 0.1% uneven in ${inFull.hoursUnbalanced} hours: `);
    expect(line(full, "Energy")).toMatch(/^Energy: loads .* static generators .* losses /);
  });
});

describe("variants with unknown phases", () => {
  const THICK: GridInput = { ...STREET, lines: STREET.lines!.map((one) => ({ ...one, rOhmPerKm: 0.16, r0OhmPerKm: 0.64 })) };
  const KNOWN: GridInput = onOne(STREET, "L1", "L2").toJSON();
  const variant = (name: string, grid: GridInput, options: UnknownPhasesOptions, number = 7): VariantOnPhases => {
    const isKnown = grid === KNOWN;
    const drawn = isKnown ? undefined : draw(grid, options);
    const network = drawn?.draws[number].network ?? Network.fromJSON(grid);
    const { profiles, limits } = options;
    const result = profiles === undefined ? runPowerFlow(network) : runTimeSeries(network, { profiles, limits });
    return { name, notes: name === "0" ? [] : [`Made ${name}.`], network, result, drawn } as VariantOnPhases;
  };
  const titles = (text: string): string[] => [...text.matchAll(/^([A-Z9].*):\nvariant \| /gm)].map(([, title]) => title);

  test.each<[string, UnknownPhasesOptions]>([["at one moment", {}], ["over time", overDay]])("share their tables %s", (_, options) => {
    const all = [variant("0", STREET, options), variant("thick", THICK, options), variant("known", KNOWN, options)];
    const text = summarizeVariantsOnPhases(all);
    expect(text).toMatch(/^(Check this [^]*\n\n)?Variant 0 and thick: The phases of 6 loads and 3 static generators are unknown, so they were drawn by chance 40 times\.\nVariant known: All phases are known, so there is only a row in the first table\.\n\nEquipment with the same name /);
    expect(titles(text)).toEqual([
      "95 of 100 draws are no worse than this", "The worst draw", "Phases in turn along each street",
      "All loads on one phase, and all generation on one", "Spread evenly over all three phases",
      ...(options.profiles === undefined ? ["A typical draw in full, the same one in every variant"] : []),
    ]);
    const parts = text.split("\n\n");
    const part = (title: string): Map<string, string[]> => table(parts.find((one) => one.startsWith(title))!, "variant | ");
    // Each row is that of the variant alone.
    const first = part("95 of 100");
    expect(first.get("variant")).toEqual([
      "lowest voltage pu", "highest voltage pu", "busiest line %", "busiest transformer %", "most uneven bus %", "draws below 0.9 pu",
      "draws above 1.1 pu", "draws above 100% loading", "draws more than 2% uneven",
    ]);
    for (const { name, drawn } of all.slice(0, 2)) {
      const own = table(summarizeUnknownPhases(drawn!), "phases | ");
      const { drawsBelow, drawsAbove, drawsOverloaded, drawsUnbalanced } = drawn!;
      const counts = [drawsBelow, drawsAbove, drawsOverloaded, drawsUnbalanced].map((count) => (count === 0 ? "0" : `${count} of 40`));
      expect(first.get(name)).toEqual([...own.get("95 of 100 draws are no worse than this")!, ...counts]);
      const inShort = own.get("the worst draw")!.map((cell, i) => (i < 2 ? cell.split(" ").slice(0, 3).join(" ") : cell.split(" ")[0]));
      expect(part("The worst draw").get(name)).toEqual(inShort);
    }
    const network = Network.fromJSON(KNOWN);
    const known = options.profiles === undefined ? cellsNow(network) : cellsOver(network, DAY);
    expect(first.get("known")).toEqual([...textsIn(known), "-", "-", "-", "-"]);
    expect(part("The worst draw").has("known")).toBe(false);
  });

  test("name batteries in the titles if only some of them have any", () => {
    const text = summarizeVariantsOnPhases([variant("0", STREET, {}), variant("batteries", { ...STREET, batteries: BATTERIES }, {})]);
    expect(text).toContain("Variant 0: The phases of 6 loads and 3 static generators are unknown, ");
    expect(text).toContain("Variant batteries: The phases of 6 loads, 3 static generators and 2 batteries are unknown, ");
    expect(titles(text)).toContain("All loads on one phase, and all generation and batteries on one");
  });

  // A model took 17 of 1,000 draws for 17%.
  test("say out of how many draws some are beyond a limit", () => {
    const limits = { vmLowerPu: 0.95, vmUpperPu: 1.005, loadingPercent: 30, unbalancePercent: 0.8 };
    const spread = variant("spread", THICK, { limits: { vmLowerPu: 0.5, vmUpperPu: 2, loadingPercent: 500, unbalancePercent: 50 } });
    const all = [variant("0", STREET, { limits }), spread];
    const first = table(summarizeVariantsOnPhases(all), "variant | lowest");
    expect(first.get("variant")!.slice(5)).toEqual([
      "draws below 0.95 pu", "draws above 1.005 pu", "draws above 30% loading", "draws more than 0.8% uneven",
    ]);
    const { drawsBelow, drawsAbove, drawsOverloaded, drawsUnbalanced } = all[0].drawn!;
    const counts = [drawsBelow, drawsAbove, drawsOverloaded, drawsUnbalanced];
    for (const count of counts) expect(count).toBeGreaterThan(0);
    expect(first.get("0")!.slice(5)).toEqual(counts.map((count) => `${count} of 40`));
    expect(first.get("spread")!.slice(5)).toEqual(["0", "0", "0", "0"]);
  });

  test("end with the usual comparison of one draw", () => {
    const now = [variant("0", STREET, {}), variant("thick", THICK, {})];
    const marker = "\n\nA typical draw in full, the same one in every variant:\n";
    const show = ["House 6"];
    const [, moment] = summarizeVariantsOnPhases(now, { show }).split(marker);
    expect(moment).toBe(summarizeVariants(now as never, { show }));
    const day = [variant("0", STREET, overDay), variant("thick", THICK, overDay)];
    expect(summarizeVariantsOnPhases(day).split(marker)[1]).toBe(summarizeVariantsOverTime(day as never));
  });

  test("put warnings at the top", () => {
    const heavy: GridInput = { ...STREET, loads: STREET.loads!.map((load) => ({ ...load, pMw: 0.012 })) };
    const text = summarizeVariantsOnPhases([variant("0", STREET, {}), variant("heavy", heavy, {})]);
    expect(text).toMatch(/^Check this before you trust the numbers:\n- Variant heavy: Load "Charger 1": it has 12 kW on a single phase\. /);
    expect(text.match(/Check this/g)).toHaveLength(1);
  });

  test("have fewer tables if there are many", () => {
    const one = variant("0", STREET, {});
    const many = (count: number): string[] => titles(summarizeVariantsOnPhases(Array.from({ length: count }, (_, i) => ({ ...one, name: `${i}` }))));
    expect(many(10)).toHaveLength(5);
    expect(many(15)).toEqual(["95 of 100 draws are no worse than this", "The worst draw", "A typical draw in full, the same one in every variant"]);
    expect(many(50)).toHaveLength(2);
  });

  test("say which one was not drawn, and how many draws have no solution", () => {
    const load = (pMw: number): GridInput => ({ ...NO_SUN, loads: NO_SUN.loads!.map((item) => ({ ...item, pMw })) });
    const broken = draw(load(0.12));
    const text = summarizeVariantsOnPhases([
      variant("some", load(0.0172), {}),
      { name: "none", notes: ["More."], network: broken.evenly.network, result: runPowerFlow(broken.evenly.network), drawn: broken },
    ]);
    expect(text).toMatch(/Variant some: The phases of 6 loads are unknown, so they were drawn by chance 40 times\. No solution in \d+ of 40 draws, because /);
    expect(text).toContain("Variant none: Even if everything is spread evenly, there is no solution, so the unknown phases were not drawn.");
    expect(table(text, "variant | lowest").get("none")).toEqual(["no solution", ...Array.from({ length: 8 }, () => "-")]);
  });

  test("say if known phases were only calculated at some moments", () => {
    const network = Network.fromJSON(KNOWN);
    const known = (every: number): VariantOnPhases =>
      ({ name: "known", notes: ["Known."], network, result: runTimeSeries(network, { ...overDay, every }) });
    const textWith = (every: number): string => summarizeVariantsOnPhases([variant("0", STREET, overDay), known(every)]);
    expect(textWith(1)).toContain("\nVariant known: All phases are known, so there is only a row in the first table.\n");
    expect(textWith(5)).toContain("\nVariant known: All phases are known, so there is only a row in the first table, from one step in 5.\n");
  });

  test("find the busiest of all transformers, also of those with three windings", () => {
    /** The same street behind another transformer, which also feeds a factory. */
    const behind = (grid: GridInput): GridInput => ({
      ...grid,
      buses: [{ name: "City", vnKv: 110 }, { name: "Factory", vnKv: 10 }, ...grid.buses!],
      externalGrids: [{ name: "Grid", bus: "City" }],
      threeWindingTransformers: [{
        name: "T3", hvBus: "City", mvBus: "Station", lvBus: "Factory", vnHvKv: 110, vnMvKv: 20, vnLvKv: 10, snHvMva: 25, snMvMva: 16, snLvMva: 10,
        vkHvPercent: 10, vkMvPercent: 10, vkLvPercent: 10, vkrHvPercent: 0.3, vkrMvPercent: 0.3, vkrLvPercent: 0.3, vectorGroup: "YNyn0d5",
      }],
      loads: [...grid.loads!, { name: "Machines", bus: "Factory", pMw: 8, profile: "home" }],
    });
    for (const options of [{}, overDay]) {
      const [drawn, known] = [behind(STREET), behind(KNOWN)].map((grid) => Network.fromJSON(grid));
      const result = draw(drawn.toJSON(), options);
      const resultOf = (network: Network) => ("profiles" in options ? runTimeSeries(network, overDay) : runPowerFlow(network));
      const text = summarizeVariantsOnPhases([
        { name: "0", notes: [], network: result.draws[0].network, result: resultOf(result.draws[0].network), drawn: result },
        { name: "known", notes: ["Known."], network: known, result: resultOf(known) },
      ] as VariantOnPhases[]);
      const rows = table(text, "variant | lowest");
      // The factory needs 80% of its winding, and its reactive power comes on top.
      const when = "profiles" in options ? " at 18:00" : "";
      for (const name of ["0", "known"]) expect(rows.get(name)![3]).toMatch(new RegExp(`^8[0-3]\\.\\d Three-winding transformer "T3"${when}$`));
    }
  });

  test("are compared as usual if all phases are known", () => {
    const now = [variant("0", KNOWN, {}), variant("same", KNOWN, {})];
    expect(summarizeVariantsOnPhases(now)).toBe(summarizeVariants(now as never));
    const day = [variant("0", KNOWN, overDay)];
    expect(summarizeVariantsOnPhases(day)).toBe(summarizeVariantsOverTime(day as never));
  });
});

test("the first draws alone are the same as if there had been no others", () => {
  const all = draw(STREET, overDay);
  const some = all.firstDraws(25);
  const fewer = draw(STREET, { ...overDay, draws: 25 });
  expect(summarizeUnknownPhases(some)).toBe(summarizeUnknownPhases(fewer));
  expect(some.draws).toEqual(fewer.draws);
  expect(all.firstDraws(40)).toBe(all);
  expect(all.firstDraws(0).draws).toHaveLength(1);
});
