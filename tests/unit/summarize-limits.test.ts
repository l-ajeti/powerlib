import { describe, expect, test } from "vitest";
import {
  type BatteryInput, changeGrid, type GridChanges, type GridInput, Network, type Profiles, runPowerFlow, runTimeSeries, runUnknownPhases,
  type StaticGeneratorInput, summarize, summarizeTimeSeries, summarizeUnknownPhases, summarizeVariants, summarizeVariantsOnPhases,
  summarizeVariantsOverTime, type TimeSeriesOptions, type TimeSeriesResult, type VariantOverTime,
} from "../../src/index.ts";
import { germany2019 } from "../../src/profiles/germany-2019.ts";
import { highestMw } from "../../src/results/time-in-words.ts";

const hourly = (at: (hour: number) => number): number[] => Array.from({ length: 24 }, (_, hour) => at(hour));
/** Each home always needs 1 kW, and its roof can make this share of 10 kW from 10:00 to 16:00, which is 32 kWh. */
const SUN = [0.2, 0.7, 0.8, 0.9, 0.5, 0.1];
const DAY = { values: { needs: hourly(() => 1), sun: hourly((hour) => SUN[hour - 10] ?? 0) }, stepMinutes: 60 } satisfies Profiles;

const HOMES = ["First", "Second", "Third"];
const ROOFS = HOMES.map((bus) => ({ name: `Roof of ${bus}`, bus, pMw: 0.01, profile: "sun", maxFeedInPercent: 60 }));
const STREET = {
  buses: ["Village", ...HOMES].map((name) => ({ name, vnKv: 0.4 })),
  externalGrids: [{ name: "Grid", bus: "Village" }],
  lines: HOMES.map((toBus, i) => ({
    name: `Cable ${i + 1}`, fromBus: ["Village", ...HOMES][i], toBus, lengthKm: 0.1, rOhmPerKm: 0.2, xOhmPerKm: 0.08, cNfPerKm: 0, maxIKa: 0.27,
    neutralPercent: 100,
  })),
  loads: HOMES.map((bus) => ({ name: `Needs of ${bus}`, bus, pMw: 0.001, profile: "needs" })),
  staticGenerators: ROOFS,
} satisfies GridInput;
const BATTERY = { name: "Battery", bus: "First", capacityMwh: 0.006, snMva: 0.003, efficiencyPercent: 100, charging: "own solar" } satisfies BatteryInput;

/** With these changes to the roofs, one after the other. Those that are left have none. */
const roofsWith = (...changes: ReadonlyArray<Partial<StaticGeneratorInput> | undefined>): StaticGeneratorInput[] =>
  ROOFS.flatMap((roof, i) => (changes.length > i && changes[i] === undefined ? [] : [{ ...roof, ...changes[i] }]));
const run = (more: Partial<GridInput> = {}, options: Partial<TimeSeriesOptions> = {}): TimeSeriesResult =>
  runTimeSeries(Network.fromJSON(JSON.parse(JSON.stringify({ ...STREET, ...more }))), { profiles: DAY, ...options });
const lineIn = (text: string, start = "Limit on feed-in:"): string | undefined => text.split("\n").find((one) => one.startsWith(start));
const about = (...args: Parameters<typeof run>): string | undefined => lineIn(summarizeTimeSeries(run(...args)))?.replace("Limit on feed-in: ", "");
/** This only says how much it makes in a year, which is always the same power then. */
const withoutSize = (mwhPerYear: number) => ({ profile: undefined, pMw: undefined, mwhPerYear });
/** What starts the line if all three have the same limit. */
const ALL = "3 static generators may feed in at most 60% of their size, after what loads there draw.";

describe("the line about limits", () => {
  test("says what they are, for how long they hold something back, and what that costs", () => {
    // Each may make 7 kW: 1 for the home, and 6 for the grid. So 1 kWh is lost at 12:00, and 2 at 13:00.
    expect(about()).toBe(`${ALL} They are held back for 2 hours and lose 0.009 MWh, 9.38% of what they could make (0.003 MWh each).`);
    expect(about({ staticGenerators: [ROOFS[1]] })).toBe(
      'Static generator "Roof of Second" may feed in at most 60% of its size, after what loads there draw. ' +
        "It is held back for 2 hours and loses 0.003 MWh, 9.38% of what it could make.",
    );
    expect(about({}, { from: "13:00", to: "13:00" })).toContain("They are held back for 1 hour and lose 0.006 MWh, 22.2% of");
    expect(about({ staticGenerators: [ROOFS[1]] }, { from: "13:00", to: "13:00" })).toContain("It is held back for 1 hour and loses 0.002 MWh, 22.2% of");
  });

  test("gives a range if they are different", () => {
    // With 50%, 6 kW are left. So 1, 2 and 3 kWh are lost from 11:00 to 14:00.
    expect(about({ staticGenerators: roofsWith({}, { maxFeedInPercent: 50 }) })).toBe(
      `${ALL.replace("60%", "50 to 60%")} They are held back for 2 to 3 hours and lose 0.012 MWh, 12.5% of what they could make (0.003 to 0.006 MWh each).`,
    );
    const never = { maxFeedInPercent: 90 };
    expect(about({ staticGenerators: roofsWith(never) })).toBe(
      `${ALL.replace("60%", "60 to 90%")} 2 of them are held back, for 2 hours. Together, they lose 0.006 MWh, 6.25% of what they could make (0 to 0.003 MWh each).`,
    );
    expect(about({ staticGenerators: roofsWith(never, never) })).toContain(" 1 of them is held back, for 2 hours. Together, they lose 0.003 MWh, 3.13% of");
  });

  test("gives homes with a battery apart, because they lose less", () => {
    const at = (...homes: string[]): { batteries: BatteryInput[] } => ({ batteries: homes.map((bus) => ({ ...BATTERY, name: `Battery of ${bus}`, bus })) });
    const WITH = ALL.replace("loads", "loads and batteries");
    // At 13:00, it is full, so 2 kWh get lost there as before. But at 12:00, it takes what would be lost.
    expect(about(at("First"))).toBe(
      `${WITH} They are held back for 2 hours (1 with a battery) and lose 0.008 MWh, 8.33% of what they could make (0.003 MWh each, 0.002 with a battery).`,
    );
    expect(about({ ...at("Third"), staticGenerators: roofsWith({}, { maxFeedInPercent: 50 }) })).toContain(
      " They are held back for 2 to 3 hours (1 with a battery) and lose 0.011 MWh, 11.5% of what they could make (0.003 to 0.006 MWh each, 0.002 with a battery).",
    );
    // If it waits for the sunniest hours, nothing is lost there.
    expect(about({ batteries: [{ ...BATTERY, charging: "solar peak" }] })).toBe(
      `${WITH} 2 of them are held back, for 2 hours. Together, they lose 0.006 MWh, 6.25% of what they could make (0.003 MWh each, 0 with a battery).`,
    );
    // Where all have one, where it does not count, and where it is too small to change anything.
    expect(about(at(...HOMES))).toBe(`${WITH} They are held back for 1 hour and lose 0.006 MWh, 6.25% of what they could make (0.002 MWh each).`);
    for (const change of [{ inService: false }, { capacityMwh: 1e-9 }]) {
      expect(about({ batteries: [{ ...BATTERY, ...change }] })).toMatch(/ held back for 2 hours and lose 0\.009 MWh, 9\.38% of what they could make \(0\.003 MWh each\)\.$/);
    }
  });

  test("says how close they get if none of them is ever held back", () => {
    const limit = { maxFeedInPercent: 90 };
    expect(about({ staticGenerators: roofsWith(limit, limit, { ...limit, pMw: 0.005 }) })).toBe(
      // A roof with half the size makes 4.5 kW, of which the home needs 1. That is 70%, and 80% at the others.
      `${ALL.replace("60%", "90%")} They are never held back, because at most 80% would reach the grid.`,
    );
    expect(about({ staticGenerators: [{ ...ROOFS[0], ...limit }] })).toMatch(/ of its size, .*\. It is never held back, because at most 80% would reach the grid\.$/);
    // Without a size, nobody knows how close it is.
    const needy = { loads: [{ name: "Shop", bus: "First", pMw: 0.02, profile: "needs" }] };
    expect(about({ ...needy, staticGenerators: [{ ...ROOFS[0], ...withoutSize(8), maxFeedInPercent: 0 }] })).toMatch(/\. It is never held back\.$/);
  });

  test("says what comes before the limit", () => {
    const alone = { loads: [], staticGenerators: [ROOFS[0]] };
    expect(about(alone)).toBe(
      'Static generator "Roof of First" may feed in at most 60% of its size. It is held back for 3 hours and loses 0.006 MWh, 18.8% of what it could make.',
    );
    expect(about({ ...alone, batteries: [BATTERY] })).toContain(" of its size, after what batteries there draw. ");
    expect(about({ staticGenerators: [ROOFS[0]], batteries: [BATTERY] })).toContain(" of its size, after what loads and batteries there draw. ");
    expect(about({ ...alone, motors: [{ name: "Pump", bus: "First", pnMechMw: 0.001, vnKv: 0.4, cosPhi: 0.8, efficiencyPercent: 80 }] })).toContain(", after what loads there draw. ");
    // What is at other buses or out of service does not count.
    const others = { loads: [{ ...STREET.loads[1] }, { ...STREET.loads[0], inService: false }], batteries: [{ ...BATTERY, bus: "Second" }, { ...BATTERY, name: "Off", inService: false }] };
    expect(about({ ...alone, ...others })).toContain(" at most 60% of its size. It is held back for 3 hours");
  });

  test("only counts limits that can do something", () => {
    const cut = { lines: [...STREET.lines.slice(0, 2), { ...STREET.lines[2], inService: false }] };
    expect(about(cut, { checks: false })).toMatch(/^2 static generators .* lose 0\.006 MWh, 9\.38% of/);
    expect(about({ staticGenerators: roofsWith({}, { inService: false }, { maxFeedInPercent: undefined }) })).toMatch(/^Static generator "Roof of First" /);
    // Nobody knows what it is a share of. But nothing at all is always the same.
    expect(about({ staticGenerators: roofsWith({}, withoutSize(26.28)) })).toMatch(/^2 static generators /);
    expect(about({ staticGenerators: roofsWith({}, { ...withoutSize(26.28), maxFeedInPercent: 0 }) })).toMatch(
      // It always makes 3 kW, and the home needs 1 of them.
      /^3 static generators may feed in at most 0 to 60% of .* are held back for 2 to 24 hours and lose 0\.054 MWh, 39\.7% of what they could make \(0\.003 to 0\.048 MWh each\)\.$/,
    );
  });

  test("only comes if there is a limit, and then the energies leave it out", () => {
    const limited = summarizeTimeSeries(run());
    expect(lineIn(limited, "Energy:")).not.toMatch(/held back/);
    expect(lineIn(limited, "Energy:")).toMatch(/, static generators 0\.087 MWh \(at most 0\.021 MW, at 11:00\), /);
    const text = summarizeTimeSeries(run({ staticGenerators: roofsWith(...HOMES.map(() => ({ maxFeedInPercent: undefined }))) }));
    expect(text).not.toMatch(/limit|held back|static generator,/i);
    expect(text).toContain("static generators 0.096 MWh");
  });
});

describe("roofs that each face one way", () => {
  const DAYS = { profiles: germany2019, from: "2019-05-27", to: "2019-06-02" };
  const needs = (mwhPerYear: number) => ({ profile: "home", mwhPerYear });
  /** The street with only these roofs. */
  const onDays = (roofs: ReadonlyArray<Partial<StaticGeneratorInput>>, more: Partial<GridInput> = {}, days: Partial<TimeSeriesOptions> = {}) => run({
    loads: STREET.loads.map((load) => ({ ...load, ...needs(3) })),
    staticGenerators: roofs.map((roof, i) => ({ ...ROOFS[i], profile: "solar", ...roof })), ...more,
  }, { ...DAYS, ...days });
  const four = (value: number): string => String(Number(value.toPrecision(4)));
  const three = (value: number): string => String(Number(value.toPrecision(3)));
  const sumOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
  const meanOf = (values: ArrayLike<number>): number => sumOf(Array.from(values)) / values.length;
  const WAYS = ["south", "east", "west"];
  /** How much more the same roof makes in a year if it only faces this way. */
  const moreFacing = (way: string): number => meanOf(germany2019.values[`solar ${way}`]) / meanOf(germany2019.values.solar);
  const totalOf = ({ heldBack }: TimeSeriesResult, field: "mwh" | "couldMwh" = "mwh"): number => sumOf(heldBack!.map((each) => each[field]));
  const BATTERY_AT_ONE = { batteries: [{ ...BATTERY, charging: "solar peak" }] } satisfies Partial<GridInput>;

  test("would lose as much as if the grid had them", () => {
    expect(WAYS.map((way) => moreFacing(way).toFixed(3))).toEqual(["1.156", "0.911", "0.932"]);
    for (const [change, more, sizeFor] of [
      [{}, {}, () => ({})], [{ maxFeedInPercent: 40 }, BATTERY_AT_ONE, () => ({})],
      // The same panels make more or less, whether their energy or their size says how large they are.
      [{ mwhPerYear: 9 }, {}, (way) => ({ mwhPerYear: 9 * moreFacing(way) })],
      [{ mwhPerYear: 9, pMw: undefined }, {}, (way) => ({ mwhPerYear: 9 * moreFacing(way), pMw: undefined })],
    ] as ReadonlyArray<[Partial<StaticGeneratorInput>, Partial<GridInput>, (way: string) => Partial<StaticGeneratorInput>]>) {
      const usual = onDays(HOMES.map(() => change), more);
      const facing = (ways: readonly string[]) => onDays(ways.map((way) => ({ ...change, ...sizeFor(way), profile: `solar ${way}` })), more);
      const other = usual.heldBackByDirection()!;
      const evenly = other.evenly!;
      expect(other.insteadOf).toBe("solar");
      expect(other.directions.map(({ facing: way, profile }) => [way, profile])).toEqual(WAYS.map((way) => [way, `solar ${way}`]));
      for (const [i, way] of WAYS.entries()) {
        const same = facing([way, way, way]);
        expect(other.directions[i].mwh).toBeCloseTo(totalOf(same), 12);
        expect(other.directions[i].percent).toBeCloseTo((100 * totalOf(same)) / totalOf(same, "couldMwh"), 9);
      }
      // One for each way, in all three orders in which the home with a battery faces another way.
      const mixed = WAYS.map((_, i) => facing([...WAYS.slice(i), ...WAYS.slice(0, i)]));
      expect(evenly.mwh).toBeCloseTo(meanOf(mixed.map((each) => totalOf(each))), 12);
      expect(evenly.percent).toBeCloseTo((100 * sumOf(mixed.map((each) => totalOf(each)))) / sumOf(mixed.map((each) => totalOf(each, "couldMwh"))), 9);
      const [worst] = other.directions;
      expect([worst.mwh > evenly.mwh, evenly.mwh > totalOf(usual)]).toEqual([true, true]);
      expect(lineIn(summarizeTimeSeries(usual))!.replace(/^.*? (?=If each roof)/, "")).toBe(
        `If each roof that follows "solar" faced one way, the same number south, east and west, the loss would be ${four(evenly.mwh)} MWh, ${three(evenly.percent)}%. ` +
          `If all of them faced south (profile "solar south"), it would be ${four(worst.mwh)} MWh, ${three(worst.percent)}%.`,
      );
      // It is only worked out once, and nothing in the result itself has changed.
      expect(usual.heldBackByDirection()).toBe(other);
      expect(usual.network.staticGenerators.get("Roof of First").profile).toBe("solar");
    }
  });

  test("name the way in which they would lose most", () => {
    const evening = onDays([{}, {}, {}], {}, { from: "2019-05-29 16:30", to: "2019-05-29 21:00" });
    const [south, east, west] = evening.heldBackByDirection()!.directions;
    expect([west.mwh > south.mwh, south.mwh >= east.mwh]).toEqual([true, true]);
    expect(lineIn(summarizeTimeSeries(evening))).toMatch(new RegExp(` If all of them faced west \\(profile "solar west"\\), it would be ${four(west.mwh)} MWh, `));
  });

  test("only count as roofs for all directions if there are enough of them, or one that stands for many", () => {
    const only = (worst: { mwh: number; percent: number }): string =>
      `If all that follow "solar" faced south (profile "solar south"), the loss would be ${four(worst.mwh)} MWh, ${three(worst.percent)}%.`;
    const sentences = (result: TimeSeriesResult): string => lineIn(summarizeTimeSeries(result))!.replace(/^.*?(?= If )/, "").trim();
    for (const roofs of [[{}], [{}, {}], [{}, {}, { profile: "solar south" }], [{}, {}, { maxFeedInPercent: undefined }], [{ pMw: 0.03 }]]) {
      const result = onDays(roofs);
      expect(sentences(result)).toBe(only(result.heldBackByDirection()!.directions[0]));
    }
    // 44 homes as a single one, as AI models like to do it.
    const estate = onDays([{ pMw: 0.44 }], { loads: [{ ...STREET.loads[0], ...needs(176) }] });
    for (const result of [estate, onDays([{ pMw: 0.031 }]), onDays([{ pMw: 0.44 }, {}])]) {
      expect(sentences(result)).toMatch(/^If each roof that follows "solar" faced one way, the same number south, east and west, the loss would be /);
    }
    expect(sentences(onDays([{ pMw: 0.44, profile: "solar south" }, {}]))).toMatch(/^If all that follow "solar" faced south /);
  });

  test("only count for south where hundreds of homes with batteries are all different", () => {
    /** Homes in a row, each with a battery of another size, at 13:00. */
    const villageOf = (count: number, more: GridChanges = {}) => {
      const homes = Array.from({ length: count }, (_, i) => `Home ${i}`);
      const village = {
        buses: ["Village", ...homes].map((name) => ({ name, vnKv: 0.4 })), externalGrids: [{ name: "Grid", bus: "Village" }],
        lines: homes.map((toBus, i) => ({ ...STREET.lines[0], name: `Cable ${i}`, fromBus: "Village", toBus, lengthKm: 0.01 })),
        loads: homes.map((bus) => ({ name: `Needs of ${bus}`, bus, ...needs(3) })),
        staticGenerators: homes.map((bus) => ({ name: `Roof of ${bus}`, bus, pMw: 0.01, profile: "solar", maxFeedInPercent: 30 })),
        batteries: homes.map((bus, i) => ({ ...BATTERY, name: `Battery of ${bus}`, bus, capacityMwh: 0.005 + 1e-6 * i })),
      } satisfies GridInput;
      const { grid, notes } = changeGrid(village, more);
      return { notes, result: runTimeSeries(Network.fromJSON(grid), { ...DAYS, from: "2019-05-29 13:00", to: "2019-05-29 13:00" }) };
    };
    const [most, tooMany] = [villageOf(300), villageOf(301)];
    expect(most.result.heldBackByDirection()).toMatchObject({ directions: WAYS.map((facing) => ({ facing })), evenly: { mwh: expect.any(Number) as number } });
    const other = tooMany.result.heldBackByDirection()!;
    expect(other.directions.map(({ facing }) => facing)).toEqual(["south"]);
    expect(other.evenly).toBeUndefined();
    const only = / MWh each\)\. If all that follow "solar" faced south \(profile "solar south"\), the loss would be [\d.]+ MWh, [\d.]+%\.$/;
    expect(lineIn(summarizeTimeSeries(tooMany.result))).toMatch(only);
    // As many homes are no problem if their batteries are the same.
    const alike = villageOf(301, { batteries: [{ name: "*", capacityMwh: 0.005 }] });
    expect(alike.result.heldBackByDirection()!.evenly).toBeDefined();
    // The title still names all ways if only some of the options know them.
    const rows = table(summarizeVariantsOverTime([{ name: "different", ...tooMany }, { name: "alike", ...alike }]), LIMITS)!;
    expect(rows.get("variant")![5]).toMatch(/ faced one way, the same number south, east and west$/);
    expect([rows.get("different")![5], rows.get("alike")![5]]).toEqual(["-", expect.stringMatching(/^[\d.]+ \([\d.]+%\)$/)]);
    expect(rows.get("different")![6]).toMatch(/^[\d.]+ \([\d.]+%\)$/);
  });

  test("lose nothing at night, and do not count without supply", () => {
    const night = onDays([{}, {}, {}], {}, { from: "2019-05-29 00:00", to: "2019-05-29 03:00" }).heldBackByDirection()!;
    expect(night.evenly).toEqual({ mwh: 0, percent: 0 });
    for (const each of night.directions) expect(each).toMatchObject({ mwh: 0, percent: 0 });
    const cut = onDays([{}, {}, {}], { lines: STREET.lines.map((line, i) => ({ ...line, inService: i < 2 })) });
    expect(cut.heldBackByDirection()).toEqual(onDays([{}, {}]).heldBackByDirection());
  });

  test("also work with values of somebody's own that say which way they face", () => {
    const sun = (share: number) => DAY.values.sun.map((value) => share * value);
    const profiles: Profiles = {
      ...DAY, values: { ...DAY.values, "roofs": sun(1), "roofs south": sun(1.2), "roofs north": sun(0.8) },
      typical: { roofs: { about: "The mean of two.", facing: { "roofs south": "south", "roofs north": "north" } } },
    };
    // South, 7.8 kWh get lost at each home, and north 0.2.
    expect(lineIn(summarizeTimeSeries(run({ staticGenerators: ROOFS.slice(1).map((roof) => ({ ...roof, profile: "roofs" })) }, { profiles })))).toBe(
      `Limit on feed-in: ${ALL.replace("3", "2")} They are held back for 2 hours and lose 0.006 MWh, 9.38% of what they could make (0.003 MWh each). ` +
        'If each roof that follows "roofs" faced one way, the same number south and north, the loss would be 0.008 MWh, 12.5%. ' +
        'If all of them faced south (profile "roofs south"), it would be 0.0156 MWh, 20.3%.',
    );
  });

  test("are as large as before, even if their energy and their size hardly fit together", () => {
    // What 1 stands for in the values. It counts as the size if the highest power is more than 130% of pMw, as only facing south.
    const highest = (name: string): number => Math.max(...Array.from(germany2019.values[name]));
    const mwPerValue = 0.013 / Math.sqrt(highest("solar") * highest("solar south"));
    const ofYear = (name: string): number => mwPerValue * 8760 * meanOf(germany2019.values[name]);
    const all = (roof: Partial<StaticGeneratorInput>) => onDays(HOMES.map(() => roof));
    const usual = all({ mwhPerYear: ofYear("solar") });
    expect(usual.heldBack!.map(({ sizeMw }) => sizeMw)).toEqual([0.01, 0.01, 0.01]);
    const south = all({ mwhPerYear: ofYear("solar south"), profile: "solar south" });
    expect(south.heldBack![0].sizeMw).toBeCloseTo(mwPerValue, 9);
    const asLarge = all({ mwhPerYear: ofYear("solar south"), profile: "solar south", maxFeedInPercent: (60 * 0.01) / mwPerValue });
    expect(usual.heldBackByDirection()!.directions[0].mwh).toBeCloseTo(totalOf(asLarge), 12);
    expect(totalOf(asLarge)).toBeGreaterThan(1.1 * totalOf(south));
  });

  test("count together with those that follow other values", () => {
    const mixed = (profile: string) => run({
      staticGenerators: roofsWith({ profile }, {}, { profile, maxFeedInPercent: undefined }),
      loads: STREET.loads.map((load) => ({ ...load, ...needs(3) })),
    }, { ...DAYS, profiles: [{ ...DAY, start: "2019-06-01" }, germany2019] });
    const [usual, ...facing] = ["solar", ...WAYS.map((way) => `solar ${way}`)].map(mixed);
    expect(usual.heldBack!.map(({ name }) => name)).toEqual(["Roof of First", "Roof of Second"]);
    const other = usual.heldBackByDirection()!;
    for (const [i, { mwh }] of other.directions.entries()) expect(mwh).toBeCloseTo(totalOf(facing[i]), 12);
    expect(other.evenly!.mwh).toBeCloseTo(meanOf(facing.map((each) => totalOf(each))), 12);
    expect(totalOf(facing[0])).toBeGreaterThan(totalOf(usual));
  });

  test("only count where the built-in average of all directions does", () => {
    const all = (roof: Partial<StaticGeneratorInput>) => onDays(HOMES.map(() => roof));
    expect(all({ profile: "solar south" }).heldBackByDirection()).toBeUndefined();
    expect(all({ maxFeedInPercent: undefined }).heldBackByDirection()).toBeUndefined();
    expect(run().heldBackByDirection()).toBeUndefined();
    // Somebody's own values can have the same names.
    const own = (name: string): Profiles => ({ values: { [name]: hourly((hour) => (hour === 12 ? 1 : 0)) }, stepMinutes: 60 });
    const withOwn = (name: string): TimeSeriesResult =>
      run({ staticGenerators: [{ ...ROOFS[0], profile: "solar" }], loads: [] }, { profiles: [own(name), germany2019], every: 101 });
    expect(withOwn("solar").heldBackByDirection()).toBeUndefined();
    const builtIn = run({ staticGenerators: [{ ...ROOFS[0], profile: "solar south" }], loads: [] }, { profiles: germany2019, every: 101 });
    expect(withOwn("solar south").heldBackByDirection()!.directions[0].mwh).toBeCloseTo(totalOf(builtIn), 12);
  });

  test("are not worth a word if they would not lose anything either", () => {
    const withLimit = (maxFeedInPercent: number) => onDays(HOMES.map(() => ({ maxFeedInPercent })));
    const text = lineIn(summarizeTimeSeries(withLimit(100)));
    expect(text).toMatch(/ They are never held back, because at most \d\d\.\d% would reach the grid\.$/);
    // Nothing now, but something then.
    const usual = withLimit(89);
    expect(totalOf(usual)).toBe(0);
    expect(lineIn(summarizeTimeSeries(usual))).toMatch(/would reach the grid\. If each roof that follows "solar" faced .* If all of them faced south .*, it would be 0\.00\d+ MWh, /);
  });
});

/** The table whose title starts like this, by the first cell of each row. */
function table(text: string, start: string, separator = " | "): Map<string, string[]> | undefined {
  const rows = text.split("\n\n").find((part) => part.startsWith(start))?.split("\n");
  return rows && new Map(rows.map((row) => row.split(separator)).map(([name, ...cells]) => [name, cells]));
}
const variant = (name: string, changes: GridChanges, options: Partial<TimeSeriesOptions> = {}): VariantOverTime => {
  const { grid, notes } = changeGrid(STREET, changes);
  return { name, notes, result: runTimeSeries(Network.fromJSON(grid), { profiles: DAY, ...options }) };
};
const limitAll = (maxFeedInPercent: number | undefined, more: object = {}): GridChanges => ({ staticGenerators: [{ name: "*", maxFeedInPercent, ...more }] });
const LIMITS = "variant | limit on feed-in";

describe("limits next to each other", () => {
  const variants = [
    variant("none", limitAll(undefined)), variant("60%", {}), variant("50%", limitAll(50)), variant("90%", limitAll(90)),
    variant("mixed", { staticGenerators: [{ name: "Roof of First", maxFeedInPercent: 0 }, { name: "Roof of Third", maxFeedInPercent: undefined }] }),
    variant("single", { staticGenerators: [{ name: "Roof of First", maxFeedInPercent: undefined }, { name: "Roof of Third", maxFeedInPercent: undefined }] }),
    variant("0%", limitAll(0)),
  ];

  test("have a table with what each of them costs and what still flows back", () => {
    const rows = table(summarizeVariantsOverTime(variants), LIMITS)!;
    const back = variants.map(({ result: { highestPower: { toExternalGridsMw: most } } }) => `${Number(most?.value.toPrecision(4))} at ${most?.time}`);
    expect([...rows]).toEqual([
      ["variant", ["limit on feed-in", "hours held back", "MWh lost", "% of what they could make", "MWh that each loses", "highest MW into external grids"]],
      ["none", ["none", "0", "0", "0", "0", back[0]]],
      ["60%", ["60% of the size of 3 static generators", "2", "0.009", "9.38", "0.003", back[1]]],
      ["50%", ["50% of the size of 3 static generators", "3", "0.018", "18.8", "0.006", back[2]]],
      ["90%", ["90% of the size of 3 static generators", "0 (at most 80% would reach the grid)", "0", "0", "0", back[3]]],
      // The first one only makes what its home needs, so it loses 1, 6, 7, 8 and 4 kWh.
      ["mixed", ["0 to 60% of the size of 2 static generators", "2 to 5", "0.029", "45.3", "0.003 to 0.026", back[4]]],
      ["single", ["60% of the size of 1 static generator", "2", "0.003", "9.38", "0.003", back[5]]],
      // Each roof makes just what its home needs. So nothing flows at all, and then nothing flows back.
      ["0%", ["0% of the size of 3 static generators", "5", "0.078", "81.3", "0.026", "0"]],
    ]);
    // In other grids, a little can be left from rounding.
    expect([1e-12, 0.0123456].map((value) => highestMw({ value, step: 52, time: "13:00" }))).toEqual(["0", "0.01235 at 13:00"]);
    // 8 kW flow back from each, and then 6, 5 and so on. Losses come on top.
    expect(back.slice(0, 6).map((cell) => Math.round(1000 * parseFloat(cell)))).toEqual([24, 18, 15, 24, 14, 22]);
  });

  test("leave what flows back to the table about batteries, if there is one", () => {
    const text = summarizeVariantsOverTime([
      ...variants.slice(0, 2), variant("Battery", { batteries: [{ ...BATTERY, charging: "solar peak" }] }), variant("Full early", { batteries: [BATTERY] }),
      variant("Never", { ...limitAll(90), batteries: [BATTERY] }),
    ]);
    expect(text.match(/highest MW into/g)).toHaveLength(1);
    const rows = table(text, LIMITS)!;
    // The first one takes all that the limit would hold back, and the second one half of it.
    expect(rows.get("Battery")).toEqual(["60% of the size of 3 static generators", "2 (0 with a battery)", "0.006", "6.25", "0.003 (0 with a battery)"]);
    expect(rows.get("Full early")).toEqual(["60% of the size of 3 static generators", "2 (1 with a battery)", "0.008", "8.33", "0.003 (0.002 with a battery)"]);
    expect(rows.get("Never")).toEqual(["90% of the size of 3 static generators", "0 (at most 80% would reach the grid)", "0", "0", "0"]);
    expect(text.indexOf(LIMITS)).toBeGreaterThan(text.indexOf("batteries at the highest loading"));
    // Only batteries that are out of service have no such table.
    const off = summarizeVariantsOverTime([variants[1], variant("Off", { batteries: [{ ...BATTERY, inService: false }] })]);
    expect(table(off, LIMITS)!.get("variant")).toContain("highest MW into external grids");
  });

  test("say what roofs that each face one way would lose, where that is different", () => {
    const options = { profiles: germany2019, from: "2019-05-29", to: "2019-05-29" };
    const start: GridChanges = { loads: [{ name: "*", profile: "home", mwhPerYear: 3 }] };
    const facing = (name: string, profile: string, more: GridChanges = {}) => variant(name, { ...start, ...limitAll(60, { profile }), ...more }, options);
    const [usual, south, east, west] = [facing("usual", "solar"), ...["south", "east", "west"].map((way) => facing(way, `solar ${way}`))];
    const none = variant("none", { ...start, ...limitAll(undefined, { profile: "solar" }) }, options);
    const rows = table(summarizeVariantsOverTime([none, usual, south, east, west]), LIMITS)!;
    const [EACH, SOUTH] = [
      'MWh lost if each roof that follows "solar" faced one way, the same number south, east and west', 'MWh lost if all that follow "solar" faced south (profile "solar south")',
    ];
    expect(rows.get("variant")!.slice(5)).toEqual([EACH, SOUTH, "highest MW into external grids"]);
    const cells = (place: number): string[] => ["none", "usual", "south"].map((name) => rows.get(name)![place]);
    expect(cells(6)).toEqual(["0", `${rows.get("south")![2]} (${rows.get("south")![3]}%)`, "-"]);
    const [lost, could] = (["mwh", "couldMwh"] as const).map((field) =>
      [south, east, west].reduce((sum, { result }) => sum + result.heldBack!.reduce((total, each) => total + each[field], 0), 0));
    expect(cells(5)).toEqual(["0", `${Number((lost / 3).toPrecision(4))} (${Number(((100 * lost) / could).toPrecision(3))}%)`, "-"]);

    // One or two roofs cannot face all ways. But the rows belong together, so one variant with enough of them is enough.
    const two: GridChanges = { staticGenerators: [{ name: "*", profile: "solar" }, { name: "Roof of Third", inService: false }] };
    const few = facing("few", "solar", two);
    const titles = (...variants: VariantOverTime[]): string[] => table(summarizeVariantsOverTime(variants), LIMITS)!.get("variant")!.slice(5, -1);
    expect([titles(none, few), titles(few, usual), titles(usual, few)]).toEqual([[SOUTH], [EACH, SOUTH], [EACH, SOUTH]]);
    expect(titles(none, south)).toEqual([]);
  });

  test("name the same way in each row, the one in which any of them would lose most", () => {
    const start: GridChanges = { loads: [{ name: "*", profile: "home", mwhPerYear: 3 }] };
    const on = (from: string, to: string) => ({ profiles: germany2019, from: `2019-05-29 ${from}`, to: `2019-05-29 ${to}` });
    const usual = { ...start, ...limitAll(60, { profile: "solar" }) };
    const [noon, evening] = [variant("noon", usual, on("10:00", "14:00")), variant("evening", usual, on("16:30", "21:00"))];
    const late = variant("late", usual, on("17:00", "21:00"));
    const [ofSouth, , ofWest] = evening.result.heldBackByDirection()!.directions;
    expect(ofWest.mwh).toBeGreaterThan(ofSouth.mwh);
    for (const [variants, { facing, mwh, percent }] of [[[noon, evening], ofSouth], [[evening, noon], ofSouth], [[evening, late], ofWest]] as const) {
      const rows = table(summarizeVariantsOverTime(variants), LIMITS)!;
      expect(rows.get("variant")![6]).toBe(`MWh lost if all that follow "solar" faced ${facing} (profile "solar ${facing}")`);
      expect(rows.get("evening")![6]).toBe(`${Number(mwh.toPrecision(4))} (${Number(percent.toPrecision(3))}%)`);
    }
  });

  test("have no such table without limits, and no row without results", () => {
    const more = variant("More", { ...limitAll(undefined), loads: [{ name: "*", pMw: "+10%" }] });
    expect(summarizeVariantsOverTime([variants[0], more])).not.toMatch(/limit|lost|highest MW/i);
    const off = variant("Off", limitAll(60, { inService: false }));
    expect(table(summarizeVariantsOverTime([variants[0], off]), LIMITS)).toBeUndefined();
    const heavy = variant("Heavy", { loads: [{ name: "*", pMw: 400 }] });
    expect([...table(summarizeVariantsOverTime([variants[0], variants[1], heavy]), LIMITS)!.keys()]).toEqual(["variant", "none", "60%"]);
    expect(summarizeVariantsOverTime([variants[0], heavy])).not.toContain("lost");
  });
});

describe("single static generators", () => {
  const TITLE = "static generator, MWh that it makes, MWh lost to its limit, % of what it could make, hours held back, limit in % of its size, " +
    "highest % that would reach the grid without it, size MW";
  const HEAD = ["static generator", TITLE.split(", ").slice(1)] as const;

  test("have a table if there are only a few, or if somebody asks for it", () => {
    const rows = table(summarizeTimeSeries(run({ staticGenerators: [
      ROOFS[0], { ...ROOFS[1], maxFeedInPercent: undefined }, { ...ROOFS[2], maxFeedInPercent: undefined, name: "Off", inService: false }, { ...ROOFS[2], ...withoutSize(26.28), name: undefined },
    ] })), "static generator, ", ", ");
    expect(rows).toEqual(new Map<string, string[]>([
      HEAD, ["Roof of First", ["0.029", "0.003", "9.38", "2", "60", "80", "0.01"]], ["Roof of Second", ["no limit"]], ["Off", ["out of service"]],
      ["Static generator 3 (at Third)", ["0.072", "0", "0", "0", "60", "unknown", "unknown"]],
    ]));
    const many = Array.from({ length: 13 }, (_, i) => ({ ...ROOFS[0], name: `Roof ${i}`, pMw: 0.001, bus: HOMES[i % 3] }));
    const result = run({ staticGenerators: many });
    expect(table(summarizeTimeSeries(result), "static generator, ", ", ")).toBeUndefined();
    expect(table(summarizeTimeSeries(result, { show: ["staticGenerators"] }), "static generator, ", ", ")!.size).toBe(14);
    expect([...table(summarizeTimeSeries(result, { show: ["Roof 7"] }), "static generator, ", ", ")!.keys()]).toEqual(["static generator", "Roof 7"]);
    expect(summarizeTimeSeries(result, { show: ["Roof 70"] })).toMatch(/\nThere is no month, bus, line, transformer or static generator named "Roof 70"\. Closest names: .*"Roof 7"/);
  });

  test("come with those that lose most if there are too many", () => {
    // The first one has no limit, so it has nothing to lose.
    const many = Array.from({ length: 101 }, (_, i) =>
      ({ ...ROOFS[0], name: `Roof ${i}`, bus: HOMES[i % 3], pMw: 0.0001 * (i + 1), maxFeedInPercent: i === 0 ? undefined : 60 }));
    const rows = summarizeTimeSeries(run({ staticGenerators: many }), { show: ["staticGenerators"] })
      .split(`The 100 of 101 that lose most. Ask for others by name.\n${TITLE}\n`)[1].split("\n");
    expect([rows.length, rows[0].split(", ")[0], rows[99].split(", ")[0]]).toEqual([100, "Roof 100", "Roof 1"]);
  });

  test("stand next to each other for several variants", () => {
    const variants = [
      variant("none", limitAll(undefined)), variant("60%", {}),
      variant("New", { staticGenerators: [{ name: "Roof of First", maxFeedInPercent: 50 }, { name: "Roof of Third", inService: false }, { ...ROOFS[2], name: "New" }] }),
    ];
    expect(summarizeVariantsOverTime(variants)).toContain([
      "static generator: MWh lost to its limit (% of what it could make) | Roof of First | Roof of Second | Roof of Third | New",
      "none | no limit | no limit | no limit | -", "60% | 0.003 (9.38%) | 0.003 (9.38%) | 0.003 (9.38%) | -",
      "New | 0.006 (18.8%) | 0.003 (9.38%) | out of service | 0.003 (9.38%)",
    ].join("\n"));
    expect(summarizeVariantsOverTime(variants.slice(0, 1), { show: ["staticGenerators"] })).toContain('There are no results for "staticGenerators".');
  });
});

describe("one moment", () => {
  /** Without values over time, each roof makes 10 kW, and may feed in 6 of them plus 1 for the home. */
  const now = ({ grid, notes }: ReturnType<typeof changeGrid>, name = "") => {
    const network = Network.fromJSON(grid);
    return { name, notes, network, result: runPowerFlow(network) };
  };

  test("says how much limits hold back", () => {
    const summaryOf = (changes: GridChanges): string => {
      const { network, result } = now(changeGrid(STREET, changes));
      return lineIn(summarize(network, result), "Losses:")!;
    };
    expect(summaryOf({})).toMatch(/ Loads draw 0\.003 MW\. Limits on feed-in hold back 0\.009 MW\.$/);
    expect(summaryOf({ loads: [{ name: "*", pMw: 0.005 }] })).toMatch(/ Loads draw 0\.015 MW\. Limits on feed-in hold back 0 MW\.$/);
    expect(summaryOf({ batteries: [{ ...BATTERY, pMw: 0.001 }] })).toMatch(/ Batteries draw 0\.001 MW\. Limits on feed-in hold back 0\.008 MW\.$/);
    expect(summaryOf(limitAll(undefined))).toMatch(/ Loads draw 0\.003 MW\.$/);
  });

  test("has a column for that if options are compared", () => {
    const variants = [now(changeGrid(STREET, limitAll(undefined)), "none"), now(changeGrid(STREET, {}), "60%"), now(changeGrid(STREET, limitAll(20)), "20%")];
    const rows = table(summarizeVariants(variants), "variant | what is different")!;
    expect(rows.get("variant")!.at(-1)).toBe("held back by limits on feed-in MW");
    expect(["none", "60%", "20%"].map((name) => rows.get(name)!.at(-1))).toEqual(["0", "0.009", "0.021"]);
    expect(summarizeVariants(variants.slice(0, 1))).not.toContain("limit");
  });
});

describe("unknown phases", () => {
  const roofs = (maxFeedInPercent: number | undefined): GridChanges => limitAll(maxFeedInPercent, { phase: "unknown" });
  const drawnVariant = (name: string, changes: GridChanges) => {
    const { grid, notes } = changeGrid(STREET, changes);
    const drawn = runUnknownPhases(Network.fromJSON(grid), { profiles: DAY, draws: 20 });
    const { network } = drawn.draws[3];
    return { name, notes, network, drawn, result: runTimeSeries(network, { profiles: DAY }) };
  };

  test("come with the same line and table, about the draw that is shown in full", () => {
    const limited = drawnVariant("60%", roofs(60));
    const text = summarizeUnknownPhases(limited.drawn, { inFull: runTimeSeries(limited.drawn.typical.network, { profiles: DAY }) });
    const [before, inFull] = text.split("The typical draw in full:");
    expect(before).not.toContain("Limit on feed-in:");
    expect(inFull).toContain(`\nLimit on feed-in: ${ALL} They are held back for 2 hours and lose 0.009 MWh, `);
    const compared = summarizeVariantsOnPhases([drawnVariant("none", roofs(undefined)), limited]);
    expect(compared.split("A typical draw in full")[0]).not.toContain("held back");
    expect(table(compared, LIMITS)!.get("60%")!.slice(0, 5)).toEqual(["60% of the size of 3 static generators", "2", "0.009", "9.38", "0.003"]);
  });

  test("at one moment say how much is held back, whatever the phases are", () => {
    const network = Network.fromJSON(changeGrid(STREET, roofs(60)).grid);
    const drawn = runUnknownPhases(network, { draws: 20 });
    // Each draw is the same grid, with its limits. So the usual calculation can show it in full.
    expect(drawn.network.toJSON()).toEqual(network.toJSON());
    for (const { network: own } of [drawn.typical, drawn.evenly, drawn.inTurn]) {
      expect([...own.staticGenerators].map(({ pMw, maxFeedInPercent }) => [pMw, maxFeedInPercent])).toEqual(HOMES.map(() => [0.01, 60]));
      const result = runPowerFlow(own);
      expect(result.converged && result.staticGenerators.map(({ heldBackMw }) => heldBackMw!.toFixed(9))).toEqual(HOMES.map(() => "0.003000000"));
    }
    const inFull = runPowerFlow(drawn.typical.network);
    expect(inFull.converged && summarizeUnknownPhases(drawn, { inFull })).toMatch(/\nThe typical draw in full:\n[^]*Limits on feed-in hold back 0\.009 MW\./);
  });
});
