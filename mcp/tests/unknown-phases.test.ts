import {
  changeGrid, type GridChanges, type GridInput, Network, runPowerFlow, runTimeSeries, runUnknownPhases, summarizeUnknownPhases,
  summarizeVariantsOnPhases, type UnknownPhasesResult,
} from "powerlib";
import { germany2019 } from "powerlib/profiles";
import { afterEach, describe, expect, test, vi } from "vitest";
import { calculateVariants } from "../src/compare.ts";
import { GridStore } from "../src/grid-store.ts";
import { runPowerFlowTool } from "../src/run-power-flow.ts";
import { ToolError } from "../src/tool.ts";
import { hasPhases } from "../src/unknown-phases.ts";

afterEach(() => vi.restoreAllMocks());
const tool = runPowerFlowTool(new GridStore());
const run = (args: Record<string, unknown>): string => tool.run(args);
const refusal = (args: Record<string, unknown>): string => {
  try {
    run(args);
  } catch (error) {
    if (error instanceof ToolError) return error.message;
    throw error;
  }
  throw new Error("should be refused");
};
/** The answer without the lines about the grid. */
const about = (text: string): string => text.slice(text.search(/^(Solved|Variant)/m));

const OPTIONS = { enforceReactiveLimits: true };
/** Houses along a cable of 500 m. */
const streetWith = (count: number): GridInput => {
  const houses = Array.from({ length: count }, (_, i) => i + 1);
  return {
    buses: [{ name: "Grid", vnKv: 20 }, { name: "Station", vnKv: 0.4 }, ...houses.map((house) => ({ name: `House ${house}`, vnKv: 0.4 }))],
    externalGrids: [{ name: "Net", bus: "Grid" }],
    transformers: [{ name: "Trafo", hvBus: "Grid", lvBus: "Station", stdType: "0.25 MVA 20/0.4 kV" }],
    lines: houses.map((house) => ({
      name: `Cable ${house}`, fromBus: house === 1 ? "Station" : `House ${house - 1}`, toBus: `House ${house}`, lengthKm: 0.5 / count,
      stdType: "NAYY 4x150 SE",
    })),
    loads: houses.map((house) => ({ name: `Home ${house}`, bus: `House ${house}`, pMw: 0.002, qMvar: 0.0005, profile: "home" })),
  };
};
const STREET = streetWith(5);
const CARS: GridChanges = { loads: [{ name: "Charger *", every: 1, pMw: 0.0037, phase: "unknown", profile: "single car" }] };
const THICK: GridChanges = { ...CARS, lines: [{ name: "*", rOhmPerKm: "-50%" }] };
const WEEK = { from: "2019-01-07", to: "2019-01-13" };

const networkOf = (changes: GridChanges): Network => Network.fromJSON(changeGrid(STREET, changes).grid);
const overWeek = { ...OPTIONS, ...WEEK, profiles: germany2019 };

/** Each look at the clock takes so long from here on. Returns what time it is. */
function slowClock(ms: number): () => number {
  let now = 0;
  const clock = (): number => (now += ms);
  vi.spyOn(performance, "now").mockImplementation(clock);
  vi.spyOn(Date, "now").mockImplementation(clock);
  return () => now;
}

describe("unknown phases", () => {
  test("are drawn for one moment, as in the library", () => {
    const text = run({ grid: STREET, changes: CARS });
    const drawn = runUnknownPhases(networkOf(CARS), OPTIONS);
    expect(drawn.draws).toHaveLength(1000);
    expect(about(text)).toBe(summarizeUnknownPhases(drawn, { inFull: runPowerFlow(drawn.typical.network, OPTIONS) }));
    expect(text).toContain(
      '\n- Loads "Charger *" added at 5 of 5 buses with a load (pMw 0.0037, phase "unknown", profile "single car").\n' +
        "This is one moment, in which every load and generator has its pMw at once.\n\nSolved, no warnings.\n",
    );
  });

  test("are about one moment only where they were drawn for one", () => {
    const hint = "This is one moment,";
    const known = { loads: [{ ...CARS.loads![0], phase: "L1" }] };
    expect(run({ grid: STREET, variants: [{ name: "known", ...known }, { name: "drawn", ...CARS }] })).toContain(hint);
    expect(run({ grid: STREET, changes: CARS, overTime: WEEK })).not.toContain(hint);
    expect(run({ grid: STREET, variants: [CARS], overTime: WEEK })).not.toContain(hint);
    expect(run({ grid: STREET, changes: known })).not.toContain(hint);
    expect(run({ grid: STREET, variants: [known] })).not.toContain(hint);
  });

  test("point to a whole year if there are too many homes for full power at once", () => {
    const start = (homes: number): string =>
      `\nThis is one moment, in which every load and generator has its pMw at once. Homes and cars at ${homes} buses never have full power all at once.\n\n`;
    const end =
      "\n\nBefore you answer, calculate a whole year too, unless the user named such a moment. Only a year shows whether the grid is " +
      'strong enough. Send your changes again with overTime {} and a profile for everything: "home" with mwhPerYear (3 is usual in ' +
      'Germany) for homes, "single car" for chargers, "solar" for roofs.';
    const isHinted = (args: Record<string, unknown>, homes: number): boolean => {
      const text = run(args);
      expect(text).toContain("This is one moment,");
      expect(text.includes(start(homes))).toBe(text.endsWith(end));
      return text.endsWith(end);
    };
    expect(isHinted({ grid: streetWith(20), changes: CARS }, 20)).toBe(true);
    expect(isHinted({ grid: streetWith(19), changes: CARS }, 19)).toBe(false);
    // Two loads at the same bus are one home. Those that are switched off and a factory at 20 kV do not count.
    const others = { loads: [...streetWith(20).loads!.slice(0, 19), { name: "Factory", bus: "Grid", pMw: 1 }, { name: "Home 20", bus: "House 20", pMw: 0.002, inService: false }] };
    const atFirst = { loads: [{ name: "Charger", bus: "House 1", pMw: 0.0037, phase: "unknown" }] };
    expect(isHinted({ grid: { ...streetWith(20), ...others }, changes: atFirst }, 20)).toBe(false);
    // The homes can also come with a variant.
    const { loads, ...empty } = streetWith(20);
    expect(isHinted({ grid: { ...empty, loads: loads!.slice(0, 1) }, variants: [atFirst] }, 20)).toBe(false);
    expect(isHinted({ grid: { ...empty, loads: loads!.slice(0, 1) }, variants: [atFirst, { loads: [...loads!.slice(1), ...atFirst.loads] }] }, 20)).toBe(true);
  });

  test("are drawn for a time, as in the library", () => {
    const text = run({ grid: STREET, changes: CARS, overTime: WEEK });
    const drawn = runUnknownPhases(networkOf(CARS), overWeek);
    expect(drawn.draws).toHaveLength(100);
    expect(about(text)).toBe(summarizeUnknownPhases(drawn, { inFull: runTimeSeries(drawn.typical.network, overWeek) }));
    expect(text).toContain("The typical draw in full:\n168 hours from 2019-01-07 00:00 to 2019-01-13 23:45");
  });

  test("stay unknown in the grid that is kept, and details are about the typical draw", () => {
    const text = run({ grid: STREET, changes: CARS, show: ["Charger House 2", "House 3", "loads", "grid"] });
    const id = /grid-[0-9a-f]{10}/.exec(text)![0];
    const { typical } = runUnknownPhases(networkOf(CARS), OPTIONS);
    const { phase } = [...typical.network.loads].find(({ name }) => name === "Charger House 2")!;
    expect(text).toContain("\n\nloads in the typical draw, largest first:\nname, bus, pMw, ");
    expect(text).toMatch(new RegExp(`\\nCharger House 2, House 2, .*, ${phase}\\n`));
    expect(text).toMatch(new RegExp(`\\nIn the typical draw:\\n\\{.*"name":"Charger House 2",[^}]*"phase":"${phase}"`));
    expect(text).toMatch(/The grid in the form of gridTables:\n.*"unknown"/);
    // So the next question gets the same draws.
    expect(about(run({ gridId: id }))).toBe(about(run({ grid: STREET, changes: CARS })));
  });

  test("have details about one moment of the typical draw", () => {
    const time = "2019-01-09 19:00";
    const text = run({ grid: STREET, changes: CARS, overTime: WEEK, show: [time, "House 5"] });
    const [, moment] = text.split(`\n\nEverything at ${time} in the typical draw:\n`);
    const { typical } = runUnknownPhases(networkOf(CARS), overWeek);
    const year = runTimeSeries(typical.network, overWeek);
    const alone = about(run({ grid: year.networkAt(time).toJSON(), show: ["House 5"] }));
    expect(moment).toBe(alone);
  });

  test("get no answer if even a few draws would take too long, but the way to one", () => {
    const now = slowClock(1100);
    const text = refusal({ grid: STREET, changes: CARS, overTime: {} });
    const ids = /\nThe grid is kept as (grid-\w+) with these changes, and as (grid-\w+) without them\.$/.exec(text)!;
    expect(text).toBe(
      'Changes:\n- Loads "Charger *" added at 5 of 5 buses with a load (pMw 0.0037, phase "unknown", profile "single car").\n' +
        "Nothing was calculated, because this takes too long. The grid is large, and phases in it are unknown. First calculate it " +
        'without phase "unknown", which spreads everything evenly. Then calculate the worst days of that with it, each in a call of ' +
        `its own, with from and to in overTime.${ids[0]}`,
    );
    expect(now()).toBeLessThan(28_000);
    vi.restoreAllMocks();
    expect(run({ gridId: ids[1] })).toContain("The phases of 5 loads are unknown");
    expect(run({ gridId: ids[2] })).not.toContain("unknown");
    slowClock(1100);
    expect(refusal({ grid: STREET, changes: CARS })).toContain(
      '\nNothing was calculated, because this takes too long. The grid is large, and phases in it are unknown. Calculate it without phase ' +
        '"unknown", which spreads everything evenly. Uneven phases make voltages and loadings worse than that.\nThe grid is kept as grid-',
    );
  });

  test("do not go together with outages", () => {
    const message = refusal({ grid: STREET, changes: CARS, outages: ["lines"] });
    expect(message).toContain('- Load "Charger House 1": its phase is unknown. Outages need known ones, such as "L1".');
  });

  test("say what is wrong with the grid", () => {
    const atTwenty = { loads: [{ name: "Charger", bus: "Grid", pMw: 0.0037, phase: "unknown" }] };
    const why = 'Load "Charger": it is on a single phase, but there is no neutral at its bus, which has 20 kV.';
    expect(refusal({ grid: STREET, changes: atTwenty })).toContain(`Nothing was calculated, because of mistakes in the grid:\n- ${why}`);
    expect(refusal({ grid: STREET, changes: atTwenty, variants: [THICK] })).toContain(`Nothing was calculated, because of mistakes in the grid:\n- ${why}`);
    const missing = { home: Array.from({ length: 24 }, () => null) };
    expect(refusal({ grid: STREET, changes: { loads: [{ ...CARS.loads![0], profile: "home" }] }, overTime: { profiles: missing } })).toContain(
      '- From 00:00 to 23:00 there are always some values missing, in "home".',
    );
  });

  test("say why if not even an even spread has a solution", () => {
    const text = run({ grid: STREET, changes: { loads: [{ ...CARS.loads![0], pMw: 0.5 }] } });
    expect(text).toMatch(/\nEven if everything is spread evenly, there is no solution, so the unknown phases were not drawn\. This is the even spread:\nNo solution\. /);
  });
});

describe("variants with unknown phases", () => {
  const variants = [{ name: "cars", ...CARS }, { name: "thick", ...THICK }, { name: "spread", loads: [{ ...CARS.loads![0], phase: null }] }];
  /** The same from the library, with the same draw in full. */
  const compared = (overTime: boolean): string => {
    const all = [{ name: "0", notes: [], network: networkOf({}), drawn: undefined }, ...variants.map(({ name, ...changes }) => {
      const { grid, notes } = changeGrid(STREET, changes as GridChanges);
      const network = Network.fromJSON(grid);
      const drawn: UnknownPhasesResult | undefined = name === "spread" ? undefined : runUnknownPhases(network, overTime ? overWeek : OPTIONS);
      return { name, notes, network, drawn };
    })];
    const { draws, typical } = all[1].drawn!;
    return summarizeVariantsOnPhases(all.map((variant) => {
      const network = variant.drawn?.draws[draws.indexOf(typical)].network ?? variant.network;
      return { ...variant, network, result: overTime ? runTimeSeries(network, overWeek) : runPowerFlow(network, OPTIONS) } as never;
    }));
  };

  test("get the same draws at one moment, and the grid without changes as the first row", () => {
    expect(about(run({ grid: STREET, variants }))).toBe(compared(false));
  });

  test("get the same draws over time", () => {
    expect(about(run({ grid: STREET, variants, overTime: WEEK }))).toBe(compared(true));
  });

  test("name mistakes next to the others", () => {
    const wrong = { name: "wrong", loads: [{ name: "Charger", bus: "Grid", pMw: 0.0037, phase: "unknown" }] };
    const text = run({ grid: STREET, variants: [wrong, ...variants] });
    expect(text).toContain('\n\nNot calculated, because of mistakes:\n- wrong: Load "Charger": it is on a single phase, but there is no neutral at its bus');
    expect(about(run({ grid: STREET, variants })).split("\n").length).toBe(about(text).split("\n").length - 3);
  });

  test("all get fewer draws if there is no time for more", () => {
    // The draws of five variants would take 500 seconds.
    const now = slowClock(50);
    const many = [1, 2, 3, 4, 5].map((i) => ({ name: `cable ${i}`, ...CARS, lines: [{ name: "*", rOhmPerKm: i / 10 }] }));
    const text = run({ grid: STREET, variants: many });
    const [, count] = /Variant cable 1, cable 2, .*: The phases of 5 loads are unknown, so they were drawn by chance (\d+) times\./.exec(text)!;
    expect(Number(count)).toBeGreaterThan(20);
    expect(Number(count)).toBeLessThan(100);
    expect(now()).toBeLessThan(30_000);
  });

  test("count as three times as slow as the others, and one of them goes first", () => {
    const order: Array<[isOnPhases: boolean, together: number]> = [];
    calculateVariants(STREET, variants, OPTIONS, (network, together) => void order.push([hasPhases(network), together]));
    expect(order).toEqual([[true, 8 / 3], [false, 5], [true, 4 / 3], [false, 1]]);
  });

  // A model asked for two options with unknown phases and five without. They took 8 of 30 seconds, with one step in 5.
  test("go through every step if there is time for that, because the others are faster", () => {
    const now = slowClock(17);
    const text = run({ grid: STREET, variants: [{ name: "cars", ...CARS }], overTime: WEEK });
    expect(text).toContain("\nAll variants: 168 hours from 2019-01-07 00:00 to 2019-01-13 23:45, in steps of 15 minutes.\n");
    expect(now()).toBeLessThan(30_000);
  });

  // The grid without changes has unknown phases as well, and takes as long as each variant.
  const withCars = changeGrid(STREET, CARS).grid;
  const cables = [1, 2, 3].map((i) => ({ name: `cable ${i}`, lines: [{ name: "*", rOhmPerKm: i / 10 }] }));

  test("say how to get the rest if there is only time for the grid without changes", () => {
    const now = slowClock(550);
    const text = run({ grid: withCars, variants: cables, overTime: WEEK });
    expect(text).toMatch(/\n0 \| nothing \| /);
    // All the time that is left is for this one. That is enough for a few of the 672 steps.
    expect(Number(/only one step in (\d+) is calculated/.exec(text)![1])).toBeLessThan(90);
    expect(text).not.toMatch(/^cable \d \| /m);
    expect(text).toContain(
      "\n\nThere was no time for the last 3, from cable 1 on. Send each in a call of its own, as changes instead of variants.",
    );
    expect(now()).toBeLessThan(33_000);
  });

  test("do not start one that cannot end in time", () => {
    const now = slowClock(290);
    const text = run({ grid: withCars, variants: cables, overTime: WEEK });
    expect([...new Set(text.match(/^(0|cable \d) \| /gm))]).toEqual(["0 | ", "cable 1 | "]);
    expect(text).toContain("\n\nThere was no time for the last 2, from cable 2 on. Send fewer at once.");
    expect(now()).toBeLessThan(32_000);
  });

  test("get no answer if there is not even time for the grid without changes", () => {
    slowClock(1100);
    expect(refusal({ grid: withCars, variants: cables, overTime: {} })).toMatch(
      /^Nothing was calculated, because this takes too long\. .* First calculate it without .*\nThe grid is kept as grid-\w+\.$/,
    );
    expect(refusal({ grid: withCars, variants: cables })).toMatch(
      /^Nothing was calculated, because this takes too long\. .* Calculate it without .*\nThe grid is kept as grid-\w+\.$/,
    );
  });
});
