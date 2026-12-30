/**
 * The right answers a second time, with powerlib. This is written from the questions and shares nothing with answers.py,
 * so a slip in one of them shows up as a difference.
 */
import { readFileSync } from "node:fs";
import {
  changeGrid, type ConvergedPowerFlow, type GridChanges, type GridInput, type LineTypeName, Network, readGridFile,
  runOutages, runPowerFlow, runShortCircuit, type ShortCircuitOptions, summarizeShortCircuit, type Switchgear,
} from "powerlib";
import { ALL_TASKS, readQuestion, type Value } from "./tasks.ts";

type Answer = Record<string, Value>;
interface Solution {
  readonly grid: GridInput;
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
      const { pMw } = loads.find(({ name }) => name === "Industry Load")!;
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
    // powerlib cannot calculate faults to earth yet, and they have less current than this.
    answer: (_run, grid) => ({ betweenPhasesA: 1000 * faults(grid, { case: "min" }).result.bus("End").ikssKa, inTime: null }),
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
};

/** What powerlib answers to a question. */
export function answerOf(id: string): Answer {
  const { grid, answer } = SOLUTIONS[id];
  return answer((changes = {}) => {
    const result = runPowerFlow(Network.fromJSON(changeGrid(grid, changes).grid), OPTIONS);
    if (!result.converged) throw new Error(`${id}: ${result.reason}`);
    return result;
  }, grid);
}
