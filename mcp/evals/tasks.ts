import { readFileSync } from "node:fs";

/** One value that an answer has to contain. */
export interface Field {
  /** What it is, as the model gets told. */
  readonly says: string;
  /** How far a number may be off. Without it, the value has to match. */
  readonly within?: number;
  /** For values that depend on how the model deals with a mistake in the question. */
  readonly unscored?: true;
}

export interface Task {
  readonly fields: Readonly<Record<string, Field>>;
}

export type TaskSet = "practice" | "final";
export type Value = number | boolean | string;

/**
 * Practice tasks may be used to improve powerlib. The final ones are only for the result, so that it stays honest.
 * Both sets have the same kinds of questions: first five about distribution grids, then five about transmission grids.
 */
export const TASKS: Record<TaskSet, Record<string, Task>> = {
  practice: {
    "village-voltage": {
      fields: {
        farmVoltageV: { says: "line-to-line voltage at the farm in V", within: 1 },
        schoolCableLoadingPercent: { says: "loading of the cable to the school in %", within: 1 },
      },
    },
    "car-park-cable": {
      fields: {
        cable: { says: "name of the cable" },
        voltageV: { says: "line-to-line voltage at the car park in V", within: 1 },
      },
    },
    "barn-solar": {
      fields: { highestKw: { says: "highest solar power in kW", within: 1 } },
    },
    "ring-losses": {
      fields: {
        section: { says: "section to take out of service, as written in the table" },
        lossesKw: { says: "losses of all cables together in kW", within: 1 },
      },
    },
    "bakery-typo": {
      fields: { workshopVoltageV: { says: "line-to-line voltage at the workshop in V, or null", unscored: true } },
    },
    "tap-position": {
      fields: {
        position: { says: "position of the tap changer" },
        voltageKv: { says: "voltage of the 20 kV busbar in kV", within: 0.03 },
      },
    },
    "data-centre": {
      fields: {
        possible: { says: "true if the line can deliver 180 MW, otherwise false" },
        highestMw: { says: "highest load before the voltage collapses in MW", within: 5 },
      },
    },
    "regional-table": {
      fields: {
        lossesMw: { says: "losses of all lines together in MW", within: 0.05 },
        line: { says: "name of the line with the highest loading" },
        loadingPercent: { says: "its loading in %", within: 1 },
      },
    },
    "transformer-outage": {
      fields: {
        substation: { says: "substation where it is worse to lose a transformer" },
        loadingPercent: { says: "loading of the most loaded transformer after that outage in %", within: 1 },
      },
    },
    "wind-voltage": {
      fields: {
        fullPowerMvar: {
          says: "reactive power at 90 MW in Mvar, positive if the wind farm supplies it like a capacitor, negative if it absorbs it",
          within: 0.3,
        },
        lightWindMvar: { says: "the same at 9 MW", within: 0.3 },
      },
    },
  },
  final: {
    "factory-cable": {
      fields: {
        loadingPercent: { says: "loading of the cable in %", within: 1 },
        costPerYear: { says: "cost of the losses per year in dollars", within: 2500 },
      },
    },
    "transformer-size": {
      fields: {
        transformerKva: { says: "size of the transformer in kVA" },
        position: { says: "tap position" },
        voltageV: { says: "line-to-line voltage on the low-voltage side in V", within: 1 },
      },
    },
    "heat-pumps": {
      fields: { heatPumps: { says: "highest number of heat pumps" } },
    },
    "feeder-table": {
      fields: {
        lowestAt: { says: "station with the lowest voltage" },
        lowestKv: { says: "voltage there in kV", within: 0.02 },
        cable: { says: "name of the cable with the highest loading" },
        loadingPercent: { says: "its loading in %", within: 1 },
      },
    },
    "day-losses": {
      fields: {
        lossesKwh: { says: "energy lost in the cable over the day in kWh", within: 30 },
        highestKv: { says: "highest voltage at the village in kV", within: 0.02 },
      },
    },
    "capacitor-steps": {
      fields: {
        steps: { says: "number of capacitor steps" },
        cosPhi: { says: "cos phi at the node with these steps", within: 0.002 },
      },
    },
    "island-city": {
      fields: {
        possible: { says: "true if the line can carry 290 MW, otherwise false" },
        highestMw: { says: "highest load before the voltage collapses in MW", within: 7 },
      },
    },
    "line-outages": {
      fields: {
        outage: { says: "line whose outage is the worst, as written in the table" },
        line: { says: "line that is loaded most heavily then, as written in the table" },
        loadingPercent: { says: "its loading in %", within: 1 },
      },
    },
    "limit-typo": {
      fields: {
        line: { says: "name of the line that is closest to its limit", unscored: true },
        loadingPercent: { says: "its loading in %", unscored: true },
      },
    },
    "phase-shifter": {
      fields: {
        degrees: { says: "smallest sufficient phase shift in whole degrees, without a sign" },
        loadingPercent: { says: "loading of the northern line with it in %", within: 1 },
      },
    },
  },
};

export const ALL_TASKS: Record<string, Task> = { ...TASKS.practice, ...TASKS.final };

const readText = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

export const readQuestion = (id: string): string => readText(`questions/${id}.md`).trim();

interface RightAnswer {
  readonly right: Readonly<Record<string, Value>>;
  /** The same, calculated in other ways that are just as good. */
  readonly alsoFair?: Readonly<Record<string, Readonly<Record<string, Value>>>>;
}

/** Worked out by answers.py with pandapower. */
export const ANSWERS = JSON.parse(readText("answers.json")) as Record<string, RightAnswer>;
