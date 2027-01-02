import { type GridChanges, gridSchema, type OutageKind, runPowerFlow } from "powerlib";
import { compareOutages, compareVariants, OPTIONS } from "./compare.ts";
import { GRID_FIELDS } from "./describe-grid.ts";
import { gridAsTables, summarizeWithData } from "./grid-details.ts";
import type { GridStore } from "./grid-store.ts";
import { EXAMPLE } from "./grid-tables.ts";
import { calculate, keepGrid, type KeptGrid } from "./kept-grid.ts";
import { aboutOneMoment } from "./one-moment.ts";
import { answerOverTime, readOverTime } from "./over-time.ts";
import { OUTAGES, readOutages, readShow, readVariants } from "./read-arguments.ts";
import { type Tool, ToolError } from "./tool.ts";
import { inSameDraw, OutOfTime, phaseDrawer } from "./unknown-phases.ts";

const DESCRIPTION = `Calculates voltages, power flows, loading and losses of a three-phase AC grid, also with equipment on a single phase, at one moment or over a day or year (overTime), with the same results as pandapower. Use it for every question that depends on these numbers. Generators stop at minQMvar and maxQMvar.

Twenty or more homes or cars never have full power all at once. If their full power is all you know, calculate a year (overTime), unless the user names a moment. Homes in a file need a profile for it too.

Send the whole grid once, as grid, gridTables or gridFile. The answer contains its gridId. After that, send only the gridId and changes. To compare options, send them all as variants in one call. To see what failures do, use outages. Both also work in the first call, together with the grid.

Read the warnings before you use the numbers. They name values that are probably wrong. Do not make up electrical data. If a line or transformer comes without any, use a stdType from find_standard_types, and tell the user.`;

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    grid: {
      ...gridSchema,
      properties: GRID_FIELDS,
      description:
        "The whole grid. Names are unique within a list, and fields such as bus or fromBus hold the name of a bus. inService " +
        "is true by default. Leave out what you do not know, except for required fields.",
    },
    gridTables: {
      type: "object",
      description:
        `In place of grid if it has more than about 10 buses. The same lists and fields, but as tables, which are shorter: ` +
        `{"buses": ${EXAMPLE}}. null stands for what you do not know.`,
    },
    gridFile: {
      type: "string",
      description:
        "Path of a grid file, in place of grid, exactly as the user gave it, such as ~/Documents/grid.json. From " +
        "pandapower (to_json), MATPOWER (.m), or JSON like grid or gridTables. Do not read or copy the file yourself.",
    },
    gridId: { type: "string", description: "The gridId of an earlier answer, in place of grid." },
    changes: {
      type: "object",
      description:
        "Changes to make first, with the same lists and fields as in grid. An item with an existing name changes only the " +
        'fields it gives, one with a new name is added, and "*" changes every item in the list. Numbers can be relative: ' +
        'loads [{"name": "*", "scaling": "+20%"}] is 20% more load everywhere. loads [{"name": "Charger *", "every": 2, ' +
        '"pMw": 0.0037, "phase": "unknown", "profile": "single car"}] adds one at every second bus with a load, and the same works ' +
        "in staticGenerators and batteries. inService: false takes equipment out. null sets a field back to its default.",
    },
    variants: {
      type: "array",
      items: { type: "object" },
      description:
        "Options to compare, such as cable types, tap positions or loads. Each one has the form of changes and is made to " +
        "the same grid on its own. A name is optional. To find a limit, send about 20 values at once, then finer ones.",
    },
    outages: {
      type: "array",
      items: { type: "string", enum: OUTAGES },
      description: "Takes out each of these, one at a time, and lists the worst outages first.",
    },
    overTime: {
      type: "object",
      properties: {
        profiles: {
          description:
            "Values over time: the path of a CSV file, as the user gave it (columns named after profiles, or in kW after " +
            'equipment), or the values of one day, such as {"shop": [0.1, 0.1, 0.3]}. Built in, a year in Germany: "home", ' +
            '"heat pump", "electric car" (the average of many), "single car" (on and off, another one for each load), ' +
            '"solar" (average of all directions), "solar south" (or east, west), and for the whole country "German load", ' +
            '"German solar", "German onshore wind" (or offshore).',
        },
        from: { type: "string", description: 'Such as "2025-07-01", to calculate a part.' },
        to: { type: "string" },
        limits: {
          type: "object",
          description: 'Default {"loadingPercent": 100, "vmLowerPu": 0.9, "vmUpperPu": 1.1, "unbalancePercent": 2}.',
        },
      },
      description:
        "Calculates every step of a day or year: hours above limits, worst moments, energy and losses in MWh. {} is enough " +
        "if the values are built in or in gridFile. A load or generator with a profile gets pMw times its values, or with " +
        "mwhPerYear the size that adds up to that. Others stay constant. So for homes in a file without values, start changes " +
        'with loads [{"name": "*", "profile": "home", "mwhPerYear": 3}]. If the user has no measured values, use the built-in ' +
        "ones and say so.",
    },
    show: {
      type: "array",
      items: { type: "string" },
      description:
        'Details to add: a list such as "buses" or "switches", or "sources", for a table, names for single items, ' +
        'their data and what is connected to them, or "grid" for the whole grid. A small grid comes with its tables. ' +
        'With overTime also "months", or a time for everything at that moment.',
    },
  },
  additionalProperties: false,
} as const;

export const runPowerFlowTool = (store: GridStore): Tool => ({
  name: "run_power_flow",
  title: "Run power flow",
  description: DESCRIPTION,
  inputSchema: INPUT_SCHEMA,
  run: ({ variants, outages, overTime, show, ...given }) => {
    const [options, kinds, details] = [readVariants(variants), readOutages(outages), readShow(show)];
    if (options.length > 0 && kinds.length > 0) {
      throw new ToolError("Send either variants or outages. For the outages of one variant, make it with changes.");
    }
    const time = readOverTime(overTime);
    if (time !== undefined && kinds.length > 0) {
      const instead = "For equipment that is out all the time, send a variant that sets its inService to false.";
      throw new ToolError(`Outages are only calculated for one moment, so send them without overTime. ${instead}`);
    }
    const kept = keepGrid(store, given);
    const names = details.filter((name) => name !== "grid");
    try {
      const answer = time === undefined ? answerNow(kept, options, kinds, names) : answerOverTime(kept, options, time, names);
      const inFull = details.includes("grid") ? [gridAsTables(kept.grid)] : [];
      return [`gridId: ${kept.id}`, ...kept.done, answer, ...inFull].join("\n");
    } catch (error) {
      if (!(error instanceof OutOfTime)) throw error;
      throw new ToolError([...kept.done, TOO_LARGE + howToGoOn(time !== undefined), `The grid is kept as ${kept.ids}.`].join("\n"));
    }
  },
});

/** What a model hears if there is not even time for a few draws. Each of these steps takes much less. */
const TOO_LARGE = "Nothing was calculated, because this takes too long. The grid is large, and phases in it are unknown. ";
const howToGoOn = (isOverTime: boolean): string => isOverTime
  ? 'First calculate it without phase "unknown", which spreads everything evenly. Then calculate the worst days of that with it, ' +
    "each in a call of its own, with from and to in overTime. If a day takes too long as well, calculate its worst hours."
  : 'Calculate it without phase "unknown", which spreads everything evenly. Uneven phases make voltages and loadings worse than that.';

/** The answer about one moment. */
function answerNow(kept: KeptGrid, variants: readonly GridChanges[], outages: readonly OutageKind[], show: string[]): string {
  if (variants.length > 0) return compareVariants(kept, variants, show);
  if (outages.length > 0) return compareOutages(kept, outages, show);
  const { result: { grid, result } } = calculate(kept, (network) => {
    const [grid] = inSameDraw([{ network, drawn: phaseDrawer(OPTIONS)(network) }]);
    return { grid, result: runPowerFlow(grid.network, OPTIONS) };
  });
  return aboutOneMoment(summarizeWithData(grid, result, show), [grid.network], grid.drawn !== undefined);
}
