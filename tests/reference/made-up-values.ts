/** Quarter hours in a year and in a day. Tests look at the power in one of EVERY. */
export const [YEAR, DAY, EVERY] = [35_040, 96, 97];

/** tools/reference/batteries.py has the same formulas: what a home needs and what a roof makes, as a share of the highest power. */
export function neededAt(step: number, number: number): number {
  const evening = Math.exp(-((((step % DAY) / 4 - 18 - (number % 4)) / 2) ** 2));
  return 0.15 + 0.55 * evening + 0.15 * (1 + Math.sin(1 + number + step * (1.7 + number / 10)));
}
export function madeAt(step: number, number: number): number {
  const day = Math.floor(step / DAY);
  const sun = 0.35 - 0.4 * Math.cos((2 * Math.PI * (day + 10)) / 365) - Math.cos((2 * Math.PI * step) / DAY);
  return (Math.max(0, sun) * (0.55 + 0.35 * Math.sin(2.4 * day + number) + 0.1 * Math.sin(step * (2.3 + number / 7)))) / 1.75;
}

const over = (at: typeof madeAt, number: number): Float64Array => Float64Array.from({ length: YEAR }, (_, step) => at(step, number));

/** A year of both for each of these numbers, as "needed 3" and "made 3". */
export const madeUpYear = (needed: readonly number[], made = needed): { values: Record<string, Float64Array>; stepMinutes: number } => ({
  values: Object.fromEntries([...needed.map((i) => [`needed ${i}`, over(neededAt, i)]), ...made.map((i) => [`made ${i}`, over(madeAt, i)])]),
  stepMinutes: 15,
});

export const sumOf = (each: Iterable<number>): number => [...each].reduce((total, value) => total + value, 0);

/** The energy on each day, given the power at each quarter hour. */
export const byDay = (power: Float64Array): number[] =>
  Array.from({ length: YEAR / DAY }, (_, day) => sumOf(power.subarray(day * DAY, (day + 1) * DAY)) / 4);

/** The largest difference between two lists. */
export const furthest = (found: ArrayLike<number>, wanted: readonly number[]): number =>
  found.length === wanted.length ? wanted.reduce((most, value, k) => Math.max(most, Math.abs(value - found[k])), 0) : Infinity;
