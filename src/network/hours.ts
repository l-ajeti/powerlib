const DAY = 24 * 60;

/** A part of every day, in minutes since midnight. It ends before it starts if midnight is in between. */
export interface Hours {
  readonly from: number;
  readonly to: number;
}

/** Reads "00:00-05:00" and "22:00 to 6:00". Undefined for anything else, and for nothing or a whole day. */
export function readHours(text: string): Hours | undefined {
  const parts = /^(\d\d?)(?::([0-5]\d))? ?(?:-|\u2013|to) ?(\d\d?)(?::([0-5]\d))?$/.exec(text.trim());
  if (parts === null) return undefined;
  const [from, to] = [1, 3].map((i) => 60 * Number(parts[i]) + Number(parts[i + 1] ?? 0));
  return from > DAY || to > DAY || from % DAY === to % DAY ? undefined : { from: from % DAY, to };
}

/** Whether a time of the day is in there. */
export const isWithin = ({ from, to }: Hours, minutes: number): boolean =>
  from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
