import { expect, test } from "vitest";
import { type BusId, type LoadInput, Network, type StaticGeneratorInput } from "../../src/index.ts";
import { buildTimetable } from "../../src/profiles/timetable.ts";
import { shareColumns } from "../../src/shared-columns.ts";
import type { PowerOnPhases, ValuesOverTime } from "../../src/worst-steps.ts";

const HOMES = 12;
const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 48 }, (_, hour) => at(hour));
/** One clear day, and one on which some of the sun is missing. */
const sun = hourly((hour) => Math.max(0, Math.sin(((hour % 24) - 6) * (Math.PI / 12))) * (hour < 24 ? 1 : 0.55));
const PROFILES = {
  values: { needs: hourly((hour) => 1 + Math.sin(hour)), "other needs": hourly((hour) => 1 + Math.cos(hour)), sun, "other sun": sun.map((value) => value ** 2), "measured (kW)": sun.map((value) => 5 * value), "measured (kvar)": sun },
  stepMinutes: 60,
};

interface Changes {
  roof?: (i: number) => Partial<StaticGeneratorInput>;
  load?: (i: number) => Partial<LoadInput>;
  /** The homes that have one. */
  batteries?: readonly number[];
}

/** Homes that are all different. Every one has a roof that may feed in 60%, apart from these changes. */
function homes({ roof, load, batteries = [] }: Changes, count = HOMES) {
  const network = new Network();
  network.addBus({ name: "Village", vnKv: 0.4 });
  network.addExternalGrid({ bus: "Village" });
  for (let i = 0; i < count; i++) {
    const bus = network.addBus({ vnKv: 0.4 });
    network.addSwitch({ bus, toBus: "Village" });
    network.addLoad({ bus, pMw: 0.0003 * 1.2 ** i, profile: "needs", ...load?.(i) });
    network.addStaticGenerator({ bus, pMw: 0.005 + 0.0005 * (i % 5), profile: "sun", phase: "unknown", maxFeedInPercent: 60, ...roof?.(i) });
    if (batteries.includes(i)) network.addBattery({ bus, capacityMwh: 0.004 + 0.001 * i, phase: "all" });
  }
  const timetable = buildTimetable(network, [PROFILES]);
  const powers = timetable.followers.map((follower, number): PowerOnPhases => ({ ...follower, number }));
  const over: ValuesOverTime = { steps: Int32Array.from({ length: 48 }, (_, i) => i), valuesAt: timetable.valuesAt, positionsAt: () => [] };
  return { given: { powers, over }, limited: timetable.limited };
}

/** The active and the reactive power of each item at a step, in kW and kvar, without rounding errors. */
function powersAt(step: number, { powers, over }: { powers: readonly PowerOnPhases[]; over: ValuesOverTime }): Record<string, number[]> {
  const values = over.valuesAt(step);
  const sums: Record<string, number[]> = {};
  for (const { list, item, number, column, reactiveColumn, mwPerValue, mvarPerValue } of powers) {
    const sum = (sums[`${list} ${item.id}, ${number}`] ??= [0, 0]);
    sum[0] += 1000 * values[column] * mwPerValue;
    sum[1] += 1000 * values[reactiveColumn] * mvarPerValue;
  }
  return Object.fromEntries(Object.entries(sums).map(([key, sum]) => [key, sum.map((value) => Math.round(value * 1e8) / 1e8 + 0)]));
}

/** Homes of which two at a time are the same, apart from what the case is about. */
const pairs = { roof: () => ({ pMw: 0.005 }), load: (i: number) => ({ pMw: 0.0004 * 1.2 ** Math.floor(i / 2) }) };

test.each<[string, Changes]>([
  ["different homes", {}],
  ["roofs that face two ways", { ...pairs, roof: (i) => ({ pMw: 0.005, profile: i % 2 === 0 ? "sun" : "other sun" }) }],
  ["homes and offices", { ...pairs, load: (i) => ({ ...pairs.load(i), profile: i % 2 === 0 ? "needs" : "other needs" }) }],
  ["limits that are nearly the same", { ...pairs, roof: (i) => ({ pMw: 0.005, maxFeedInPercent: i % 2 === 0 ? 60 : 60.4 }) }],
  ["different limits", { roof: (i) => ({ maxFeedInPercent: 10 * i }) }],
  ["some without a limit, or with one that is never reached", { roof: (i) => ({ maxFeedInPercent: [60, undefined, 100][i % 3] }) }],
  ["reactive power, and a scaling", { roof: (i) => ({ qMvar: 0.001 * (i % 3), scaling: i % 2 === 0 ? 1 : 1.5 }) }],
  ["measured values", { roof: (i) => (i % 2 === 0 ? { profile: "measured" } : {}) }],
  ["roofs that always make the same", { roof: (i) => (i % 2 === 0 ? { profile: undefined, qMvar: 0.001 } : {}) }],
  ["homes that always need the same", { load: (i) => (i % 2 === 0 ? { profile: undefined } : {}) }],
  ["batteries", { batteries: [0, 1, 5, 7] }],
])("shared columns say the same, with %s", (_case, changes) => {
  const { given, limited } = homes(changes);
  const shared = shareColumns(given.powers, given.over, limited);
  expect(shared.powers.length).toBeGreaterThan(given.powers.length);
  for (const step of given.over.steps) expect(powersAt(step, shared)).toEqual(powersAt(step, given));
});

test("homes that are alike share a column, so they are off by less than 5% of what they draw", () => {
  const count = 500;
  const size = (i: number): number => 0.005 + 0.002 * ((i * 0.618) % 1);
  const { given, limited } = homes({
    roof: (i) => ({ pMw: size(i), maxFeedInPercent: i % 4 === 0 ? 50 : 60 }), load: (i) => ({ pMw: size(i) * 0.06 * 5 ** ((i * 0.755) % 1) }),
  }, count);
  const shared = shareColumns(given.powers, given.over, limited);
  expect(given.over.valuesAt(12).length).toBeGreaterThan(count);
  // What they need, the same while limits hold, the sun and then one of both limits, and one column for each 5% of a range from 1 to 5.
  const kinds = Math.log(5) / 0.05;
  expect(shared.over.valuesAt(12).length).toBeGreaterThan(4 + kinds);
  expect(shared.over.valuesAt(12).length).toBeLessThan(4 + 2 * (kinds + 2));
  let [off, sum] = [0, 0];
  for (const step of given.over.steps) {
    const [now, exact] = [powersAt(step, shared), powersAt(step, given)];
    for (let i = 0; i < count; i++) {
      const [load, roof] = [`loads ${i}, ${i}`, `staticGenerators ${i}, ${count + i}`];
      expect(now[load]).toEqual(exact[load]);
      const error = Math.abs(now[roof][0] - exact[roof][0]);
      expect(error).toBeLessThan(0.05 * exact[load][0]);
      off += error;
      sum += exact[roof][0];
    }
  }
  expect(off / sum).toBeLessThan(0.0005);
  expect(off).toBeGreaterThan(0);
});

test("reactive power that never changes stays as it is", () => {
  const { given: { powers, over }, limited } = homes({});
  const [roof] = powers.filter(({ list }) => list === "staticGenerators");
  const reactive = { ...roof, number: -1, mwPerValue: 0, mvarPerValue: 0.002 };
  const shared = shareColumns([...powers, reactive], over, limited);
  for (const step of over.steps) expect(powersAt(step, shared)).toEqual(powersAt(step, { powers: [...powers, reactive], over }));
});

test("several roofs at one bus share them if they follow the same values, and keep their own otherwise", () => {
  for (const profile of ["sun", "other sun"]) {
    const { given, limited } = homes({ roof: (i) => (i === 3 ? { bus: 1 as BusId, profile } : {}) });
    const shared = shareColumns(given.powers, given.over, limited);
    const keep = given.powers.filter(({ list, item }) => list === "staticGenerators" && [0, 3].includes(item.id))
      .filter(({ item, mwPerValue }) => shared.powers.some((power) => power.item === item && power.mwPerValue === mwPerValue));
    expect(keep).toHaveLength(profile === "sun" ? 0 : 2);
    for (const step of given.over.steps) expect(powersAt(step, shared)).toEqual(powersAt(step, given));
  }
});

test("nearly all columns are 0, whether most are held back or not", () => {
  const { given, limited } = homes({ roof: (i) => ({ maxFeedInPercent: i === 0 ? 10 : 60 }) });
  const { over } = shareColumns(given.powers, given.over, limited);
  const inUse = (step: number): number => over.valuesAt(step).filter((value) => value !== 0).length;
  const own = (step: number): number => new Set(limited.map(({ does }) => given.over.valuesAt(step)[does])).size;
  // What the homes need, and from the morning on the sun for both limits. At 8, only the first one is held back. At noon, all are, so
  // the limits count instead of the sun, and what the homes need once more.
  expect([0, 12, 8].map(inUse)).toEqual([1, 4, 4]);
  expect(own(12)).toBe(12);
});

test("inverters that go by the voltage keep their curve, but only once", () => {
  const { given, limited } = homes({ roof: () => ({ qCurve: "Q(V)" }) });
  const { powers } = shareColumns(given.powers, given.over, limited);
  const withCurve = powers.filter(({ item }) => "qCurve" in item && item.qCurve !== undefined);
  expect(withCurve.map(({ item, mwPerValue, mvarPerValue }) => [item.id, mwPerValue, mvarPerValue])).toEqual(Array.from({ length: HOMES }, (_, i) => [i, 0, 0]));
});

test("with only a few kinds of homes, everything stays as it is", () => {
  const { given, limited } = homes({ roof: (i) => ({ maxFeedInPercent: i < 3 ? 60 : undefined }) });
  expect(limited).toHaveLength(3);
  const shared = shareColumns(given.powers, given.over, limited);
  expect(shared.powers).toBe(given.powers);
  expect(shared.over).toBe(given.over);
});
