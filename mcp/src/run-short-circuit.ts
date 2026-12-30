import {
  type Fault, type Network, NetworkError, runShortCircuit, type ShortCircuitOptions, type ShortCircuitResult, summarizeShortCircuit,
} from "powerlib";
import { detailsOf } from "./grid-details.ts";
import type { GridStore } from "./grid-store.ts";
import { calculate, CORRECT_IT, keepGrid, type Refusal } from "./kept-grid.ts";
import { readShow, readSwitchgear, withoutNulls } from "./read-arguments.ts";
import type { Tool } from "./tool.ts";

const DESCRIPTION = `Calculates the short-circuit current at every bus after IEC 60909, like pandapower: right after the fault (Ik''), the first peak (ip) and the steady current that heats as much (Ith). Every answer has faults between phases and from one phase to earth. Use it for every question about short circuits, such as whether switchgear can take them or a fuse trips.

It takes a grid in the same ways as run_power_flow, and a gridId works in both. If data is missing, the answer names all of it. Ask the user for it and never make it up. Tell the user what was assumed.`;

/** Names the fields that run_power_flow leaves out. */
const GRID =
  "As in run_power_flow, and more for short circuits. externalGrids: sScMaxMva, rxMax (R/X), to earth ik1MaxKa (0 if not " +
  "earthed) or x0xMax (X0/X) and r0x0Max, and for case min sScMinMva, rxMin, ik1MinKa, x0xMin, r0x0Min. generators: snMva, " +
  "xdssPu, optional vnKv, cosPhi, rdssOhm, pgPercent, powerStationTrafo (a transformer for this generator alone), or k for " +
  "an inverter. staticGenerators: snMva, k (short-circuit over rated current), or for wind turbines without a full inverter " +
  'generatorType "async" and lrcPu, or "async_doubly_fed", maxIkKa (highest current at any moment) and kappa, and for ' +
  "both rx. A list motors: name, bus, pnMechMw, cosPhi, lrcPu (starting over rated current), optional vnKv, rx, " +
  "efficiencyPercent, loadingPercent, cosPhiN, efficiencyNPercent. lines: endtempDegree, for case min, and to earth " +
  "r0OhmPerKm, x0OhmPerKm, c0NfPerKm. transformers: to earth vectorGroup (such as Dyn5, without n if the star point is not " +
  "earthed), rnLvOhm, xnLvOhm, rnHvOhm, xnHvOhm (between star point and earth), vk0Percent, vkr0Percent, mag0Percent, mag0Rx, " +
  "si0HvPartial, and for those of generators oltc (has an on-load tap changer), ptPercent. threeWindingTransformers: to earth " +
  "vectorGroup (such as YNyn0d5), mag0Percent, mag0Rx, and for each of Hv, Mv and Lv vk0HvPercent, vkr0HvPercent, rnHvOhm, " +
  "xnHvOhm. A list earthingTransformers: name, bus, x0Ohm, optional r0Ohm, rnOhm, xnOhm.";

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    grid: { type: "object", description: GRID },
    gridTables: { type: "object", description: "In place of grid, as in run_power_flow." },
    gridFile: { type: "string", description: "Path of a grid file, as in run_power_flow." },
    gridId: { type: "string", description: "From an earlier answer of either tool." },
    changes: { type: "object", description: "As in run_power_flow, for a gridId or gridFile." },
    case: {
      type: "string",
      enum: ["max", "min"],
      description: "Highest currents (default), for switchgear, or lowest, for protection.",
    },
    fault: {
      type: "string",
      enum: ["3ph", "2ph", "1ph", "2ph-earth"],
      description: "The one to show in full. Default 3ph for max, 2ph for min. 1ph is from one phase to earth.",
    },
    tkS: { type: "number", description: "Seconds that the fault lasts, for Ith. Default 1." },
    lvTolPercent: { enum: [6, 10], description: "Voltage tolerance up to 1 kV. Default 10." },
    switchgear: {
      type: "array",
      items: { type: "object" },
      description:
        'To check, by voltage or bus, or neither for all others: [{"vnKv": 20, "ikKa": 16, "tkS": 1, "ipKa": 40}, ' +
        '{"bus": "Main", "ikKa": 25}]. ikKa is what it can carry for tkS seconds and switch off, ipKa the peak.',
    },
    show: { type: "array", items: { type: "string" }, description: 'Names of buses or equipment, or "buses" for a longer table.' },
  },
  additionalProperties: false,
} as const;

export const runShortCircuitTool = (store: GridStore): Tool => ({
  name: "run_short_circuit",
  title: "Run short circuit",
  description: DESCRIPTION,
  inputSchema: INPUT_SCHEMA,
  run: ({ case: extreme, fault, tkS, lvTolPercent, switchgear, show, ...given }) => {
    // powerlib checks them, because its messages say what is wrong.
    const options = withoutNulls({ case: extreme, fault, tkS, lvTolPercent }) as ShortCircuitOptions;
    const [ratings, names] = [readSwitchgear(switchgear), readShow(show)];
    const kept = keepGrid(store, given);
    const { result: answer } = calculate(
      kept,
      (network) => {
        const { results, missing } = calculateFaults(network, options);
        const hasCurrent = findPlaces(results[0]);
        const { data, others } = detailsOf(network, names.filter((name) => !hasCurrent(name)), { results: "buses" });
        const details = { switchgear: ratings, missing, show: [...names.filter(hasCurrent), ...others] };
        return [summarizeShortCircuit(network, results, details), ...data].join("\n\n");
      },
      refuse,
    );
    return [`gridId: ${kept.id}`, ...kept.done, answer].join("\n");
  },
});

/** Buses have a row in the table, and in the lowest case also the open ends of lines. Of everything else, there is only data. */
function findPlaces({ case: extreme, buses, openEnds }: ShortCircuitResult): (name: string) => boolean {
  const names = new Set([...buses, ...(extreme === "min" ? openEnds : [])].map(({ name }) => name));
  return (name) => name === "buses" || names.has(name);
}

/** By how much a fault from two phases to earth has to be above the others to get a place in the answer. */
const NOTABLE = 1.005;

/**
 * Faults to earth always come with the others, because nobody has to think of them then. If the data for them is missing, the
 * others still come.
 */
function calculateFaults(
  network: Network, options: ShortCircuitOptions,
): { results: ShortCircuitResult[]; missing: readonly string[] } {
  const usual: Fault = options.case === "min" ? "2ph" : "3ph";
  const results: ShortCircuitResult[] = [];
  let missing: readonly string[] = [];
  for (const fault of new Set<Fault>([options.fault ?? usual, usual, "1ph"])) {
    try {
      results.push(runShortCircuit(network, { ...options, fault }));
    } catch (error) {
      const isLeftOut = fault !== usual && error instanceof NetworkError && error.problems.every(isMissing);
      if (!isLeftOut) throw error;
      missing = error.problems;
    }
  }
  // Where the way through the earth is easy, or where it is mostly resistance, this can be the highest current of all.
  if (usual === "3ph" && missing.length === 0 && options.fault !== "2ph-earth") {
    const both = runShortCircuit(network, { ...options, fault: "2ph-earth" });
    const isHighest = both.buses.some(({ ikssKa }, i) => results.every(({ buses }) => ikssKa > NOTABLE * buses[i].ikssKa));
    if (isHighest) results.push(both);
  }
  return { results, missing };
}

const isMissing = (problem: string): boolean => problem.includes(" missing, ");

/** Without data of the sources there is no result, and nobody but the user can have it. */
function refuse(mistakes: string): Refusal {
  if (/^- (The options|switchgear)/.test(mistakes)) {
    return { because: "mistakes in the arguments", advice: "Send its gridId and the corrected arguments." };
  }
  const problems = mistakes.split("\n");
  if (!problems.some(isMissing)) return CORRECT_IT;
  return {
    because: problems.every(isMissing) ? "missing data" : "missing data and mistakes",
    advice:
      "Ask the user for what is missing, and do not make it up, because the currents depend on it. Then send only what is " +
      'new, as changes to this grid. With the name "*", a value counts for a whole list.',
  };
}
