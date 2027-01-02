import { CARS, LEVELS, ONE_CHARACTER, PACKED } from "./germany-2019-values.ts";
import type { Profiles, TypicalValues } from "./profiles.ts";

/** In quarter hours. */
const [DAY, WEEK, YEAR] = [96, 7 * 96, 365 * 96];

/** Many roofs together face all of these ways. */
const FACING = { "solar south": "south", "solar east": "east", "solar west": "west" } as const;
const MIX = Object.keys(FACING) as Array<keyof typeof FACING>;
type Name = keyof typeof PACKED | "solar";
const SINGLE_CAR = "single car";

const SMARD = "all of Germany in 2019, from Bundesnetzagentur | SMARD.de";
const TYPICAL: Record<Name | typeof SINGLE_CAR, TypicalValues> = {
  "home": {
    about: "the mean of 26 measured homes in Germany in 2019, with 3 MWh each. Single homes have higher peaks.",
    mwhPerYear: 3,
  },
  "heat pump": {
    about: "the mean of 7 measured heat pumps in Germany in 2019, with 3.5 MWh each. They take heat from water. Those that " +
      "use air need more on cold days.",
    mwhPerYear: 4.5,
  },
  "electric car": {
    about: "the mean of 200 simulated cars in Germany that charge at home as soon as they arrive. Single cars have higher peaks.",
    mwhPerYear: 2, one: SINGLE_CAR,
  },
  [SINGLE_CAR]: {
    about: `${CARS.length} simulated cars in Germany that charge at home as soon as they arrive, another one for each load. Without ` +
      "mwhPerYear, each needs 2 MWh a year.",
    mwhPerYear: 2, highestMw: 0.022, several: "electric car",
  },
  "solar": {
    about: "the mean of three plants in Germany that face south, east and west, measured in 2019. With about 1,000 MWh per MW " +
      "of their panels, it is like most roofs in their region.",
    facing: FACING,
  },
  "solar south": {
    about: "a very good plant in Germany that faces south, measured in 2019, with about 1,150 MWh per MW of its panels. For " +
      'many roofs together, "solar" fits better.',
  },
  "solar east": { about: "a nearly flat plant in Germany that faces east, measured in 2019, with about 910 MWh per MW of its panels." },
  "solar west": { about: "a nearly flat plant in Germany that faces west, measured in 2019, with about 930 MWh per MW of its panels." },
  "German load": { about: `${SMARD}.` },
  "German solar": { about: `${SMARD}, per installed MW. A single plant has higher peaks.`, local: ["solar", ...MIX] },
  "German onshore wind": { about: `${SMARD}, per installed MW. A single wind farm varies more.` },
  "German offshore wind": { about: `${SMARD}, per installed MW. A single wind farm varies more.` },
};

function unpack(name: Name): Float64Array {
  if (name === "solar") {
    const plants = MIX.map((plant) => values[plant]);
    return Float64Array.from(plants[0], (_, i) => plants.reduce((sum, plant) => sum + plant[i], 0) / plants.length);
  }
  const { lowest, highest, levels } = PACKED[name];
  const last = LEVELS.length - 1;
  const valueOf = new Float64Array(128);
  for (let level = 0; level <= last; level++) {
    valueOf[LEVELS.charCodeAt(level)] = level === last ? highest : lowest + ((highest - lowest) * level) / last;
  }
  return Float64Array.from({ length: levels.length }, (_, i) => valueOf[levels.charCodeAt(i)]);
}

/** Reads numbers that have one character each if they are small, and two otherwise. */
function numbersIn(text: string): number[] {
  const levels = Array.from(text, (character) => LEVELS.indexOf(character));
  const numbers: number[] = [];
  for (let i = 0; i < levels.length; i++) {
    const first = levels[i];
    numbers.push(first < ONE_CHARACTER ? first : ONE_CHARACTER + (first - ONE_CHARACTER) * LEVELS.length + levels[++i]);
  }
  return numbers;
}

/** The energy that one car needs at each step, in units of its own. After the last car, the first one comes again, a week later. */
function needsOf(number: number): Float64Array {
  const needs = new Float64Array(YEAR);
  const later = Math.floor(number / CARS.length) * WEEK;
  const numbers = numbersIn(CARS[number % CARS.length]);
  let start = 0;
  for (let i = 0; i < numbers.length; i += 2) {
    start += numbers[i];
    if (later === 0) needs[start] = numbers[i + 1];
    // Weekdays only stay the same if a year has 52 weeks. So its last day is the same as its first one, which is a Tuesday too.
    else if (start < 52 * WEEK) {
      const step = (start + later) % (52 * WEEK);
      needs[step] = numbers[i + 1];
      if (step < DAY) needs[52 * WEEK + step] = numbers[i + 1];
    }
  }
  return needs;
}

/** What one car draws as a share of its full power. It charges from when it arrives until it has all that it needs. */
function chargingOf(number: number, hoursPerYear: number): Float32Array {
  const needs = needsOf(number);
  const quarterHours = (4 * hoursPerYear) / needs.reduce((sum, need) => sum + need, 0);
  const values = new Float32Array(YEAR);
  let waiting = 0;
  // What a car still needs on 31 December goes on in January, so only the second round has the right start.
  for (let round = 1; round <= 2; round++) {
    for (let step = 0; step < YEAR; step++) {
      waiting += needs[step] * quarterHours;
      const now = Math.min(waiting, 1);
      values[step] = now;
      waiting -= now;
    }
  }
  return values;
}

const names = Object.keys(TYPICAL).filter((name) => name !== SINGLE_CAR) as Name[];
const unpacked = new Map<Name, Float64Array>();
const values: Record<string, Float64Array> = {};
for (const name of names) {
  // Whoever only imports this does not have to wait for the values.
  const get = (): Float64Array => {
    if (!unpacked.has(name)) unpacked.set(name, unpack(name));
    return unpacked.get(name)!;
  };
  Object.defineProperty(values, name, { enumerable: true, get });
}

/**
 * The year 2019 in Germany in steps of 15 minutes, for when there are no measurements. Every day has 24 hours, also those on
 * which the clock changed.
 *
 * - "home", "heat pump" and "electric car" are means of several of them, as a share of the highest quarter hour of the year.
 *   Give the size of a load with mwhPerYear, such as 3 for a home, 4.5 for a heat pump and 2 for a car.
 * - "single car" gives each load the times of another car. Its pMw is the power while it charges, such as 0.0037 on a single
 *   phase. With mwhPerYear, it charges for as long as that takes.
 * - "solar" is the mean of "solar south", "solar east" and "solar west", as for the roofs of a village. pMw is the power of
 *   the panels.
 * - "German load" is a share of the highest quarter hour. "German solar", "German onshore wind" and "German offshore wind" are
 *   shares of the installed power, so pMw is the installed power.
 *
 * The values are off their source by at most 0.6% of the highest one. THIRD-PARTY-NOTICES in the package names the sources.
 */
export const germany2019: Profiles = {
  values,
  stepMinutes: 15,
  start: "2019-01-01 00:00",
  typical: Object.fromEntries(Object.entries(TYPICAL).map(([name, typical]) => {
    return [name, { ...typical, about: `The values of "${name}" are built in: ${typical.about}` }];
  })),
  single: { [SINGLE_CAR]: chargingOf },
};
