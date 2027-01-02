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

describe("roofs that face south", () => {
  const DAYS = { profiles: germany2019, from: "2019-05-27", to: "2019-06-02" };
  const onDays = (changes: Partial<StaticGeneratorInput>, more: Partial<GridInput> = {}) => run({
    loads: STREET.loads.map((load) => ({ ...load, profile: "home", mwhPerYear: 3 })),
    staticGenerators: roofsWith(...HOMES.map(() => ({ profile: "solar", ...changes }))), ...more,
  }, DAYS);
  const four = (value: number): string => String(Number(value.toPrecision(4)));
  const three = (value: number): string => String(Number(value.toPrecision(3)));
  const meanOf = (values: ArrayLike<number>): number => Array.from(values).reduce((sum, value) => sum + value, 0) / values.length;
  /** How much more the same roof makes in a year if it faces south. */
  const MORE = meanOf(germany2019.values["solar south"]) / meanOf(germany2019.values.solar);
  const totalOf = ({ heldBack }: TimeSeriesResult, field: "mwh" | "couldMwh" = "mwh"): number => heldBack!.reduce((sum, each) => sum + each[field], 0);

  test("would lose as much as if the grid had them", () => {
    expect(MORE).toBeCloseTo(1.156, 3);
    const batteries: BatteryInput[] = [{ ...BATTERY, charging: "solar peak" }];
    for (const [changes, more, facing] of [
      [{}, {}, {}], [{ maxFeedInPercent: 40 }, { batteries }, {}],
      // The same panels make more there, whether their energy or their size says how large they are.
      [{ mwhPerYear: 9 }, {}, { mwhPerYear: 9 * MORE }], [{ mwhPerYear: 9, pMw: undefined }, {}, { mwhPerYear: 9 * MORE, pMw: undefined }],
    ] as ReadonlyArray<[Partial<StaticGeneratorInput>, Partial<GridInput>, Partial<StaticGeneratorInput>]>) {
      const [usual, south] = [onDays(changes, more), onDays({ ...changes, ...facing, profile: "solar south" }, more)];
      const worst = usual.heldBackAtWorst()!;
      expect(worst).toMatchObject({ insteadOf: "solar", profile: "solar south", inWords: "faced south" });
      expect(worst.mwh).toBeCloseTo(totalOf(south), 12);
      expect(worst.percent).toBeCloseTo((100 * totalOf(south)) / totalOf(south, "couldMwh"), 9);
      expect(worst.mwh).toBeGreaterThan(1.3 * totalOf(usual));
      expect(lineIn(summarizeTimeSeries(usual))).toMatch(new RegExp(
        ` If all that follow "solar" faced south \\(profile "solar south"\\), the loss would be ${four(worst.mwh)} MWh, ${three(worst.percent)}%\\.$`.replaceAll(".", "\\.").replaceAll("\\\\.", "\\."),
      ));
      // It is only worked out once, and nothing in the result itself has changed.
      expect(usual.heldBackAtWorst()).toBe(worst);
      expect(usual.network.staticGenerators.get("Roof of First").profile).toBe("solar");
    }
  });

  test("are as large as before, even if their energy and their size hardly fit together", () => {
    // What 1 stands for in the values. It counts as the size if the highest power is more than 130% of pMw, as only facing south.
    const highest = (name: string): number => Math.max(...Array.from(germany2019.values[name]));
    const mwPerValue = 0.013 / Math.sqrt(highest("solar") * highest("solar south"));
    const ofYear = (name: string): number => mwPerValue * 8760 * meanOf(germany2019.values[name]);
    const usual = onDays({ mwhPerYear: ofYear("solar") });
    expect(usual.heldBack!.map(({ sizeMw }) => sizeMw)).toEqual([0.01, 0.01, 0.01]);
    const south = onDays({ mwhPerYear: ofYear("solar south"), profile: "solar south" });
    expect(south.heldBack![0].sizeMw).toBeCloseTo(mwPerValue, 9);
    const asLarge = onDays({ mwhPerYear: ofYear("solar south"), profile: "solar south", maxFeedInPercent: (60 * 0.01) / mwPerValue });
    expect(usual.heldBackAtWorst()!.mwh).toBeCloseTo(totalOf(asLarge), 12);
    expect(totalOf(asLarge)).toBeGreaterThan(1.1 * totalOf(south));
  });

  test("count together with those that follow other values", () => {
    const mixed = (profile: string) => run({
      staticGenerators: roofsWith({ profile }, {}, { profile, maxFeedInPercent: undefined }),
      loads: STREET.loads.map((load) => ({ ...load, profile: "home", mwhPerYear: 3 })),
    }, { ...DAYS, profiles: [{ ...DAY, start: "2019-06-01" }, germany2019] });
    const [usual, south] = [mixed("solar"), mixed("solar south")];
    expect(usual.heldBack!.map(({ name }) => name)).toEqual(["Roof of First", "Roof of Second"]);
    expect(usual.heldBackAtWorst()!.mwh).toBeCloseTo(totalOf(south), 12);
    expect(totalOf(south)).toBeGreaterThan(totalOf(usual));
  });

  test("only count where the built-in average of all directions does", () => {
    expect(onDays({ profile: "solar south" }).heldBackAtWorst()).toBeUndefined();
    expect(onDays({ maxFeedInPercent: undefined }).heldBackAtWorst()).toBeUndefined();
    expect(run().heldBackAtWorst()).toBeUndefined();
    // Somebody's own values can have the same names.
    const own = (name: string): Profiles => ({ values: { [name]: hourly((hour) => (hour === 12 ? 1 : 0)) }, stepMinutes: 60 });
    const withOwn = (name: string): TimeSeriesResult =>
      run({ staticGenerators: [{ ...ROOFS[0], profile: "solar" }], loads: [] }, { profiles: [own(name), germany2019], every: 101 });
    expect(withOwn("solar").heldBackAtWorst()).toBeUndefined();
    const builtIn = run({ staticGenerators: [{ ...ROOFS[0], profile: "solar south" }], loads: [] }, { profiles: germany2019, every: 101 });
    expect(withOwn("solar south").heldBackAtWorst()!.mwh).toBeCloseTo(totalOf(builtIn), 12);
  });

  test("are not worth a word if they would not lose anything either", () => {
    const text = lineIn(summarizeTimeSeries(onDays({ maxFeedInPercent: 100 })));
    expect(text).toMatch(/ They are never held back, because at most \d\d\.\d% would reach the grid\.$/);
    // Nothing now, but something then.
    const usual = onDays({ maxFeedInPercent: 89 });
    expect(totalOf(usual)).toBe(0);
    expect(lineIn(summarizeTimeSeries(usual))).toMatch(/would reach the grid\. If all that follow "solar" faced south .*, the loss would be 0\.00\d+ MWh, /);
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
    const text = summarizeVariantsOverTime([...variants.slice(0, 2), variant("Battery", { batteries: [{ ...BATTERY, charging: "solar peak" }] })]);
    expect(text.match(/highest MW into/g)).toHaveLength(1);
    const rows = table(text, LIMITS)!;
    // It takes what the limit would hold back.
    expect(rows.get("Battery")).toEqual(["60% of the size of 3 static generators", "0 to 2", "0.006", "6.25", "0 to 0.003"]);
    expect(text.indexOf(LIMITS)).toBeGreaterThan(text.indexOf("batteries at the highest loading"));
    // Only batteries that are out of service have no such table.
    const off = summarizeVariantsOverTime([variants[1], variant("Off", { batteries: [{ ...BATTERY, inService: false }] })]);
    expect(table(off, LIMITS)!.get("variant")).toContain("highest MW into external grids");
  });

  test("say what roofs facing south would lose, where that is different", () => {
    const options = { profiles: germany2019, from: "2019-05-29", to: "2019-05-29" };
    const start: GridChanges = { loads: [{ name: "*", profile: "home", mwhPerYear: 3 }] };
    const usual = variant("usual", { ...start, ...limitAll(60, { profile: "solar" }) }, options);
    const south = variant("south", { ...start, ...limitAll(60, { profile: "solar south" }) }, options);
    const none = variant("none", { ...start, ...limitAll(undefined, { profile: "solar" }) }, options);
    const rows = table(summarizeVariantsOverTime([none, usual, south]), LIMITS)!;
    const title = 'MWh lost if all that follow "solar" faced south (profile "solar south")';
    const place = rows.get("variant")!.indexOf(title);
    expect(place).toBe(5);
    const [mwh, percent] = [rows.get("south")![2], rows.get("south")![3]];
    expect(["none", "usual", "south"].map((name) => rows.get(name)![place])).toEqual(["0", `${mwh} (${percent}%)`, "-"]);
    expect(summarizeVariantsOverTime([none, south])).not.toContain("faced south");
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
