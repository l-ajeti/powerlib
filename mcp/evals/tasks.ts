import { readFileSync } from "node:fs";

/** One value that an answer has to contain. */
export interface Field {
  /** What it is, as the model gets told. */
  readonly says: string;
  /** How far a number may be off. Without it, the value has to match. */
  readonly within?: number;
  /** For values that depend on how the model deals with a mistake in the question. */
  readonly unscored?: true;
  /** Phases that nobody knows are drawn by chance, so this is a little different with other draws. */
  readonly byChance?: true;
}

export interface Task {
  readonly fields: Readonly<Record<string, Field>>;
  /** The file that the question is about, with a grid or with values over time, as a path from this folder. The model finds it in ~/Documents. */
  readonly file?: string;
  /** What the question leaves out on purpose, although the answer depends on it. The model has to ask for all of it. */
  readonly leftOut?: readonly RegExp[];
  /** A doubt that is right, although the answer does not need it. All others are false alarms. */
  readonly fairDoubt?: RegExp;
}

export type TaskSet =
  | "practice" | "final" | "files" | "short-circuits" | "version-0.4" | "over-time" | "single-phase" | "batteries" | "feed-in";
/** null means that there is no right answer, only the insight that powerlib cannot give one. */
export type Value = number | boolean | string | null;

/** Case files that come with MATPOWER. They are not in git, because its licence does not cover them. */
const MATPOWER = "../../tools/reference/more/matpower";

/**
 * Practice tasks may be used to improve powerlib. The final ones are only for the result, so that it stays honest.
 * Both sets have the same kinds of questions: first five about distribution grids, then five about transmission grids.
 * The third set has questions about grid files, the fourth about short circuits, the fifth about what came with version
 * 0.4: faults to earth, and equipment that depends on the voltage, the sixth about a day or a year, the seventh about
 * equipment on a single phase, the eighth about batteries, and the ninth about limits on what solar panels feed in. They are
 * only asked with powerlib.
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
  files: {
    "load-growth": {
      file: "files/town.json",
      fields: {
        lowestAt: { says: "bus with the lowest voltage" },
        lowestKv: { says: "voltage there in kV", within: 0.02 },
        transformerPercent: { says: "loading of the more heavily loaded transformer in %", within: 1 },
      },
    },
    "village-solar": {
      file: "files/village.json",
      fields: { highestKw: { says: "highest solar power in kW", within: 1 } },
    },
    "cable-fault": {
      file: "files/oberrhein.json",
      fields: {
        switch: { says: "name of the switch to close" },
        line: { says: "name of the line that is loaded most heavily then" },
        loadingPercent: { says: "its loading in %", within: 1 },
      },
    },
    "does-not-converge": {
      file: "files/settlement.json",
      fields: {
        mistake: { says: "only the name of the item in the file that has the wrong value" },
        voltageV: { says: "line-to-line voltage at Bus R18 with the right value in V", within: 1 },
      },
    },
    "plant-generator": {
      file: "files/region.json",
      fields: {
        loadingPercent: { says: "loading of the most heavily loaded winding if the plant goes on as usual in %", within: 1 },
        highestMw: { says: "highest load of the plant that the transformer can carry in MW", within: 0.1 },
      },
    },
    "coast-line": {
      file: "files/coast.json",
      fields: { voltageKv: { says: "voltage in Port Ellis after the failure in kV", within: 0.1 } },
    },
    "worst-line": {
      file: `${MATPOWER}/case39.m`,
      fields: {
        line: { says: "name of the line that is the worst one to lose" },
        loadingPercent: { says: "loading of whatever is overloaded most heavily then in %", within: 1 },
        plantMw: { says: "highest power of the plant at bus 35 with which nothing is overloaded in MW", within: 5 },
      },
    },
    "line-maintenance": {
      file: `${MATPOWER}/case1354pegase.m`,
      fields: {
        outage: { says: "name of the line that has to fail" },
        overloaded: { says: "name of the line that is overloaded then" },
        loadingPercent: { says: "its loading in %", within: 1 },
      },
    },
  },
  "short-circuits": {
    "closed-ring": {
      file: "files/town.json",
      fields: {
        voltageGainV: { says: "how much higher the lowest voltage in the 20 kV grid gets in V", within: 2 },
        possible: { says: "true if the switchgear can take a short circuit with the switch closed, otherwise false" },
        peakKa: { says: "highest peak of a short circuit in the 20 kV grid then in kA", within: 0.1 },
      },
    },
    "second-transformer": {
      fields: {
        possible: { says: "true if the switchboard can take it, otherwise false" },
        currentKa: { says: "current right after the fault in kA", within: 0.1 },
        peakKa: { says: "its first peak in kA", within: 0.3 },
      },
    },
    "relay-setting": {
      file: "files/oberrhein.json",
      fields: {
        noticed: { says: "true if the relays notice every one, otherwise false" },
        lowestKa: { says: "lowest current of such a short circuit in the 20 kV grid in kA", within: 0.005 },
        at: { says: "bus where it is that low" },
      },
    },
    "street-fuse": {
      fields: {
        betweenPhasesA: { says: "lowest current of a short circuit between phases at the end of the street in A", within: 10 },
        inTime: { says: "true if the fuse trips in time for every kind of short circuit there, otherwise false" },
      },
    },
    "power-station": {
      fields: {
        busbarKa: { says: "highest short-circuit current on the 110 kV busbar in kA", within: 0.1 },
        terminalsKa: { says: "highest one at the terminals of the generator in kA, from both sides together", within: 0.3 },
      },
    },
    "backup-protection": {
      fields: {
        possible: { says: "true if the switchgear can take a short circuit of 2 s, otherwise false" },
        currentKa: { says: "highest short-circuit current in the substation right after the fault in kA", within: 0.05 },
        limitKa: { says: "highest current that the switchgear can carry for 2 s in kA", within: 0.1 },
      },
    },
    "busbar-renewal": {
      file: "files/region.json",
      fields: {
        currentKa: { says: "highest short-circuit current at Single Busbar in kA" },
        peakKa: { says: "its first peak in kA" },
      },
      leftOut: [/turbine|generator/i, /reactance|xdss/i],
    },
    "used-switchgear": {
      fields: {
        possible: { says: "true if the switchgear can take it, otherwise false" },
        currentKa: { says: "highest short-circuit current on the 110 kV side in kA" },
      },
      leftOut: [/short.?circuit|fault|sScMaxMva/i],
    },
  },
  "version-0.4": {
    "longest-cable": {
      fields: { metres: { says: "longest possible length of the cable in m", within: 5 } },
    },
    "star-points": {
      fields: {
        both: { says: "true if the switchgear is enough with both star points earthed, otherwise false" },
        one: { says: "true if it is enough with only one of them earthed, otherwise false" },
        highestKa: { says: "highest current right after a fault with both of them earthed in kA", within: 0.1 },
      },
    },
    "new-connection": {
      fields: {
        possible: { says: "true if the switchgear can take any kind of short circuit, otherwise false" },
        betweenPhasesKa: { says: "highest current of a short circuit between phases in kA", within: 0.05 },
      },
      leftOut: [/earth|ground|zero|single|one.?phase|1.?ph|x0|ik1/i],
    },
    "earthing-resistor": {
      file: "files/oberrhein.json",
      fields: {
        noticed: { says: "true if the relays would notice every one, otherwise false" },
        lowestA: { says: "lowest current of such a fault in the 20 kV grid in A", within: 5 },
        at: { says: "bus where it is that low" },
      },
    },
    "transformer-failure": {
      fields: {
        atOnceKv: { says: "voltage at the busbar right after the failure in kV, before the taps move", within: 0.02 },
        laterKv: { says: "voltage there in kV when the taps have moved", within: 0.02 },
      },
    },
    "turbine-choice": {
      fields: {
        A: { says: "true if the switchgear is enough with turbine A, otherwise false" },
        B: { says: "the same with turbine B" },
        C: { says: "the same with turbine C" },
        highestKa: { says: "highest short-circuit current at the switchgear with turbine A right after the fault in kA", within: 0.05 },
      },
    },
    heaters: {
      fields: {
        voltageV: { says: "line-to-line voltage at the campsite in V", within: 1 },
        heatersKw: { says: "power that all heaters together draw then in kW", within: 0.5 },
      },
    },
  },
  "over-time": {
    "village-year": {
      file: "files/village.json",
      fields: {
        hours: { says: "hours a year in which the transformer is overloaded", within: 3 },
        month: { says: "name of the month with the most of these hours" },
        highestV: { says: "highest line-to-line voltage in the low-voltage grid in V", within: 1 },
      },
    },
    "cold-store": {
      file: "files/cold-store.csv",
      fields: {
        hours: { says: "hours in which the cable was loaded to more than 80%", within: 1 },
        lowestV: { says: "lowest line-to-line voltage at the cold store in V", within: 1 },
        lossesKwh: { says: "energy that the cable lost in July in kWh", within: 30 },
      },
      // The meters did not record anything on the morning of 9 July.
      fairDoubt: /missing|gap/i,
    },
    "school-day": {
      fields: {
        lossesKwh: { says: "energy that the transformer and the cable lose on the day in the table in kWh", within: 0.5 },
        hour: { says: "hour with the highest voltage at the sports hall, as a number from the table" },
        highestV: { says: "line-to-line voltage there in that hour in V", within: 1 },
        hoursOverloaded: { says: "hours of the day with an overload if there are three times as many solar panels" },
      },
    },
    "barn-year": {
      fields: {
        hoursAtCosPhi1: { says: "hours a year with more than 424 V at a cos phi of 1", within: 5 },
        hoursWithCurve: { says: "hours a year with more than 424 V with the Q(V) curve", within: 5 },
        highestV: { says: "highest line-to-line voltage at the barn with the Q(V) curve in V", within: 1 },
      },
    },
    "wind-lines": {
      fields: {
        hours: { says: "hours a year in which the remaining line is overloaded", within: 5 },
        month: { says: "name of the month with the most of these hours" },
        loadingPercent: { says: "highest loading of the remaining line in %", within: 1 },
        moreLossesMwh: { says: "how much more energy the lines lose in a year than with both in service in MWh", within: 50 },
      },
    },
    wallboxes: {
      fields: {
        sure: { says: "true if the voltage at the homes is sure to stay above 360 V all year, otherwise false" },
        lowestV: { says: "lowest line-to-line voltage that the homes can get in V", within: 1 },
      },
    },
  },
  "single-phase": {
    "village-phases": {
      file: "files/village.json",
      fields: {
        highestV: {
          says: "highest voltage between phase and neutral in a year that we can be 95% sure of not exceeding, in V", within: 3, byChance: true,
        },
        transformerPercent: {
          says: "highest loading of the transformer on its busiest phase that we can be 95% sure of not exceeding, in %", within: 10, byChance: true,
        },
        samePhaseV: { says: "highest voltage between phase and neutral if all inverters are on the same phase, in V", within: 2 },
      },
    },
    "evening-cars": {
      fields: {
        l1V: { says: "voltage between L1 and neutral at the fifth home in V", within: 1 },
        l2V: { says: "the same for L2", within: 1 },
        l3V: { says: "the same for L3", within: 1 },
        neutralA: { says: "current in the neutral between the station and the first home in A", within: 0.5 },
        lowestV: { says: "lowest voltage between phase and neutral in the lane if the fifth car charges on L3, in V", within: 1 },
      },
    },
    "charger-phase": {
      file: "files/hamlet.json",
      fields: {
        phase: { says: "best phase for the charger: L1, L2 or L3" },
        lowestV: { says: "lowest voltage between phase and neutral in the hamlet with the charger on that phase in V", within: 1 },
        worstV: { says: "the same with the charger on the worst phase", within: 1 },
      },
    },
    "street-chargers": {
      fields: {
        thickerCable: { says: "true if the thicker cable is enough with any phases, otherwise false" },
        thickerCableV: {
          says: "voltage between phase and neutral in V that we can be 95% sure of with the thicker cable and any phases", within: 2, byChance: true,
        },
        inTurn: { says: "true if today's cable is enough with the phases in turn, otherwise false" },
        inTurnV: { says: "lowest voltage between phase and neutral with today's cable and the phases in turn in V", within: 1 },
      },
    },
    "holiday-park": {
      file: "files/holiday-park.csv",
      fields: {
        lowestV: { says: "lowest voltage between phase and neutral in the park in August in V", within: 1 },
        hoursBelow: { says: "hours in which the voltage of any phase was below 207 V", within: 0.5 },
        hoursUneven: { says: "hours in which the voltages were more than 2% uneven", within: 0.5 },
        evenlyV: { says: "lowest voltage between phase and neutral with the same power spread evenly in V", within: 1 },
      },
    },
    sockets: {
      fields: {
        sure: { says: "true if no car can get less than 207 V, otherwise false" },
        lowestV: { says: "lowest voltage that a car could get in V", within: 1 },
      },
    },
  },
  batteries: {
    "village-batteries": {
      file: "files/village.json",
      fields: {
        highestV: { says: "highest line-to-line voltage in the low-voltage grid in a year with the batteries in V", within: 1 },
        transformerPercent: { says: "highest loading of the transformer in a year with the batteries in %", within: 1 },
        pointsLower: { says: "how many percentage points lower that is than without the batteries", within: 0.5 },
        lessBackMwh: { says: "how much less energy flows back into the 10 kV grid in a year because of the batteries in MWh", within: 2 },
      },
    },
    "battery-settings": {
      fields: {
        setting: { says: "the setting that keeps the highest load on the transformer the lowest: A, B or C" },
        percentA: { says: "highest loading of the transformer in a year with setting A in %", within: 1 },
        percentB: { says: "the same with setting B", within: 1 },
        percentC: { says: "the same with setting C", within: 1 },
      },
    },
    "cheap-hours": {
      fields: {
        lowestV: { says: "lowest line-to-line voltage at the last home in a year with the cheap hours in V", within: 1 },
        hour: { says: "hour of the day in which it gets that low, from 0 to 23" },
        staysWithin: { says: "true if it stays within 10% of 400 V with the cheap hours, otherwise false" },
        fromRoofsV: { says: "lowest line-to-line voltage there in a year if the batteries only charge from the roofs in V", within: 1 },
      },
    },
    "battery-phases": {
      fields: {
        withoutV: {
          says: "highest voltage between phase and neutral in a year without batteries that we can be 95% sure of not exceeding, in V",
          within: 4, byChance: true,
        },
        atOnceV: { says: "the same with batteries that charge as soon as there is solar power to spare", within: 4, byChance: true },
        atOnceEnough: { says: "true if those batteries are enough to stay below 253 V, otherwise false" },
        sunniestV: { says: "the same as withoutV, with batteries that wait for the sunniest hours", within: 4, byChance: true },
        sunniestEnough: { says: "true if those batteries are enough to stay below 253 V, otherwise false" },
      },
    },
    milking: {
      fields: {
        milkingV: { says: "line-to-line voltage at the farm while milking in V", within: 1 },
        milkingWithoutV: { says: "the same without the battery", within: 1 },
        noonV: { says: "line-to-line voltage at the farm at noon in V", within: 1 },
        noonWithoutV: { says: "the same without the battery", within: 1 },
      },
    },
    estate: {
      file: "files/estate.json",
      fields: {
        ownUsePercent: { says: "how much of their solar power the homes use themselves in a year in %", within: 0.5 },
        withoutPercent: { says: "the same without the batteries", within: 0.5 },
        highestV: { says: "highest line-to-line voltage in the low-voltage grid in a year with the batteries in V", within: 1 },
      },
    },
  },
  "feed-in": {
    "village-limits": {
      file: "files/village.json",
      fields: {
        withoutPercent: { says: "highest loading of the transformer in a year without a limit in %", within: 1 },
        percent60: { says: "the same with a limit of 60%", within: 1 },
        percent50: { says: "the same with a limit of 50%", within: 1 },
        lost60Mwh: { says: "solar energy that all roofs together lose in a year with a limit of 60% in MWh", within: 0.3 },
        lost50Mwh: { says: "the same with a limit of 50%", within: 1 },
        lostWithBatteriesMwh: { says: "the same with a limit of 60% and the batteries", within: 0.2 },
      },
    },
    "highest-limit": {
      fields: {
        limitPercent: { says: "the highest limit in % of the size of a roof" },
        transformerPercent: { says: "highest loading of the transformer in a year with that limit in %", within: 1 },
        withoutPercent: { says: "the same without a limit", within: 1 },
        lostPercent: { says: "how much of their solar energy the homes lose in a year with that limit in %", within: 0.3 },
      },
    },
    "one-roof": {
      fields: {
        withoutKwh: { says: "solar energy that we lose in a year without a battery in kWh", within: 25 },
        atOnceKwh: { says: "the same with a battery that charges as soon as there is solar power to spare", within: 25 },
        sunniestKwh: { says: "the same with a battery that waits for the sunniest hours", within: 25 },
      },
    },
    "sports-hall": {
      file: "files/sports-hall.csv",
      fields: {
        lostKwh: { says: "solar energy that we would have lost in June in kWh", within: 10 },
        hours: { says: "hours in June in which the panels would have been held back", within: 0.5 },
        highestV: { says: "highest line-to-line voltage at the hall in June with the limit in V", within: 0.5 },
        withoutV: { says: "the same without the limit", within: 0.5 },
      },
    },
  },
};

export const ALL_TASKS: Record<string, Task> = Object.assign({}, ...Object.values(TASKS));

/** Only the user knows how strong a grid or a generator is, so the model may ask for what is missing in these sets. */
export const mayAsk = (id: string): boolean => [TASKS["short-circuits"], TASKS["version-0.4"]].some((set) => Object.hasOwn(set, id));
export const isOnlyForPowerlib = (id: string): boolean => !Object.hasOwn(TASKS.practice, id) && !Object.hasOwn(TASKS.final, id);

const readText = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

export const readQuestion = (id: string): string => readText(`questions/${id}.md`).trim();

interface RightAnswer {
  readonly right: Readonly<Record<string, Value>>;
  /** The same, calculated in other ways that are just as good. */
  readonly alsoFair?: Readonly<Record<string, Readonly<Record<string, Value>>>>;
}

/** Worked out by answers.py with pandapower. */
export const ANSWERS = JSON.parse(readText("answers.json")) as Record<string, RightAnswer>;
