import { runShortCircuit, type ShortCircuitOptions, summarizeShortCircuit } from "powerlib";
import type { GridStore } from "./grid-store.ts";
import { calculate, CORRECT_IT, keepGrid, type Refusal } from "./kept-grid.ts";
import { readNames, readSwitchgear, withoutNulls } from "./read-arguments.ts";
import type { Tool } from "./tool.ts";

const DESCRIPTION = `Calculates the short-circuit current at every bus after IEC 60909, like pandapower: right after the fault (Ik''), the first peak (ip) and the steady current that heats as much (Ith). Use it for every question about short circuits, such as whether switchgear can take them. Faults to earth are not possible yet.

It takes a grid in the same ways as run_power_flow, and a gridId works in both. If data is missing, the answer names all of it. Ask the user for it and never make it up. Tell the user what was assumed.`;

/** Names the fields that run_power_flow leaves out. */
const GRID =
  "As in run_power_flow, and more for short circuits. externalGrids: sScMaxMva, rxMax (R/X), to earth ik1MaxKa (0 if not " +
  "earthed) or x0xMax (X0/X) and r0x0Max, and for case min sScMinMva, rxMin, ik1MinKa, x0xMin, r0x0Min. generators: snMva, " +
  "xdssPu, optional vnKv, cosPhi, rdssOhm, pgPercent, powerStationTrafo (a transformer for this generator alone), or k for " +
  'an inverter. staticGenerators: snMva, k (short-circuit over rated current), generatorType "current_source", "async" or ' +
  '"async_doubly_fed". A list motors: name, bus, pnMechMw, cosPhi, lrcPu (starting over rated current), optional vnKv, rx, ' +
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
      enum: ["3ph", "2ph"],
      description: "Between 3 phases (default for max) or 2 (default for min).",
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
    show: { type: "array", items: { type: "string" }, description: 'Buses to add by name, or "buses" for a longer table.' },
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
    const details = { switchgear: readSwitchgear(switchgear), show: readNames(show, "show") };
    const kept = keepGrid(store, given);
    const { result: answer } = calculate(
      kept, (network) => summarizeShortCircuit(network, runShortCircuit(network, options), details), refuse,
    );
    return [`gridId: ${kept.id}`, ...kept.done, answer].join("\n");
  },
});

/** Without data of the sources there is no result, and nobody but the user can have it. */
function refuse(mistakes: string): Refusal {
  if (/^- (The options|switchgear)/.test(mistakes)) {
    return { because: "mistakes in the arguments", advice: "Send its gridId and the corrected arguments." };
  }
  const isMissing = mistakes.split("\n").map((line) => line.includes(" missing, "));
  if (!isMissing.includes(true)) return CORRECT_IT;
  return {
    because: isMissing.includes(false) ? "missing data and mistakes" : "missing data",
    advice:
      "Ask the user for what is missing, and do not make it up, because the currents depend on it. Then send only what is " +
      'new, as changes to this grid. With the name "*", a value counts for a whole list.',
  };
}
