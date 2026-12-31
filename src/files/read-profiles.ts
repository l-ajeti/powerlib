import { shortList } from "../checks/findings.ts";
import { NetworkError } from "../network/errors.ts";
import type { Profiles } from "../profiles/profiles.ts";
import { splitUnit } from "../profiles/units.ts";
import { readTimeTable, type TimeTable } from "./csv.ts";
import { numberReader } from "./numbers.ts";
import { type Steps, stepsFromCount, stepsFromText } from "./steps.ts";
import { isTimeOfDay } from "./times.ts";

const NOT_READABLE =
  "This is not a file with values over time that powerlib can read. It reads CSV files with a line for each step: a time " +
  "such as 2025-01-31 00:15 or 31.01.2025 00:15, and the values behind it.";
const IS_WORKBOOK = "This is a workbook of a spreadsheet, not a CSV file. Save the sheet with the values as CSV.";
const IS_WIDE = "The file has a column for each time of the day. powerlib needs a line for each time, with the values behind it.";

/**
 * Reads values over time from a CSV file, such as from a meter, a spreadsheet, PVGIS or SMARD. It finds out by itself how
 * the file writes times and numbers, and says in the notes what was not clear.
 */
export function readProfiles(text: string): Profiles {
  if (text.startsWith("PK")) throw new NetworkError(IS_WORKBOOK);
  const table = readTimeTable(text.replace(/^\uFEFF/, ""));
  if (table === undefined) throw new NetworkError(NOT_READABLE);
  if (table.columns.filter(({ heading }) => isTimeOfDay(heading)).length > 3) throw new NetworkError(IS_WIDE);
  const steps = readSteps(table);
  const { rows, columns, before, after } = table;
  const numbers = numberReader(cellsIn(table));
  const notes = [...steps.notes];
  if (numbers.isAmbiguous) notes.push("Numbers such as 1.200 or 1,200 count as 1.2 here, not as 1200.");

  // Without times, the first column can just count the lines.
  const isCounter = (values: Float64Array): boolean => columns.length > 1 && values.every((value, line) => value === values[0] + line);
  const read = columns.flatMap(({ place, heading }, i) => {
    const values = steps.valuesFrom((line) => numbers.read(rows[line][place] ?? ""));
    if (!values.some(Number.isFinite) || (table.timeColumns.length === 0 && i === 0 && isCounter(values))) return [];
    return [{ heading: heading || (columns.length === 1 ? "values" : `column ${place + 1}`), values }];
  });
  if (read.length === 0) throw new NetworkError("The file has times, but no numbers behind them.");

  const units = unitsBelow(after);
  const kwp = read.some(({ heading }) => heading === "P") ? nominalPower(before) : undefined;
  const readings: string[] = [];
  const series = read.map(({ heading, values }): [name: string, values: Float64Array] => {
    const name = splitUnit(heading).unit === undefined && units.has(heading) ? `${heading} (${units.get(heading)})` : heading;
    const { unit } = splitUnit(name);
    if (kwp !== undefined && heading === "P") return [heading, values.map((watt) => watt / (1000 * kwp))];
    const isEnergy = unit?.kind === "energy";
    if (!isEnergy || !isReading(values, steps.stepMinutes)) return [name, spread(values, isEnergy)];
    readings.push(`"${splitUnit(name).name}"`);
    return [name, differences(values)];
  });
  if (kwp !== undefined) {
    notes.push(`P is the power of a plant with ${kwp} kWp. It counts as a share of that, so pMw is the nominal power of each plant.`);
  }
  if (readings.length > 0) {
    const difference = "The energy is the difference between two of them.";
    notes.push(`The values of ${shortList(readings)} never fall, so they count as the readings of a meter. ${difference}`);
  }
  // The last reading only ends a step.
  const size = steps.lineOf.length - (readings.length > 0 ? 1 : 0);
  const values = withUniqueNames(series.map(([name, values]) => [name, values.subarray(0, size)]));
  return { values, ...steps.calendar, ownNamesInKw: true, notes };
}

function readSteps({ rows, timeColumns, before }: TimeTable): Steps {
  if (timeColumns.length === 0) return stepsFromCount(rows.length);
  const texts = rows.map((cells) => timeColumns.map((place) => cells[place] ?? "").join(" "));
  return stepsFromText(texts, before.some((line) => /\bUTC\b|PVGIS/.test(line)));
}

function* cellsIn({ rows, columns }: TimeTable): Generator<string> {
  for (const row of rows) for (const { place } of columns) yield row[place] ?? "";
}

/** PVGIS explains its columns below the values, such as "P: PV system power (W)". */
function unitsBelow(lines: readonly string[]): Map<string, string> {
  return new Map(lines.flatMap((line) => {
    const found = /^([^:]{1,40}): .*\(([^()]{1,12})\)$/.exec(line.trim().slice(0, 200));
    return found === null || splitUnit(`x (${found[2]})`).unit === undefined ? [] : [[found[1], found[2]] as const];
  }));
}

/** The size of the plant that PVGIS has calculated, in kWp. */
function nominalPower(lines: readonly string[]): number | undefined {
  const line = lines.find((line) => line.startsWith("Nominal power of the PV system"));
  const kwp = Number(line?.slice(0, 200).split(":").at(-1));
  return kwp > 0 ? kwp : undefined;
}

/** Whether these are readings of a meter, which only ever go up. The energy of each step falls at some time of a day. */
function isReading(values: Float64Array, stepMinutes: number): boolean {
  const known = values.filter(Number.isFinite);
  const isLongEnough = known.length >= 24 && values.length * stepMinutes >= 24 * 60;
  return isLongEnough && known.at(-1)! > known[0] && known.every((value, i) => i === 0 || value >= known[i - 1]);
}

/** The energy in each step between the readings of a meter. Where some are missing, it is spread evenly. */
function differences(readings: Float64Array): Float64Array {
  const energy = new Float64Array(readings.length).fill(NaN);
  let before = -1;
  for (let i = 0; i < readings.length; i++) {
    if (Number.isNaN(readings[i])) continue;
    if (before >= 0) energy.fill((readings[i] - readings[before]) / (i - before), before, i);
    before = i;
  }
  return energy;
}

/** Values that only come every few lines, such as every hour next to others for every quarter hour, count until the next one. */
function spread(values: Float64Array, isEnergy: boolean): Float64Array {
  const first = values.findIndex(Number.isFinite);
  const every = values.subarray(first + 1).findIndex(Number.isFinite) + 1;
  if (every < 2) return values;
  const places = [...values.keys()].filter((i) => Number.isFinite(values[i]));
  const even = places.filter((place, i) => i > 0 && place - places[i - 1] === every).length;
  if (places.length < 3 || even < 0.9 * (places.length - 1)) return values;
  const filled = values.slice();
  for (const place of places) filled.fill(isEnergy ? values[place] / every : values[place], place, place + every);
  return filled;
}

function withUniqueNames(series: ReadonlyArray<readonly [name: string, values: Float64Array]>): Record<string, Float64Array> {
  const used = new Map<string, Float64Array>();
  for (const [name, values] of series) {
    const { name: start } = splitUnit(name);
    let unique = name;
    for (let number = 2; used.has(unique); number++) unique = `${start} ${number}${name.slice(start.length)}`;
    used.set(unique, values);
  }
  return Object.fromEntries(used);
}
