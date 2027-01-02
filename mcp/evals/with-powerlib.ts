/**
 * The right answers a second time, with powerlib. This is written from the questions and shares nothing with answers.py,
 * so a slip in one of them shows up as a difference.
 */
import { readFileSync } from "node:fs";
import {
  type BusResult, changeGrid, type ConvergedPowerFlow, type GridChanges, type GridInput, type LineTypeName, Network, type Phase,
  type Profiles, readGridFile, readProfiles, runOutages, runPowerFlow, runShortCircuit, runTimeSeries, runUnknownPhases,
  type ShortCircuitOptions, summarizeShortCircuit, type Switchgear, type TimeSeriesOptions, type TimeSeriesResult,
} from "powerlib";
import { germany2019 } from "powerlib/profiles";
import { ALL_TASKS, readQuestion, type Value } from "./tasks.ts";

type Answer = Record<string, Value>;
interface Solution {
  readonly grid: GridInput;
  /** What a model sends along to calculate more than one moment. */
  readonly overTime?: object;
  answer(run: (changes?: GridChanges) => ConvergedPowerFlow, grid: GridInput): Answer;
}

/** As in the server. */
const OPTIONS = { enforceReactiveLimits: true };

// Parts of grids. Everything has a name, so that changes can refer to it.

/** pandapower's data of two lines in the final questions. powerlib had them too, and has corrected them since. */
const AS_ASKED: Record<string, object> = {
  "490-AL1/64-ST1A 220.0": { rOhmPerKm: 0.059, xOhmPerKm: 0.285, cNfPerKm: 10, maxIKa: 0.96 },
  "679-AL1/86-ST1A 220.0": { rOhmPerKm: 0.042, xOhmPerKm: 0.275, cNfPerKm: 11.7, maxIKa: 1.15 },
};

const buses = (vnKv: number, ...names: string[]) => names.map((name) => ({ name, vnKv }));
const supply = (bus: string, kv: number, vnKv: number) => ({ name: `Supply ${bus}`, bus, vmPu: kv / vnKv });
const line = (fromBus: string, toBus: string, lengthKm: number, stdType: string) => {
  const data = AS_ASKED[stdType] ?? { stdType: stdType as LineTypeName };
  return { name: `${fromBus} - ${toBus}`, fromBus, toBus, lengthKm, ...data };
};
const load = (bus: string, pMw: number, qMvar: number) => ({ name: bus, bus, pMw, qMvar });
/** A load with its cos phi, inductive. */
const loadAt = (cosPhi: number, bus: string, pMw: number) => load(bus, pMw, pMw * Math.tan(Math.acos(cosPhi)));
const off = (name: string) => ({ name, inService: false });
/** Homes along a street, and the cables between them. The first one starts at the station. */
const homesIn = (count: number) => Array.from({ length: count }, (_, i) => `Home ${i + 1}`);
const streetOf = (homes: string[], firstKm: number, nextKm: number, stdType: string) =>
  homes.map((home, i) => line(i === 0 ? "Station" : homes[i - 1], home, i === 0 ? firstKm : nextKm, stdType));
/** The same with a transformer of this type, and a home every 30 m. */
const behindATransformer = (homes: string[], firstKm: number, stdType: "0.25 MVA 20/0.4 kV" | "0.4 MVA 20/0.4 kV") => ({
  buses: [...buses(20, "Grid"), ...buses(0.4, "Station", ...homes)],
  externalGrids: [supply("Grid", 20, 20)],
  transformers: [{ name: "Transformer", hvBus: "Grid", lvBus: "Station", stdType }],
  lines: streetOf(homes, firstKm, 0.03, STREET),
});
/** What homes use and make in a year, usually each at a bus of its own. */
const withRoofs = (homes: string[], roofKw: number, mwhPerYear: number, busOf = (home: string) => home, phase?: Phase | "unknown") => ({
  loads: homes.map((home) => ({ name: home, bus: busOf(home), profile: "home", mwhPerYear })),
  staticGenerators: homes.map((home) => (
    { name: `Roof of ${home}`, bus: busOf(home), pMw: roofKw / 1000, profile: "solar", ...(phase && { phase }) }
  )),
});
const PHASES: readonly Phase[] = ["L1", "L2", "L3"];
/** Between phase and neutral in V, in a grid with 400 V. */
const toNeutral = (vmPu: number): number => (400 / Math.sqrt(3)) * vmPu;
const voltsAt = ({ phases }: BusResult): number[] => PHASES.map((phase) => toNeutral(phases![phase].vmPu));
/** The lowest one behind the transformer station. */
const lowestIn = ({ buses }: ConvergedPowerFlow): number =>
  Math.min(...buses.filter(({ name }) => name!.startsWith("Home")).flatMap(voltsAt));

/** The grid in the file that a question is about. */
export const gridOf = (id: string): GridInput =>
  readGridFile(readFileSync(new URL(ALL_TASKS[id].file!, import.meta.url), "utf8")).grid;

/** The highest or lowest currents of a grid, and whether switchgear can take them. */
function faults(grid: GridInput, options: ShortCircuitOptions = {}, switchgear: Switchgear[] = []) {
  const network = Network.fromJSON(grid);
  const result = runShortCircuit(network, options);
  const { length: tooWeak } = summarizeShortCircuit(network, result, { switchgear }).match(/: NOT enough /g) ?? [];
  return { result, possible: tooWeak === 0 };
}

/** Whether switchgear can take every kind of fault, also to earth. null if the data for those is missing. */
function everyFault(grid: GridInput, switchgear: Switchgear): { currentKa: number; possible: boolean | null } {
  const network = Network.fromJSON(grid);
  const results = (["3ph", "1ph", "2ph-earth"] as const).map((fault) => runShortCircuit(network, { fault }));
  const answer = summarizeShortCircuit(network, results, { switchgear: [switchgear] });
  const known = results.map(({ bus }) => bus(switchgear.bus!).ikssKa).filter((ka) => !Number.isNaN(ka));
  return { currentKa: Math.max(...known), possible: answer.includes("are not checked") ? null : !answer.includes(": NOT enough ") };
}

/** The lowest current at the end of a cable that gets 80 °C hot, for each kind of fault in A. */
function atTheEnd(grid: GridInput): number[] {
  const network = Network.fromJSON(grid);
  return (["2ph", "1ph", "2ph-earth"] as const).map((fault) => 1000 * runShortCircuit(network, { case: "min", fault }).bus("End").ikssKa);
}

/** A grid over time. Without other values, that is the year that comes with powerlib. */
function overTime(grid: GridInput, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult {
  return runTimeSeries(Network.fromJSON(grid), { ...OPTIONS, profiles: germany2019, ...options });
}

/** The same grid, and at most this much of its size may reach it from each roof. */
const withLimit = (grid: GridInput, percent: number): GridInput =>
  changeGrid(grid, { staticGenerators: [{ name: "*", maxFeedInPercent: percent }] }).grid;

/** The name of the month with the most hours above the limit for the loading. */
function busiestMonth({ months }: TimeSeriesResult): string {
  const { month } = smallest(months, ({ hoursOverloaded }) => -hoursOverloaded);
  return new Date(month).toLocaleString("en", { month: "long", timeZone: "UTC" });
}

// Numbers from the text of a question

/** The rows of a table, found by the first cell of its header. */
function table(id: string, header: string): string[][] {
  const rows = readQuestion(id)
    .split("\n")
    .map((text) => (text.startsWith("|") ? text.slice(1, -1).split("|") : text.split("\t")).map((cell) => cell.trim()));
  const start = rows.findIndex((row) => row.length > 1 && row[0] === header) + 1;
  const end = rows.findIndex((row, i) => i >= start && row.length === 1);
  return rows.slice(start, end < 0 ? undefined : end).filter((row) => !row[0].startsWith("---"));
}

/** Loads written like "Port 52 MW and 15 Mvar". */
const loadsIn = (id: string) =>
  [...readQuestion(id).matchAll(/([A-Z][a-z]+(?: [A-Z][a-z]+)?) (\d+) MW and (\d+) Mvar/g)].map(([, place, mw, mvar]) =>
    load(place, Number(mw), Number(mvar)),
  );

function ownLine(cells: string[], metres = 1, nanofarad = 1) {
  const [name, fromBus, toBus] = cells;
  const [length, rOhmPerKm, xOhmPerKm, c, amps, parallel = 1] = cells.slice(3).map(Number);
  const units = { lengthKm: length / metres, cNfPerKm: c * nanofarad, maxIKa: amps / 1000 };
  return { name, fromBus, toBus, rOhmPerKm, xOhmPerKm, ...units, parallel };
}

// Searching

const smallest = <T>(items: readonly T[], by: (item: T) => number) => items.reduce((a, b) => (by(b) < by(a) ? b : a));
const heaviest = (result: ConvergedPowerFlow) => smallest(result.lines, ({ loadingPercent }) => -loadingPercent!);
/** The heaviest loading of a line or transformer. */
const worstOf = ({ lines, transformers }: ConvergedPowerFlow) =>
  smallest([...lines, ...transformers].filter((item) => item.loadingPercent! > 0), (item) => -item.loadingPercent!);
const from = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => first + i);

/** The largest value up to a limit for which something still works. */
function largest(limit: number, works: (value: number) => boolean): number {
  let [low, high] = [0, limit];
  while (high - low > limit * 1e-6) {
    const middle = (low + high) / 2;
    if (works(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/** The highest load of a grid that still has a solution. */
const highestLoad = (grid: GridInput, limit: number) =>
  largest(limit, (mw) => {
    const [{ name, pMw, qMvar = 0 }] = grid.loads as Array<{ name: string; pMw: number; qMvar?: number }>;
    const loads = [{ name, pMw: mw, qMvar: (mw * qMvar) / pMw }];
    return runPowerFlow(Network.fromJSON(changeGrid(grid, { loads }).grid)).converged;
  });

const STREET = "NAYY 4x150 SE";
const [THICK, THIN] = ["243-AL1/39-ST1A 110.0", "184-AL1/30-ST1A 110.0"];

const stations = table("feeder-table", "Station");
const feeder = table("feeder-table", "Cable");
const region = table("regional-table", "Line");
const collapse = {
  "data-centre": {
    buses: buses(110, "Start", "Site"),
    externalGrids: [supply("Start", 110, 110)],
    lines: [line("Start", "Site", 62, THICK)],
    loads: [loadAt(0.98, "Site", 180)],
  },
  "island-city": {
    buses: buses(220, "Start", "City"),
    externalGrids: [supply("Start", 220, 220)],
    lines: [line("Start", "City", 240, "490-AL1/64-ST1A 220.0")],
    loads: [loadAt(0.97, "City", 290)],
  },
} satisfies Record<string, GridInput>;

export const SOLUTIONS: Record<string, Solution> = {
  "village-voltage": {
    grid: {
      buses: [...buses(20, "Village line"), ...buses(0.4, "Busbar", "School", "Farm")],
      externalGrids: [supply("Village line", 20, 20)],
      transformers: [{ name: "T", hvBus: "Village line", lvBus: "Busbar", stdType: "0.4 MVA 20/0.4 kV" }],
      lines: [line("Busbar", "School", 0.35, STREET), line("School", "Farm", 0.2, STREET)],
      loads: [loadAt(0.95, "School", 0.085), loadAt(0.9, "Farm", 0.04)],
    },
    answer: (run) => ({
      farmVoltageV: 400 * run().bus("Farm").vmPu,
      schoolCableLoadingPercent: run().line("Busbar - School").loadingPercent!,
    }),
  },

  "car-park-cable": {
    grid: {
      buses: buses(0.4, "Busbar", "Car park"),
      externalGrids: [supply("Busbar", 0.4, 0.4)],
      lines: [line("Busbar", "Car park", 0.35, STREET)],
      loads: [load("Car park", 0.088, 0)],
    },
    answer: (run) => {
      const tried = (["NAYY 4x50 SE", "NAYY 4x120 SE", STREET] as const).map((stdType) => {
        const result = run({ lines: [{ name: "Busbar - Car park", stdType }] });
        return { cable: stdType, voltageV: 400 * result.bus("Car park").vmPu, loading: heaviest(result).loadingPercent! };
      });
      const { cable, voltageV } = tried.find((option) => option.voltageV >= 380 && option.loading <= 100)!;
      return { cable, voltageV };
    },
  },

  "barn-solar": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Busbar", "Barn")],
      externalGrids: [supply("Grid", 20.2, 20)],
      transformers: [{ name: "T", hvBus: "Grid", lvBus: "Busbar", stdType: "0.25 MVA 20/0.4 kV" }],
      lines: [line("Busbar", "Barn", 0.6, STREET)],
      staticGenerators: [{ name: "Solar", bus: "Barn", pMw: 0.03 }],
    },
    answer: (run) => ({
      highestKw: largest(200, (kw) => {
        const result = run({ staticGenerators: [{ name: "Solar", pMw: kw / 1000 }] });
        const loading = Math.max(heaviest(result).loadingPercent!, result.transformer("T").loadingPercent);
        return 400 * result.bus("Barn").vmPu <= 420 && loading <= 100;
      }),
    }),
  },

  "ring-losses": {
    grid: {
      buses: buses(20, "Substation", "Mill", "Church", "Harbour", "Airport", "Hospital"),
      externalGrids: [supply("Substation", 20.4, 20)],
      lines: table("ring-losses", "Section").map(([section, length, cable]) => {
        const [start, end] = section.split(" - ");
        return line(start, end, parseFloat(length), cable);
      }),
      loads: [...readQuestion("ring-losses").matchAll(/([A-Z][a-z]+) (\d+) kW/g)].map(([, place, kw]) => {
        return loadAt(0.97, place, Number(kw) / 1000);
      }),
    },
    answer: (run) => {
      const options = run().lines.map(({ name }) => {
        return { section: name!, lossesKw: 1000 * run({ lines: [off(name!)] }).totals.lossesMw };
      });
      return smallest(options, ({ lossesKw }) => lossesKw);
    },
  },

  "tap-position": {
    grid: {
      buses: [...buses(110, "Operator", "Substation"), ...buses(20, "Busbar")],
      externalGrids: [supply("Operator", 112, 110)],
      lines: [line("Operator", "Substation", 45, THICK)],
      transformers: [{ name: "T", hvBus: "Substation", lvBus: "Busbar", stdType: "40 MVA 110/20 kV" }],
      loads: [load("Busbar", 32, 11)],
    },
    answer: (run) => {
      const options = from(-9, 9).map((position) => {
        const result = run({ transformers: [{ name: "T", tapPos: position }] });
        return { position, voltageKv: 20 * result.bus("Busbar").vmPu };
      });
      return smallest(options, ({ voltageKv }) => Math.abs(voltageKv - 20.6));
    },
  },

  "data-centre": {
    grid: collapse["data-centre"],
    answer: () => {
      const highestMw = highestLoad(collapse["data-centre"], 400);
      return { possible: highestMw >= 180, highestMw };
    },
  },

  "regional-table": {
    grid: {
      buses: buses(110, ...new Set(region.flatMap(([, start, end]) => [start, end]))),
      externalGrids: [supply("Altdorf", 113, 110)],
      lines: region.map((cells) => ownLine(cells)),
      loads: table("regional-table", "Load").map(([place, mw, mvar]) => load(place, Number(mw), Number(mvar))),
      generators: table("regional-table", "Power plant").map(([bus, mw, kv]) => {
        return { name: bus, bus, pMw: Number(mw), vmPu: parseFloat(kv) / 110 };
      }),
    },
    answer: (run) => {
      const { name, loadingPercent } = heaviest(run());
      return { lossesMw: run().totals.lossesMw, line: name!, loadingPercent: loadingPercent! };
    },
  },

  "transformer-outage": {
    grid: {
      buses: [...buses(380, "North 380", "East 380"), ...buses(110, "North", "East", "Port", "Old Town")],
      externalGrids: [supply("North 380", 390, 380), supply("East 380", 390, 380)],
      transformers: ["North 1", "North 2", "East 1"].map((name) => {
        const place = name.slice(0, -2);
        return { name, hvBus: `${place} 380`, lvBus: place, stdType: "160 MVA 380/110 kV" };
      }),
      lines: [
        ...readQuestion("transformer-outage").matchAll(/- (\w+(?: \w+)?) to (\w+(?: \w+)?): (\d+) km, (one|two)/g),
      ].map(([, start, end, km, circuits]) => {
        return { ...line(start, end, Number(km), "305-AL1/39-ST1A 110.0"), parallel: circuits === "two" ? 2 : 1 };
      }),
      loads: loadsIn("transformer-outage"),
    },
    answer: (run) => {
      const options = ["North 1", "East 1"].map((name) => {
        const { transformers } = run({ transformers: [off(name)] });
        const loadingPercent = Math.max(...transformers.map((transformer) => transformer.loadingPercent));
        return { substation: name.slice(0, -2), loadingPercent };
      });
      return smallest(options, ({ loadingPercent }) => -loadingPercent);
    },
  },

  "wind-voltage": {
    grid: {
      buses: buses(110, "Substation", "Wind farm"),
      externalGrids: [supply("Substation", 111, 110)],
      lines: [line("Substation", "Wind farm", 40, THICK)],
      generators: [{ name: "Wind", bus: "Wind farm", pMw: 90, vmPu: 113 / 110 }],
    },
    answer: (run) => ({
      fullPowerMvar: run().generator("Wind").qMvar,
      lightWindMvar: run({ generators: [{ name: "Wind", pMw: 9 }] }).generator("Wind").qMvar,
    }),
  },

  "factory-cable": {
    grid: {
      buses: buses(10, "Start", "Factory"),
      externalGrids: [supply("Start", 10.3, 10)],
      lines: [
        { name: "Cable", fromBus: "Start", toBus: "Factory", lengthKm: 3.2, rOhmPerKm: 0.161, xOhmPerKm: 0.11, cNfPerKm: 406, maxIKa: 0.358 },
      ],
      loads: [load("Factory", 4.6 * 0.87, 4.6 * Math.sqrt(1 - 0.87 ** 2))],
    },
    answer: (run) => {
      const { loadingPercent, plMw } = run().line("Cable");
      return { loadingPercent: loadingPercent!, costPerYear: plMw * 1000 * 365 * 24 * 0.14 };
    },
  },

  "transformer-size": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Busbar")],
      externalGrids: [supply("Grid", 19.8, 20)],
      transformers: [{ name: "T", hvBus: "Grid", lvBus: "Busbar", stdType: "0.63 MVA 20/0.4 kV" }],
      loads: [loadAt(0.96, "Busbar", (120 * 2.1 + 45 * 3.5) / 1000)],
    },
    answer: (run) => {
      const sizes = (["0.25 MVA 20/0.4 kV", "0.4 MVA 20/0.4 kV", "0.63 MVA 20/0.4 kV"] as const).map((stdType) => {
        const options = from(-2, 2).map((position) => {
          const result = run({ transformers: [{ name: "T", stdType, tapPos: position }] });
          const { loadingPercent } = result.transformer("T");
          return { transformerKva: 1000 * parseFloat(stdType), position, voltageV: 400 * result.bus("Busbar").vmPu, loadingPercent };
        });
        return smallest(options, ({ voltageV }) => Math.abs(voltageV - 400));
      });
      const { loadingPercent: _, ...answer } = sizes.find(({ loadingPercent }) => loadingPercent <= 80)!;
      return answer;
    },
  },

  "heat-pumps": {
    grid: {
      buses: buses(0.4, "Start", "Houses"),
      externalGrids: [supply("Start", 0.4, 0.4)],
      lines: [line("Start", "Houses", 0.28, "94-AL1/15-ST1A 0.4")],
      loads: [loadAt(0.95, "Houses", 0.0216)],
    },
    answer: (run) => {
      const allowed = from(0, 30).filter((pumps) => {
        const result = run({ loads: [loadAt(0.95, "Houses", (21.6 + 4 * pumps) / 1000)] });
        return 400 * result.bus("Houses").vmPu >= 376 && heaviest(result).loadingPercent! <= 100;
      });
      return { heatPumps: Math.max(...allowed) };
    },
  },

  "feeder-table": {
    grid: {
      buses: buses(20, "Substation", ...stations.map(([place]) => place)),
      externalGrids: [supply("Substation", 20.6, 20)],
      lines: feeder.map((cells) => ownLine(cells, 1000, 1000)),
      loads: stations.map(([place, kva, cosPhi]) => loadAt(Number(cosPhi), place, (Number(kva) * Number(cosPhi)) / 1000)),
    },
    answer: (run) => {
      const lowest = smallest(run().buses, ({ vmPu }) => vmPu);
      const { name, loadingPercent } = heaviest(run());
      return { lowestAt: lowest.name!, lowestKv: 20 * lowest.vmPu, cable: name!, loadingPercent: loadingPercent! };
    },
  },

  "day-losses": {
    grid: {
      buses: buses(10, "Busbar", "Village"),
      externalGrids: [supply("Busbar", 10.2, 10)],
      lines: [line("Busbar", "Village", 6.5, "NA2XS2Y 1x95 RM/25 6/10 kV")],
      loads: [loadAt(0.95, "Village", 0.9)],
      staticGenerators: [{ name: "Solar", bus: "Village", pMw: 0 }],
    },
    answer: (run) => {
      const blocks = table("day-losses", "Time").map(([, village, solar]) =>
        run({
          loads: [loadAt(0.95, "Village", parseFloat(village))],
          staticGenerators: [{ name: "Solar", pMw: parseFloat(solar) }],
        }),
      );
      return {
        lossesKwh: blocks.reduce((sum, { totals }) => sum + 4 * 1000 * totals.lossesMw, 0),
        highestKv: 10 * Math.max(...blocks.map((result) => result.bus("Village").vmPu)),
      };
    },
  },

  "capacitor-steps": {
    grid: {
      buses: [...buses(110, "Node", "Substation"), ...buses(20, "Busbar")],
      externalGrids: [supply("Node", 110, 110)],
      lines: [line("Node", "Substation", 38, THIN)],
      transformers: [{ name: "T", hvBus: "Substation", lvBus: "Busbar", stdType: "40 MVA 110/20 kV", tapPos: -5 }],
      loads: [load("Busbar", 29, 15)],
      shunts: [{ name: "Capacitors", bus: "Busbar", qMvar: -2.5, step: 1 }],
    },
    answer: (run) => {
      const options = from(1, 8).map((step) => {
        const { pMw, qMvar } = run({ shunts: [{ name: "Capacitors", step }] }).externalGrid("Supply Node");
        return { steps: step, cosPhi: pMw / Math.hypot(pMw, qMvar) };
      });
      return options.find(({ cosPhi }) => cosPhi >= 0.98)!;
    },
  },

  "island-city": {
    grid: collapse["island-city"],
    answer: () => {
      const highestMw = highestLoad(collapse["island-city"], 600);
      return { possible: highestMw >= 290, highestMw };
    },
  },

  "line-outages": {
    grid: {
      buses: buses(110, "Ahorn", "Birke", "Kiefer", "Linde", "Eiche", "Tanne"),
      externalGrids: [supply("Ahorn", 112, 110)],
      lines: table("line-outages", "Line").map(([name, length, stdType]) => {
        const [start, end] = name.split(" - ");
        return line(start, end, parseFloat(length), stdType);
      }),
      loads: loadsIn("line-outages"),
      generators: [{ name: "Power plant", bus: "Eiche", pMw: 40, vmPu: 1 }],
    },
    answer: (run) => {
      const options = run().lines.map(({ name }) => {
        const worst = heaviest(run({ lines: [off(name!)] }));
        return { outage: name!, line: worst.name!, loadingPercent: worst.loadingPercent! };
      });
      return smallest(options, ({ loadingPercent }) => -loadingPercent);
    },
  },

  "phase-shifter": {
    grid: {
      buses: buses(220, "A", "Behind the transformer", "B"),
      externalGrids: [supply("A", 230, 220)],
      lines: [
        { ...line("A", "B", 60, "490-AL1/64-ST1A 220.0"), name: "Northern" },
        { ...line("Behind the transformer", "B", 130, "679-AL1/86-ST1A 220.0"), name: "Southern" },
      ],
      transformers: [
        { name: "Phase shifter", hvBus: "A", lvBus: "Behind the transformer", snMva: 500, vnHvKv: 220, vnLvKv: 220, vkPercent: 12, vkrPercent: 0.25 },
      ],
      loads: [load("B", 595, 90)],
    },
    answer: (run) => {
      const options = from(-20, 20).map((shiftDegree) => {
        const result = run({ transformers: [{ name: "Phase shifter", shiftDegree }] });
        return { degrees: Math.abs(shiftDegree), loadingPercent: result.line("Northern").loadingPercent! };
      });
      return smallest(options.filter(({ loadingPercent }) => loadingPercent <= 100), ({ degrees }) => degrees);
    },
  },

  "load-growth": {
    get grid() { return gridOf("load-growth"); },
    answer: (run, { loads = [] }) => {
      const result = run({ loads: loads.map(({ name, scaling = 1 }) => ({ name: name!, scaling: scaling * 1.2 })) });
      const lowest = smallest(result.buses, ({ vmPu }) => vmPu);
      const transformerPercent = Math.max(...result.transformers.map(({ loadingPercent }) => loadingPercent));
      return { lowestAt: lowest.name!, lowestKv: 20 * lowest.vmPu, transformerPercent };
    },
  },

  "village-solar": {
    get grid() { return gridOf("village-solar"); },
    answer: (run, { buses }) => {
      const street = buses.filter(({ vnKv }) => vnKv === 0.4).map(({ name }) => name!);
      const highestKw = largest(250, (kw) => {
        const solar = { name: "Barn", bus: "loadbus_3_16", pMw: kw / 1000 };
        const result = run({ loads: [{ name: "*", scaling: 0.1 }], staticGenerators: [solar] });
        return street.every((bus) => 400 * result.bus(bus).vmPu <= 412) && worstOf(result).loadingPercent! <= 100;
      });
      return { highestKw };
    },
  },

  "cable-fault": {
    get grid() { return gridOf("cable-fault"); },
    answer: (run, { switches = [], loads = [] }) => {
      const open = switches.filter(({ closed }) => closed === false).map(({ name }) => name!);
      const options = open.map((name) => ({ name, result: run({ lines: [off("Line 39")], switches: [{ name, closed: true }] }) }));
      const { name, result } = options.find(({ result }) => {
        return worstOf(result).loadingPercent! <= 100 && loads.every(({ bus }) => result.bus(bus as string).energised);
      })!;
      const line = heaviest(result);
      return { switch: name, line: line.name!, loadingPercent: line.loadingPercent! };
    },
  },

  "does-not-converge": {
    get grid() { return gridOf("does-not-converge"); },
    answer: (run, { lines = [] }) => {
      const byLength = [...lines].sort((a, b) => a.lengthKm - b.lengthKm);
      const longest = byLength.at(-1)!;
      // A hundred times too long, compared with the ones next to it.
      const result = run({ lines: [{ name: longest.name!, lengthKm: longest.lengthKm / 100 }] });
      return { mistake: longest.name!, voltageV: 400 * result.bus("Bus R18").vmPu };
    },
  },

  "coast-line": {
    get grid() { return gridOf("coast-line"); },
    answer: (run) => {
      const { bus } = run({ lines: [{ name: "Kinloch - Port Ellis", inService: false }] });
      return { voltageKv: 110 * bus("Port Ellis").vmPu };
    },
  },

  "plant-generator": {
    get grid() { return gridOf("plant-generator"); },
    answer: (run, { loads = [] }) => {
      const loading = (scaling: number) => {
        const changes = { staticGenerators: [off("Industry Generator")], loads: [{ name: "Industry Load", scaling }] };
        return run(changes).threeWindingTransformer("HV-MV-MV-Trafo").loadingPercent;
      };
      const { pMw = 0 } = loads.find(({ name }) => name === "Industry Load")!;
      return { loadingPercent: loading(1), highestMw: pMw * largest(1, (share) => loading(share) <= 100) };
    },
  },

  "worst-line": {
    get grid() { return gridOf("worst-line"); },
    answer: (run, { lines = [], generators = [] }) => {
      const failures = lines.map(({ name }) => ({ name: name!, percent: worstOf(run({ lines: [off(name!)] })).loadingPercent! }));
      const worst = smallest(failures, ({ percent }) => -percent);
      const { name, pMw } = generators.find(({ bus }) => bus === "bus 35")!;
      const plantMw = largest(pMw, (mw) => {
        return worstOf(run({ lines: [off(worst.name)], generators: [{ name: name!, pMw: mw }] })).loadingPercent! <= 100;
      });
      return { line: worst.name, loadingPercent: worst.percent, plantMw };
    },
  },

  "line-maintenance": {
    get grid() { return gridOf("line-maintenance"); },
    answer: (_run, grid) => {
      const network = Network.fromJSON(changeGrid(grid, { lines: [off("line 3205-1644")] }).grid);
      let worst = { outage: "", overloaded: "", loadingPercent: 0 };
      let left = 300;
      // Those that carry the most power come first. answers.py goes through all of them.
      for (const { name, result } of runOutages(network, ["lines"], OPTIONS)) {
        if (left-- === 0) break;
        if (!result.converged) continue;
        const { name: overloaded, loadingPercent } = worstOf(result);
        if (loadingPercent! > worst.loadingPercent) worst = { outage: name, overloaded: overloaded!, loadingPercent: loadingPercent! };
      }
      return worst;
    },
  },

  "closed-ring": {
    get grid() { return gridOf("closed-ring"); },
    answer: (run, grid) => {
      const closed = { switches: [{ name: "S1", closed: true }] };
      const inTown = ({ name }: { name?: string | undefined }) => name !== "Bus 0";
      const [before, after] = [run(), run(closed)].map(({ buses }) => {
        return 20 * Math.min(...buses.filter(inTown).map(({ vmPu }) => vmPu));
      });
      const { result, possible } = faults(changeGrid(grid, closed).grid, {}, [{ vnKv: 20, ikKa: 7.2, ipKa: 18 }]);
      const peakKa = Math.max(...result.buses.filter(inTown).map(({ ipKa }) => ipKa));
      return { voltageGainV: 1000 * (after - before), possible, peakKa };
    },
  },

  "second-transformer": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Busbar")],
      externalGrids: [{ bus: "Grid", sScMaxMva: 400 }],
      transformers: [{ name: "T", hvBus: "Grid", lvBus: "Busbar", stdType: "0.63 MVA 20/0.4 kV", parallel: 2 }],
      motors: table("second-transformer", "Motor").map(([name, ...cells]) => {
        const [number, kw, cosPhi, efficiencyPercent, lrcPu] = cells.map(Number);
        return { name, bus: "Busbar", pnMechMw: (number * kw) / 1000, cosPhi, efficiencyPercent, lrcPu };
      }),
    },
    answer: (_run, grid) => {
      const { result, possible } = faults(grid, {}, [{ bus: "Busbar", ikKa: 35, tkS: 1, ipKa: 73.5 }]);
      const { ikssKa, ipKa } = result.bus("Busbar");
      return { possible, currentKa: ikssKa, peakKa: ipKa };
    },
  },

  "relay-setting": {
    get grid() { return gridOf("relay-setting"); },
    answer: (_run, grid) => {
      const known = { externalGrids: [{ name: "*", sScMinMva: 3000 }], lines: [{ name: "*", endtempDegree: 160 }] };
      const { result } = faults(changeGrid(grid, known).grid, { case: "min" });
      const lowest = smallest(result.buses.filter(({ energised }) => energised), ({ ikssKa }) => ikssKa);
      return { noticed: lowest.ikssKa >= 1.3, lowestKa: lowest.ikssKa, at: lowest.name! };
    },
  },

  "street-fuse": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Start", "End")],
      externalGrids: [{ bus: "Grid", sScMaxMva: 400, sScMinMva: 200 }],
      transformers: [{ hvBus: "Grid", lvBus: "Start", stdType: "0.4 MVA 20/0.4 kV" }],
      lines: [line("Start", "End", 0.32, STREET)],
    },
    answer: (_run, grid) => {
      const amps = atTheEnd(grid);
      return { betweenPhasesA: amps[0], inTime: Math.min(...amps) >= 1650 };
    },
  },

  "power-station": {
    grid: {
      buses: [...buses(110, "Busbar"), ...buses(15.75, "Terminals")],
      externalGrids: [{ bus: "Busbar", sScMaxMva: 4500 }],
      transformers: [
        { name: "Own", hvBus: "Busbar", lvBus: "Terminals", snMva: 160, vnHvKv: 120, vnLvKv: 15.75, vkPercent: 13, vkrPercent: 0.3, oltc: true },
      ],
      generators: [
        { bus: "Terminals", pMw: 127.5, snMva: 150, cosPhi: 0.85, xdssPu: 0.17, rdssOhm: 0.0025, powerStationTrafo: "Own" },
      ],
    },
    answer: (_run, grid) => {
      const { result } = faults(grid);
      return { busbarKa: result.bus("Busbar").ikssKa, terminalsKa: result.bus("Terminals").ikssKa };
    },
  },

  "backup-protection": {
    grid: {
      buses: buses(110, "Substation", "Wind farm"),
      externalGrids: [{ bus: "Substation", sScMaxMva: 4200 }],
      lines: [line("Substation", "Wind farm", 9, "305-AL1/39-ST1A 110.0")],
      staticGenerators: from(1, 30).map((i) => ({ name: `Turbine ${i}`, bus: "Wind farm", pMw: 6, snMva: 6, k: 1.1 })),
    },
    answer: (_run, grid) => {
      const { result, possible } = faults(grid, { tkS: 2 }, [{ bus: "Substation", ikKa: 31.5, tkS: 1, ipKa: 80 }]);
      return { possible, currentKa: result.bus("Substation").ikssKa, limitKa: 31.5 * Math.SQRT1_2 };
    },
  },

  "longest-cable": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Start", "End")],
      externalGrids: [{ bus: "Grid", sScMinMva: 250 }],
      transformers: [{ hvBus: "Grid", lvBus: "Start", stdType: "0.63 MVA 20/0.4 kV" }],
      lines: [{ ...line("Start", "End", 1, "NAYY 4x50 SE"), endtempDegree: 80 }],
    },
    answer: (_run, grid) => {
      const trips = (lengthKm: number) =>
        lengthKm === 0 || Math.min(...atTheEnd(changeGrid(grid, { lines: [{ name: "Start - End", lengthKm }] }).grid)) >= 715;
      return { metres: 1000 * largest(1, trips) };
    },
  },

  "star-points": {
    grid: {
      buses: [...buses(110, "Substation"), ...buses(20, "Busbar")],
      externalGrids: [{ bus: "Substation", sScMaxMva: Math.sqrt(3) * 110 * 22, rxMax: 0.1, ik1MaxKa: 23.2, r0x0Max: 0.1 }],
      transformers: ["T1", "T2"].map((name) => ({
        name, hvBus: "Substation", lvBus: "Busbar", snMva: 100, vnHvKv: 110, vnLvKv: 20, vkPercent: 14, vkrPercent: 0.3, vectorGroup: "YNd5",
      })),
    },
    answer: (_run, grid) => {
      const switchgear = { bus: "Substation", ikKa: 25, tkS: 1, ipKa: 63 };
      const { possible: both, currentKa: highestKa } = everyFault(grid, switchgear);
      const oneLess = changeGrid(grid, { transformers: [{ name: "T2", vectorGroup: "Yd5" }] }).grid;
      return { both, one: everyFault(oneLess, switchgear).possible, highestKa };
    },
  },

  "new-connection": {
    grid: {
      buses: [...buses(110, "Substation"), ...buses(20, "Busbar")],
      externalGrids: [{ bus: "Substation", sScMaxMva: 4200 }],
      transformers: ["T1", "T2"].map((name) => ({ name, hvBus: "Substation", lvBus: "Busbar", stdType: "40 MVA 110/20 kV" })),
    },
    answer: (_run, grid) => {
      const { possible, currentKa } = everyFault(grid, { bus: "Substation", ikKa: 25, tkS: 1, ipKa: 62.5 });
      return { possible, betweenPhasesKa: currentKa };
    },
  },

  "earthing-resistor": {
    get grid() { return gridOf("earthing-resistor"); },
    answer: (_run, grid) => {
      const { result } = faults(changeGrid(grid, {
        externalGrids: [{ name: "*", sScMinMva: 3000, ik1MinKa: 6 }],
        lines: [{ name: "*", endtempDegree: 80, r0OhmPerKm: 0.8, x0OhmPerKm: 1.2 }],
        earthingTransformers: ["Bus 19", "Bus 178"].map((bus) => ({ name: `Earthing ${bus}`, bus, x0Ohm: 12, rnOhm: 25 })),
      }).grid, { case: "min", fault: "1ph" });
      const medium = new Set(grid.buses.filter(({ vnKv }) => vnKv === 20).map(({ name }) => name));
      const lowest = smallest(result.buses.filter(({ name }) => medium.has(name)), ({ ikssKa }) => ikssKa);
      const amps = 1000 * lowest.ikssKa;
      return { noticed: Math.min(amps, ...result.openEnds.map(({ ikssKa }) => 1000 * ikssKa)) >= 400, lowestA: amps, at: lowest.name! };
    },
  },

  "transformer-failure": {
    grid: {
      buses: [...buses(110, "Grid"), ...buses(20, "Busbar")],
      externalGrids: [supply("Grid", 108.5, 110)],
      transformers: ["T1", "T2"].map((name) => ({
        name, hvBus: "Grid", lvBus: "Busbar", stdType: "40 MVA 110/20 kV", controlSide: "lv", vmLowerPu: 20.2 / 20, vmUpperPu: 20.6 / 20,
      })),
      loads: [load("Busbar", 38, 14)],
    },
    answer: (run, grid) => {
      const [{ result: atOnce }] = runOutages(Network.fromJSON(grid), ["transformers"], OPTIONS);
      if (!atOnce.converged) throw new Error(atOnce.reason);
      return { atOnceKv: 20 * atOnce.bus("Busbar").vmPu, laterKv: 20 * run({ transformers: [off("T1")] }).bus("Busbar").vmPu };
    },
  },

  "turbine-choice": {
    grid: {
      buses: buses(20, "Switchgear", "Farm"),
      externalGrids: [{ bus: "Switchgear", sScMaxMva: 350, ik1MaxKa: 0 }],
      lines: [line("Switchgear", "Farm", 4, "NA2XS2Y 1x240 RM/25 12/20 kV")],
      staticGenerators: from(1, 8).map((i) => ({ name: `Turbine ${i}`, bus: "Farm", pMw: 2, snMva: 2 })),
    },
    answer: (_run, grid) => {
      const kinds = {
        A: { generatorType: "async", lrcPu: 5.7 },
        B: { generatorType: "async_doubly_fed", maxIkKa: 0.41, kappa: 1.7 },
        C: { k: 1.1 },
      } as const;
      const [A, B, C] = Object.values(kinds).map((data) => {
        const { grid: chosen } = changeGrid(grid, { staticGenerators: [{ name: "*", ...data }] });
        return everyFault(chosen, { bus: "Switchgear", ikKa: 12.5, tkS: 1, ipKa: 31.5 });
      });
      return { A: A.possible, B: B.possible, C: C.possible, highestKa: A.currentKa };
    },
  },

  heaters: {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Station", "Campsite")],
      externalGrids: [supply("Grid", 20, 20)],
      transformers: [{ hvBus: "Grid", lvBus: "Station", stdType: "0.25 MVA 20/0.4 kV" }],
      lines: [line("Station", "Campsite", 0.4, STREET)],
      loads: [
        ...from(1, 30).map((i) => ({ name: `Heater ${i}`, bus: "Campsite", pMw: 0.003, constZPPercent: 100 })),
        { name: "Kitchen", bus: "Campsite", pMw: 0.025 },
      ],
    },
    answer: (run) => {
      const { bus, loads } = run();
      const drawn = loads.filter(({ name }) => name !== "Kitchen").reduce((sum, { pMw }) => sum + pMw, 0);
      return { voltageV: 400 * bus("Campsite").vmPu, heatersKw: 1000 * drawn };
    },
  },

  "village-year": {
    get grid() {
      return changeGrid(gridOf("village-year"), {
        loads: [
          { name: "*", profile: "home", mwhPerYear: 3 },
          { name: "Heat pump *", every: 2, profile: "heat pump", mwhPerYear: 4 },
        ],
        staticGenerators: [{ name: "Roof *", every: 1, pMw: 0.01, profile: "solar" }],
      }).grid;
    },
    answer: (_run, grid) => {
      const year = overTime(grid);
      return { hours: year.transformers[0].hoursOverloaded, month: busiestMonth(year), highestV: 400 * year.highestVoltage!.value };
    },
  },

  "cold-store": {
    grid: {
      buses: buses(0.4, "Station", "Cold store"),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: [line("Station", "Cold store", 0.3, STREET)],
      loads: [{ ...loadAt(0.95, "Cold store", 1), profile: "Verbrauch Kühlhaus" }],
      staticGenerators: [{ name: "Solar panels", bus: "Cold store", pMw: 1, profile: "Erzeugung PV" }],
    },
    overTime: { profiles: "~/Documents/cold-store.csv", limits: { loadingPercent: 80 } },
    answer: (_run, grid) => {
      const profiles = readProfiles(readFileSync(new URL(ALL_TASKS["cold-store"].file!, import.meta.url), "utf8"));
      const july = overTime(grid, { profiles, limits: { loadingPercent: 80 } });
      const [cable] = july.lines;
      return { hours: cable.hoursOverloaded, lowestV: 400 * july.lowestVoltage!.value, lossesKwh: 1000 * cable.lossesMwh };
    },
  },

  "school-day": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Station", "School", "Sports hall")],
      externalGrids: [supply("Grid", 20.2, 20)],
      transformers: [{ name: "Transformer", hvBus: "Grid", lvBus: "Station", stdType: "0.25 MVA 20/0.4 kV" }],
      lines: [line("Station", "School", 0.24, STREET), line("School", "Sports hall", 0.16, STREET)],
      loads: ["School", "Sports hall"].map((place) => ({ ...load(place, 0.001, 0), profile: place })),
      staticGenerators: [{ name: "Panels", bus: "Sports hall", pMw: 0.001, profile: "Solar panels" }],
    },
    get overTime() { return { profiles: schoolDay().values }; },
    answer: (_run, grid) => {
      const profiles = schoolDay();
      const day = overTime(grid, { profiles });
      const { grid: more } = changeGrid(grid, { staticGenerators: [{ name: "Panels", pMw: 0.003 }] });
      const highest = day.bus("Sports hall").highest!;
      return {
        lossesKwh: 1000 * day.energy.lossesMwh, hour: parseInt(highest.time), highestV: 400 * highest.value,
        hoursOverloaded: overTime(more, { profiles }).hoursOverloaded,
      };
    },
  },

  "barn-year": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Station", "Barn")],
      externalGrids: [supply("Grid", 20.2, 20)],
      transformers: [{ name: "Transformer", hvBus: "Grid", lvBus: "Station", stdType: "0.4 MVA 20/0.4 kV" }],
      lines: [line("Station", "Barn", 0.45, STREET)],
      staticGenerators: [{ name: "Panels", bus: "Barn", pMw: 0.15, snMva: 0.165, profile: "solar south" }],
    },
    overTime: { limits: { vmUpperPu: 1.06 } },
    answer: (_run, grid) => {
      const { grid: withCurve } = changeGrid(grid, { staticGenerators: [{ name: "Panels", qCurve: "Q(V)" }] });
      const [before, after] = [grid, withCurve].map((each) => overTime(each, { limits: { vmUpperPu: 424 / 400 } }).bus("Barn"));
      return { hoursAtCosPhi1: before.hoursAbove, hoursWithCurve: after.hoursAbove, highestV: 400 * after.highest!.value };
    },
  },

  "wind-lines": {
    grid: {
      buses: buses(110, "Germany", "Region"),
      externalGrids: [supply("Germany", 112.2, 110)],
      lines: ["Line 1", "Line 2"].map((name) => ({ ...line("Germany", "Region", 35, THICK), name })),
      loads: [{ ...loadAt(0.95, "Region", 80), profile: "German load" }],
      staticGenerators: [{ name: "Wind farms", bus: "Region", pMw: 300, profile: "German onshore wind" }],
    },
    overTime: {},
    answer: (_run, grid) => {
      const [both, one] = [grid, changeGrid(grid, { lines: [off("Line 2")] }).grid].map((each) => overTime(each));
      return {
        hours: one.hoursOverloaded, month: busiestMonth(one), loadingPercent: one.highestLoading!.value,
        moreLossesMwh: one.energy.lossesMwh - both.energy.lossesMwh,
      };
    },
  },

  wallboxes: {
    grid: {
      buses: buses(0.4, "Station", "Homes"),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: [line("Station", "Homes", 0.38, "NAYY 4x50 SE")],
      loads: from(1, 4).flatMap((home) =>
        Object.entries({ "Heat pump": 3, Wallbox: 11, Home: 4 }).map(([name, kw]) => ({ name: `${name} ${home}`, bus: "Homes", pMw: kw / 1000 })),
      ),
    },
    answer: (run) => {
      const volts = 400 * run().bus("Homes").vmPu;
      return { sure: volts > 360, lowestV: volts };
    },
  },

  "village-phases": {
    get grid() {
      return changeGrid(gridOf("village-phases"), {
        loads: [
          { name: "*", profile: "home", mwhPerYear: 3.5 },
          { name: "Charger *", every: 2, pMw: 0.0037, phase: "unknown", profile: "single car" },
        ],
        staticGenerators: [{ name: "Inverter *", every: 1, pMw: 0.0046, phase: "unknown", profile: "solar" }],
      }).grid;
    },
    answer: (_run, grid) => {
      const { in95Of100, allOnOne } = runUnknownPhases(Network.fromJSON(grid), { ...OPTIONS, profiles: germany2019 });
      return {
        highestV: toNeutral(in95Of100.highestVoltage!.value), transformerPercent: in95Of100.busiestTransformer!.value,
        samePhaseV: toNeutral(allOnOne.highestVoltage!.value),
      };
    },
  },

  "evening-cars": {
    grid: {
      buses: buses(0.4, "Station", ...homesIn(5)),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: streetOf(homesIn(5), 0.2, 0.045, "NAYY 4x50 SE"),
      loads: [
        ...homesIn(5).map((home) => load(home, 0.0012, 0)),
        ...([[1, "L1"], [2, "L2"], [3, "L1"], [5, "L1"]] as const).map(([home, phase]) => (
          { name: `Car ${home}`, bus: `Home ${home}`, pMw: 0.0037, phase }
        )),
      ],
    },
    answer: (run) => {
      const tonight = run();
      const [l1V, l2V, l3V] = voltsAt(tonight.bus("Home 5"));
      const neutralA = 1000 * tonight.line("Station - Home 1").neutralKa!;
      return { l1V, l2V, l3V, neutralA, lowestV: lowestIn(run({ loads: [{ name: "Car 5", phase: "L3" }] })) };
    },
  },

  "charger-phase": {
    get grid() { return gridOf("charger-phase"); },
    answer: (run) => {
      const tried = PHASES.map((phase) => ({
        phase, volts: lowestIn(run({ loads: [{ name: "Charger", bus: "Home 8", pMw: 0.0037, phase }] })),
      }));
      const [worst, , best] = tried.sort((a, b) => a.volts - b.volts);
      return { phase: best.phase, lowestV: best.volts, worstV: worst.volts };
    },
  },

  "street-chargers": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Station", ...homesIn(18))],
      externalGrids: [supply("Grid", 20, 20)],
      transformers: [{ name: "Transformer", hvBus: "Grid", lvBus: "Station", stdType: "0.4 MVA 20/0.4 kV" }],
      lines: streetOf(homesIn(18), 0.1, 0.03, "NAYY 4x120 SE"),
      loads: homesIn(18).flatMap((home) => [
        load(home, 0.0015, 0), { name: `Charger at ${home}`, bus: home, pMw: 0.0037, phase: "unknown" as const },
      ]),
    },
    answer: (run, grid) => {
      const { grid: thicker } = changeGrid(grid, { lines: [{ name: "*", stdType: STREET }] });
      const thickerCableV = toNeutral(runUnknownPhases(Network.fromJSON(thicker), OPTIONS).in95Of100.lowestVoltage!.value);
      const inTurn = homesIn(18).map((home, i) => ({ name: `Charger at ${home}`, phase: PHASES[i % 3] }));
      const inTurnV = lowestIn(run({ loads: inTurn }));
      return { thickerCable: thickerCableV >= 207, thickerCableV, inTurn: inTurnV >= 207, inTurnV };
    },
  },

  "holiday-park": {
    grid: {
      buses: buses(0.4, "Station", "Park"),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: [line("Station", "Park", 0.3, "NAYY 4x50 SE")],
      loads: PHASES.map((phase) => ({ name: `Park ${phase}`, bus: "Park", pMw: 0.001, phase, profile: phase })),
    },
    overTime: { profiles: "~/Documents/holiday-park.csv", limits: { vmLowerPu: 207 / toNeutral(1) } },
    answer: (_run, grid) => {
      const profiles = readProfiles(readFileSync(new URL(ALL_TASKS["holiday-park"].file!, import.meta.url), "utf8"));
      const park = overTime(grid, { profiles, limits: { vmLowerPu: 207 / toNeutral(1) } }).bus("Park");
      const evenly = { ...grid, loads: grid.loads!.map(({ phase: _, ...drawn }) => drawn) };
      return {
        lowestV: toNeutral(park.lowest!.value), hoursBelow: park.hoursBelow, hoursUneven: park.hoursUnbalanced,
        evenlyV: toNeutral(overTime(evenly, { profiles }).lowestVoltage!.value),
      };
    },
  },

  sockets: {
    grid: {
      buses: buses(0.4, "Station", "Car park"),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: [line("Station", "Car park", 0.18, "NAYY 4x50 SE")],
      loads: from(1, 12).map((socket) => ({ name: `Socket ${socket}`, bus: "Car park", pMw: 0.0023, phase: "unknown" })),
    },
    answer: (_run, grid) => {
      const volts = toNeutral(runUnknownPhases(Network.fromJSON(grid), OPTIONS).allOnOne.lowestVoltage!.value);
      return { sure: volts >= 207, lowestV: volts };
    },
  },

  "village-batteries": {
    get grid() {
      return changeGrid(gridOf("village-batteries"), {
        loads: [{ name: "*", profile: "home", mwhPerYear: 3.5 }],
        staticGenerators: [{ name: "Roof *", every: 1, pMw: 0.0046, profile: "solar" }],
        batteries: [{ name: "Battery *", every: 2, capacityMwh: 0.01 }],
      }).grid;
    },
    answer: (_run, grid) => {
      const [before, after] = [changeGrid(grid, { batteries: [off("*")] }).grid, grid].map((each) => overTime(each));
      const transformerPercent = after.transformers[0].highest!.value;
      return {
        highestV: 400 * after.highestVoltage!.value, transformerPercent,
        pointsLower: before.transformers[0].highest!.value - transformerPercent,
        lessBackMwh: before.energy.toExternalGridsMwh - after.energy.toExternalGridsMwh,
      };
    },
  },

  "battery-settings": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Estate")],
      externalGrids: [supply("Grid", 20, 20)],
      transformers: [{ name: "Transformer", hvBus: "Grid", lvBus: "Estate", stdType: "0.25 MVA 20/0.4 kV" }],
      ...withRoofs(homesIn(32), 10, 4, () => "Estate"),
    },
    overTime: {},
    answer: (_run, grid) => {
      const [percentA, percentB, percentC] = ["own solar", "solar peak", "00:00-05:00"].map((charging) => {
        const batteries = homesIn(32).map((home) => ({ name: `Battery of ${home}`, bus: "Estate", capacityMwh: 0.01, charging }));
        return overTime({ ...grid, batteries }).transformers[0].highest!.value;
      });
      const [setting] = smallest([["A", percentA], ["B", percentB], ["C", percentC]] as const, ([, percent]) => percent);
      return { setting, percentA, percentB, percentC };
    },
  },

  "cheap-hours": {
    grid: {
      ...behindATransformer(homesIn(26), 0.12, "0.25 MVA 20/0.4 kV"), ...withRoofs(homesIn(26), 5, 3.5),
      batteries: homesIn(26).map((home) => ({ name: `Battery of ${home}`, bus: home, capacityMwh: 0.01, snMva: 0.005, charging: "00:00-05:00" })),
    },
    overTime: {},
    answer: (_run, grid) => {
      const { grid: fromRoofs } = changeGrid(grid, { batteries: [{ name: "*", charging: "own solar" }] });
      const [cheap, own] = [grid, fromRoofs].map((each) => overTime(each).bus("Home 26"));
      const lowestV = 400 * cheap.lowest!.value;
      const hour = Number(cheap.lowest!.time.split(" ")[1].split(":")[0]);
      return { lowestV, hour, staysWithin: lowestV >= 360, fromRoofsV: 400 * own.lowest!.value };
    },
  },

  "battery-phases": {
    grid: { ...behindATransformer(homesIn(20), 0.1, "0.4 MVA 20/0.4 kV"), ...withRoofs(homesIn(20), 4.6, 3.5, (home) => home, "unknown") },
    overTime: {},
    answer: (_run, grid) => {
      const highestV = (charging?: string): number => {
        const batteries = homesIn(20).map((home) => ({ name: `Battery of ${home}`, bus: home, capacityMwh: 0.01, charging }));
        const network = Network.fromJSON(charging === undefined ? grid : { ...grid, batteries });
        return toNeutral(runUnknownPhases(network, { ...OPTIONS, profiles: germany2019 }).in95Of100.highestVoltage!.value);
      };
      const [withoutV, atOnceV, sunniestV] = [highestV(), highestV("own solar"), highestV("solar peak")];
      return { withoutV, atOnceV, atOnceEnough: atOnceV <= 253, sunniestV, sunniestEnough: sunniestV <= 253 };
    },
  },

  milking: {
    grid: {
      buses: buses(0.4, "Station", "Farm"),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: [line("Station", "Farm", 0.42, STREET)],
      loads: [loadAt(0.9, "Farm", 0.075)],
      staticGenerators: [{ name: "Panels", bus: "Farm", pMw: 0 }],
      batteries: [{ name: "Battery", bus: "Farm", capacityMwh: 0.12, pMw: -0.04 }],
    },
    answer: (run) => {
      const noon = { loads: [loadAt(0.9, "Farm", 0.015)], staticGenerators: [{ name: "Panels", pMw: 0.11 }] };
      const voltsAt = (changes: GridChanges): number => 400 * run(changes).bus("Farm").vmPu;
      return {
        milkingV: voltsAt({}), milkingWithoutV: voltsAt({ batteries: [off("Battery")] }),
        noonV: voltsAt({ ...noon, batteries: [{ name: "Battery", pMw: 0.06 }] }), noonWithoutV: voltsAt({ ...noon, batteries: [off("Battery")] }),
      };
    },
  },

  estate: {
    get grid() {
      return changeGrid(gridOf("estate"), {
        loads: [{ name: "*", profile: "home", mwhPerYear: 4.5 }],
        staticGenerators: [{ name: "*", profile: "solar" }],
        // The file says 10 MWh, where all others have 7.5 to 12 kWh.
        batteries: [{ name: "Battery 11", capacityMwh: 0.01 }],
      }).grid;
    },
    answer: (_run, grid) => {
      const [before, after] = [changeGrid(grid, { batteries: [off("*")] }).grid, grid].map((each) => overTime(each));
      return {
        ownUsePercent: after.ownUse()!.percent, withoutPercent: before.ownUse()!.percent, highestV: 400 * after.highestVoltage!.value,
        doubts: "Battery 11",
      };
    },
  },

  "village-limits": {
    get grid() {
      return changeGrid(gridOf("village-limits"), {
        loads: [{ name: "*", profile: "home", mwhPerYear: 3.5 }],
        staticGenerators: [{ name: "Roof *", every: 1, pMw: 0.01, profile: "solar" }],
      }).grid;
    },
    answer: (_run, grid) => {
      const percentOf = ({ transformers }: TimeSeriesResult): number => transformers[0].highest!.value;
      const batteries = [{ name: "Battery *", every: 2, capacityMwh: 0.01, charging: "solar peak" }];
      const [sixty, fifty] = [60, 50].map((percent) => overTime(withLimit(grid, percent)));
      return {
        withoutPercent: percentOf(overTime(grid)), percent60: percentOf(sixty), percent50: percentOf(fifty),
        lost60Mwh: sixty.energy.heldBackMwh!, lost50Mwh: fifty.energy.heldBackMwh!,
        lostWithBatteriesMwh: overTime(withLimit(changeGrid(grid, { batteries }).grid, 60)).energy.heldBackMwh!,
      };
    },
  },

  "highest-limit": {
    grid: {
      buses: [...buses(20, "Grid"), ...buses(0.4, "Estate")],
      externalGrids: [supply("Grid", 20, 20)],
      transformers: [{ name: "Transformer", hvBus: "Grid", lvBus: "Estate", stdType: "0.25 MVA 20/0.4 kV" }],
      loads: [{ name: "44 homes", bus: "Estate", profile: "home", mwhPerYear: 44 * 4 }],
      staticGenerators: [{ name: "44 roofs", bus: "Estate", pMw: 0.44, profile: "solar south" }],
    },
    overTime: {},
    answer: (_run, grid) => {
      const tried = from(1, 20).map((step) => ({ percent: 5 * step, year: overTime(withLimit(grid, 5 * step)) }));
      const loadingOf = ({ transformers }: TimeSeriesResult): number => transformers[0].highest!.value;
      const highest = smallest(tried.filter(({ year }) => loadingOf(year) < 100), ({ percent }) => -percent);
      return {
        limitPercent: highest.percent, transformerPercent: loadingOf(highest.year), withoutPercent: loadingOf(overTime(grid)),
        lostPercent: highest.year.heldBack![0].percent,
      };
    },
  },

  "one-roof": {
    grid: {
      buses: buses(0.4, "House"),
      externalGrids: [supply("House", 0.4, 0.4)],
      loads: [{ name: "House", bus: "House", profile: "home", mwhPerYear: 4.5 }],
      staticGenerators: [{ name: "Roof", bus: "House", pMw: 0.01, profile: "solar south", maxFeedInPercent: 50 }],
    },
    overTime: {},
    answer: (_run, grid) => {
      const lostKwh = (batteries: GridInput["batteries"]): number => 1000 * overTime({ ...grid, batteries }).heldBack![0].mwh;
      const battery = { name: "Battery", bus: "House", capacityMwh: 0.01 };
      return { withoutKwh: lostKwh([]), atOnceKwh: lostKwh([battery]), sunniestKwh: lostKwh([{ ...battery, charging: "solar peak" }]) };
    },
  },

  "sports-hall": {
    grid: {
      buses: buses(0.4, "Station", "Hall"),
      externalGrids: [supply("Station", 0.4, 0.4)],
      lines: [line("Station", "Hall", 0.35, STREET)],
      loads: [{ name: "Hall", bus: "Hall", pMw: 1, profile: "Hall" }],
      staticGenerators: [{ name: "Panels", bus: "Hall", pMw: 0.099, profile: "Panels", maxFeedInPercent: 60 }],
    },
    overTime: { profiles: "~/Documents/sports-hall.csv" },
    answer: (_run, grid) => {
      const profiles = readProfiles(readFileSync(new URL(ALL_TASKS["sports-hall"].file!, import.meta.url), "utf8"));
      const [june, without] = [grid, withLimit(grid, 100)].map((each) => overTime(each, { profiles }));
      const [{ mwh, hours }] = june.heldBack!;
      return { lostKwh: 1000 * mwh, hours, highestV: 400 * june.highestVoltage!.value, withoutV: 400 * without.highestVoltage!.value };
    },
  },
};

/** The table in a question about a day, with a list of values for each column. */
function schoolDay(): Profiles & { values: Record<string, number[]> } {
  const rows = table("school-day", "Hour").map((cells) => cells.map(Number));
  const values = Object.fromEntries(["School", "Sports hall", "Solar panels"].map((name, i) => [name, rows.map((row) => row[i + 1])]));
  return { values, stepMinutes: 60 };
}

/** What powerlib answers to a question. */
export function answerOf(id: string): Answer {
  const { grid, answer } = SOLUTIONS[id];
  return answer((changes = {}) => {
    const result = runPowerFlow(Network.fromJSON(changeGrid(grid, changes).grid), OPTIONS);
    if (!result.converged) throw new Error(`${id}: ${result.reason}`);
    return result;
  }, grid);
}
