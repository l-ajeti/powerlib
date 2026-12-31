import { LEVELS, PACKED } from "./germany-2019-values.ts";
import type { Profiles, TypicalValues } from "./profiles.ts";

/** Many roofs together face all of these ways. */
const MIX = ["solar south", "solar east", "solar west"] as const;
type Name = keyof typeof PACKED | "solar";

const SMARD = "all of Germany in 2019, from Bundesnetzagentur | SMARD.de";
const TYPICAL: Record<Name, TypicalValues> = {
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
    mwhPerYear: 2,
  },
  "solar": {
    about: "the mean of three plants in Germany that face south, east and west, measured in 2019. With about 1,000 MWh per MW " +
      "of their panels, it is like most roofs in their region.",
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

const names = Object.keys(TYPICAL) as Name[];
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
  typical: Object.fromEntries(
    names.map((name) => [name, { ...TYPICAL[name], about: `The values of "${name}" are built in: ${TYPICAL[name].about}` }]),
  ),
};
