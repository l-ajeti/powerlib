import { vi } from "vitest";

/**
 * Each look at the clock takes so long from here on, until vi.restoreAllMocks(). Returns what time it is. If time is short, the
 * server skips steps. So with 0, its answers are the same however busy the computer is.
 */
export function slowClock(ms: number): () => number {
  let now = 0;
  const clock = (): number => (now += ms);
  vi.spyOn(performance, "now").mockImplementation(clock);
  vi.spyOn(Date, "now").mockImplementation(clock);
  return () => now;
}
