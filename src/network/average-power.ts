import type { FixedPower } from "./equipment.ts";

const HOURS_PER_YEAR = 8760;

/** The average power behind the energy of a year. */
export const averageMw = (mwhPerYear: number): number => mwhPerYear / HOURS_PER_YEAR;

/** The energy of a year with this average power. */
export const mwhPerYearOf = (averageMw: number): number => averageMw * HOURS_PER_YEAR;

/** The mean power of equipment without values over time. */
export function meanWithoutValues(item: { pMw: number; scaling: number; mwhPerYear?: number | undefined }): number {
  return item.scaling * (item.mwhPerYear !== undefined ? averageMw(item.mwhPerYear) : item.pMw);
}

/** Whether equipment has only this average as its power, because nobody gave its pMw. */
export const isAverage = ({ pMw, mwhPerYear }: Partial<Pick<FixedPower, "pMw" | "mwhPerYear">>): boolean =>
  mwhPerYear !== undefined && mwhPerYear > 0 && pMw === averageMw(mwhPerYear);
