import { number } from "./summarize.ts";
import type { Extreme } from "./time-series-types.ts";

/** Hours without more digits than they need, for a table and for a sentence. */
export const inHours = (hours: number): string => String(Number(hours.toFixed(2)));
export const countHours = (hours: number): string => `${inHours(hours)} ${inHours(hours) === "1" ? "hour" : "hours"}`;

/** Energy that only comes from rounding is none. */
export const inMwh = (mwh: number): string => (isSome(mwh) ? number(mwh) : "0");
export const isSome = (mwh: number): boolean => Math.abs(mwh) > 1e-9;

/** The phase that it is about, or the neutral, such as " (L2)". Nothing if all phases are the same. */
export const inBrackets = ({ phase }: Pick<Extreme, "phase">): string => (phase === undefined ? "" : ` (${phase})`);

/** "on 2025-07-09 12:00", or "at 12:00" within a single day. */
export const on = ({ time }: Pick<Extreme, "time">): string => `${/^\d\d:/.test(time) ? "at" : "on"} ${time}`;

/** The highest power with its time, for a table. What only comes from rounding is none. */
export const highestMw = (most: Extreme | undefined): string => (most && isSome(most.value) ? `${number(most.value)} ${on(most)}` : "0");

/** The time without the day, if it is the same one as that of the other time. */
export function withoutDayOf(other: string, time: string): string {
  const clock = "00:00".length;
  return time.slice(0, -clock) === other.slice(0, -clock) ? time.slice(-clock) : time;
}
