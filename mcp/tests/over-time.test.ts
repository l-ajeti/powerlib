import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  changeGrid, type GridChanges, type GridInput, Network, type Profiles, readGridFile, runTimeSeries, summarizeTimeSeries,
  summarizeVariantsOverTime,
} from "powerlib";
import { germany2019 } from "powerlib/profiles";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { GridStore } from "../src/grid-store.ts";
import { runPowerFlowTool } from "../src/run-power-flow.ts";
import { ToolError } from "../src/tool.ts";

const folder = mkdtempSync(join(tmpdir(), "over-time-"));
afterAll(() => rmSync(folder, { recursive: true }));
afterEach(() => vi.restoreAllMocks());
const save = (name: string, content: string | Uint8Array): string => {
  const path = join(folder, name);
  writeFileSync(path, content);
  return path;
};
const PANDAPOWER = fileURLToPath(new URL("../../tests/files/pandapower/values_over_time.json", import.meta.url));
const OPTIONS = { enforceReactiveLimits: true };

const tool = runPowerFlowTool(new GridStore());
const run = (args: Record<string, unknown>): string => tool.run(args);
const refusal = (args: Record<string, unknown>): string => {
  try {
    run(args);
  } catch (error) {
    if (error instanceof ToolError) return error.message;
    throw error;
  }
  throw new Error("should be refused");
};
const idIn = (text: string): string => /grid-[0-9a-f]{10}/.exec(text)![0];
/** The answer without the lines about the grid. */
const about = (text: string, first: RegExp = /^(Solved|No solution|Every variant)/m): string => text.slice(text.search(first));

/** A street with a transformer and a home at each of its houses. */
const STREET: GridInput = {
  buses: [{ name: "Grid", vnKv: 20 }, ...["Station", "House 1", "House 2", "House 3"].map((name) => ({ name, vnKv: 0.4 }))],
  externalGrids: [{ name: "Net", bus: "Grid" }],
  transformers: [{ name: "Trafo", hvBus: "Grid", lvBus: "Station", stdType: "0.25 MVA 20/0.4 kV" }],
  lines: ["House 1", "House 2", "House 3"].map((bus, i, all) => ({
    name: `Cable ${i + 1}`, fromBus: i === 0 ? "Station" : all[i - 1], toBus: bus, lengthKm: 0.1, stdType: "NAYY 4x150 SE",
  })),
  loads: ["House 1", "House 2", "House 3"].map((bus) => ({ name: `Home at ${bus}`, bus, pMw: 0.01, qMvar: 0.002, profile: "home" })),
};
const DAY = {
  home: [3, 2, 2, 2, 2, 3, 5, 6, 5, 4, 4, 5, 6, 5, 4, 4, 5, 7, 9, 10, 9, 8, 6, 4].map((value) => value / 10),
  sun: [0, 0, 0, 0, 0, 0, 5, 20, 40, 60, 75, 85, 90, 90, 80, 65, 45, 25, 8, 0, 0, 0, 0, 0].map((value) => value / 100),
};
const SOLAR: GridChanges = { staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.03, profile: "sun" }] };

const inLibrary = (grid: GridInput, profiles: Profiles | readonly Profiles[], more = {}) =>
  runTimeSeries(Network.fromJSON(grid), { ...OPTIONS, profiles, ...more });

describe("a day in the question", () => {
  test("gets the answer of powerlib itself, with the changes", () => {
    const text = run({ grid: STREET, changes: SOLAR, overTime: { profiles: DAY } });
    const { grid, notes } = changeGrid(STREET, SOLAR);
    const result = inLibrary(grid, { values: DAY, stepMinutes: 60 });
    expect(text).toBe([`gridId: ${idIn(text)}`, "Changes:", `- ${notes[0]}`, summarizeTimeSeries(result)].join("\n"));
    expect(notes[0]).toContain("added at 3 of 3 buses with a load");
    expect(text).toContain("24 hours from 00:00 to 23:00, in steps of 60 minutes.");
    // Three roofs with 90% of 30 kW, for homes with 60% of 10 kW.
    expect(text).toMatch(/static generators [\d.]+ MWh \(at most 0\.081 MW, at 12:00\)/);
    expect(text).toMatch(/loads [\d.]+ MWh \(at most 0\.03 MW, at 19:00\)/);
  });

  test("can come in other forms", () => {
    const id = idIn(run({ grid: STREET }));
    const { sun: _, ...home } = DAY;
    const right = run({ gridId: id, overTime: { profiles: home } });
    expect(right).toContain("Solved, no warnings.");
    for (const overTime of [
      JSON.stringify({ profiles: home }), { profiles: JSON.stringify(home) }, { profiles: home, from: null, to: null, limits: null },
      { profiles: home, limits: { vmLowerPu: null } }, { profiles: home, limits: "{}" },
    ]) {
      expect(run({ gridId: id, overTime })).toBe(right);
    }
    for (const nothing of [null, false]) expect(run({ gridId: id, overTime: nothing })).toBe(run({ gridId: id }));
  });

  test.each([[24, 60], [48, 30], [96, 15], [168, 60], [8760, 60], [8784, 60], [35_040, 15]])("%d values", (count, minutes) => {
    const text = run({ grid: STREET, overTime: { profiles: { home: Array.from({ length: count }, (_, i) => 0.5 + (i % 2) / 4) } } });
    expect(text).toContain(`\n${(count * minutes) / 60} hours from `);
    expect(text).toContain(`, in steps of ${minutes} minutes.`);
  });

  test("may have values of several lengths, and gaps", () => {
    const { home, sun } = DAY;
    const profiles = { home: home.map((value, hour) => (hour === 3 ? null : value)), sun: sun.flatMap((value) => [value, value]) };
    const text = run({ grid: STREET, changes: SOLAR, overTime: { profiles } });
    expect(text).toContain("24 hours from 00:00 to 23:30, in steps of 30 minutes.");
    expect(text).toContain('- 1 missing value is filled in from those around it, in "home".');
  });
});

describe("a file with values over time", () => {
  const csv = ["Time;home;sun (%)", ...DAY.home.map((value, hour) => `09.07.2025 ${hour}:00;${String(value).replace(".", ",")};${DAY.sun[hour] * 100}`)];

  test("is read by its path, and the grid goes on with its gridId", () => {
    const path = save("July.csv", csv.join("\n"));
    const text = run({ grid: STREET, changes: SOLAR, overTime: { profiles: path } });
    const { grid } = changeGrid(STREET, SOLAR);
    const right = summarizeTimeSeries(inLibrary(grid, { values: DAY, stepMinutes: 60, start: "2025-07-09 00:00" }));
    expect(about(text)).toBe(right);
    expect(run({ gridId: idIn(text), overTime: { profiles: ` "${path}" ` } })).toBe(`gridId: ${idIn(text)}\n${right}`);
    const morning = run({ gridId: idIn(text), overTime: { profiles: path, from: "2025-07-09 06:00", to: "2025-07-09 11:00" } });
    expect(morning).toContain("\n6 hours from 2025-07-09 06:00 to 2025-07-09 11:00, ");
  });

  test("can come from Windows and from Excel", () => {
    const heating = csv.join("\r\n").replace("home", "Wärme");
    const grid = { ...STREET, loads: STREET.loads!.map((load) => ({ ...load, profile: "Wärme" })) };
    const utf16 = (isBig: boolean): Buffer => {
      const bytes = Buffer.from(`\ufeff${heating}`, "utf16le");
      return isBig ? bytes.swap16() : bytes;
    };
    const forms = [heating, `\ufeff${heating}`, Buffer.from(heating, "latin1"), utf16(false), utf16(true)];
    const answers = forms.map((form, i) => run({ grid, overTime: { profiles: save(`form ${i}.csv`, form) } }));
    expect(answers[0]).toContain("Solved, no warnings.");
    expect(new Set(answers).size).toBe(1);
  });

  test("can be one of several", () => {
    const [homes, sun] = [[0, 1], [0, 2]].map((columns, i) => {
      return save(`${i}.csv`, csv.map((line) => columns.map((column) => line.split(";")[column]).join(";")).join("\n"));
    });
    const apart = run({ grid: STREET, changes: SOLAR, overTime: { profiles: [homes, sun] } });
    expect(apart).toBe(run({ grid: STREET, changes: SOLAR, overTime: { profiles: save("Both.csv", csv.join("\n")) } }));
  });

  test("says why it cannot be used, and nothing about what is in it", () => {
    for (const secret of ["user;password\nanna;secret\n", "secret", '{"token": "secret"}', "secret,1\nsecret,2"]) {
      const message = refusal({ grid: STREET, overTime: { profiles: save("other.csv", secret) } });
      expect(message).toMatch(/^Nothing was calculated, because powerlib cannot use other\.csv:\n- /);
      expect(message).not.toMatch(/secret|anna|password/);
    }
    const start = { grid: STREET };
    expect(refusal({ ...start, overTime: { profiles: "~/year.xlsx" } })).toBe(
      "overTime.profiles must be the path of a file that ends with .csv. From Excel, save the sheet as CSV first.",
    );
    expect(refusal({ ...start, overTime: { profiles: "//server/year.csv" } })).toBe(
      "overTime.profiles cannot be a network path. Copy the file to this computer first.",
    );
    expect(refusal({ ...start, overTime: { profiles: join(folder, "none.csv") } })).toMatch(
      /^There is no file .*none\.csv\. Use the path as the user gave it, such as ~\/Documents\/year\.csv\.$/,
    );
  });
});

describe("a pandapower file with values inside", () => {
  const { grid, profiles } = readGridFile(readFileSync(PANDAPOWER, "utf8"));

  test("needs nothing else, and its grid keeps the values", () => {
    const first = run({ gridFile: PANDAPOWER });
    expect(first).toContain("- The file also has values over time, in steps of 60 minutes from 2025-03-29 12:00 on.");
    const right = summarizeTimeSeries(inLibrary(grid, profiles));
    for (const overTime of [{}, true, "{}"]) expect(run({ gridId: idIn(first), overTime })).toBe(`gridId: ${idIn(first)}\n${right}`);

    const changes: GridChanges = { loads: [{ name: "*", scaling: "+20%" }] };
    const more = run({ gridId: idIn(first), changes });
    const { grid: changed } = changeGrid(grid, changes);
    expect(about(run({ gridId: idIn(more), overTime: {} }))).toBe(summarizeTimeSeries(inLibrary(changed, profiles)));
  });

  test("own values come first", () => {
    const { from, to } = inLibrary(grid, profiles);
    const name = Object.keys(profiles[0].values)[0];
    const answer = run({ gridFile: PANDAPOWER, overTime: { profiles: { [name]: DAY.sun } } });
    expect(answer).toContain(`24 hours from ${from} to ${to}`);
    expect(answer).not.toContain(about(run({ gridFile: PANDAPOWER, overTime: {} })));
  });
});

describe("variants over time", () => {
  const roofs = (pMw: number) => ({ staticGenerators: [{ name: "Solar *", every: 1, pMw, profile: "sun" }] });
  const variants = [{ name: "Solar", ...roofs(0.03) }, { name: "More solar", ...roofs(0.15) }];
  const overTime = { profiles: DAY };

  test("get a row each, with the same numbers as on their own", () => {
    const { home, ...others } = DAY;
    const text = run({ grid: STREET, variants, overTime: { profiles: { ...others, home } } });
    const all = [{ name: "0", changes: {} }, ...variants.map(({ name, ...changes }) => ({ name, changes }))];
    const rows = all.map(({ name, changes }) => {
      const { grid, notes } = changeGrid(STREET, changes);
      return { name, notes, result: inLibrary(grid, { values: DAY, stepMinutes: 60 }) };
    });
    expect(text).toBe(
      `gridId: ${idIn(text)}\nEvery variant is made to the same grid on its own, so they do not add up. To go on with one, ` +
        `send its changes again.\n\n${summarizeVariantsOverTime(rows)}`,
    );
    expect(text).toMatch(/\nMore solar \| [^|]* \| 7 \| 192\.\d Line "Cable 1" at 13:00 \| /);
  });

  test("show what inverters with a curve change", () => {
    const [{ staticGenerators: [roof] }] = [roofs(0.12)];
    const curves = ["Q(V)", "cosPhi(P)"].map((qCurve) => ({ name: qCurve, staticGenerators: [{ ...roof, qCurve }] }));
    const text = run({ grid: STREET, variants: [{ name: "Fixed", staticGenerators: [roof] }, ...curves], overTime });
    const highest = ["Fixed", "Q(V)", "cosPhi(P)"].map((name) => {
      const cells = text.split("\n").find((line) => line.startsWith(`${name} | `))!.split(" | ");
      return cells.find((cell) => / House 3 at 13:00$/.test(cell))!;
    });
    const [fixed, byVoltage, byPower] = highest.map(parseFloat);
    expect(fixed).toBeGreaterThan(byVoltage + 0.01);
    expect(byVoltage).not.toBeCloseTo(byPower, 3);
    const { grid } = changeGrid(STREET, { staticGenerators: [{ ...roof, qCurve: "Q(V)" }] });
    expect(byVoltage).toBeCloseTo(inLibrary(grid, { values: DAY, stepMinutes: 60 }).bus("House 3").highest!.value, 4);
    // At one moment, each inverter has a result of its own.
    const noon = run({ grid, overTime, show: ["13:00", "Solar House 3"] });
    expect(noon).toMatch(/Everything at 13:00:\n[^]*\nsource, MW and Mvar supplied\nSolar House 3, 0\.108, -0\.0\d+\n\nIn the grid:\n/);
    // Over the whole day, there is only what the grid says.
    const [, data] = run({ grid, overTime, show: ["Solar House 3"] }).split("\nIn the grid:\n");
    expect(JSON.parse(data)).toEqual({ staticGenerators: [{ ...roof, every: undefined, name: "Solar House 3", bus: "House 3", qCurve: "Q(V)" }] });
  });

  test("with mistakes are named, and the others are calculated", () => {
    const wrong = { name: "Wrong", loads: [{ name: "*", profile: "homes" }] };
    const text = run({ grid: STREET, variants: [...variants, wrong], overTime });
    expect(text).toMatch(/\n\nNot calculated, because of mistakes:\n- Wrong: Load "Home at House 1": there are no values named "homes"\. There are values for "home", "sun", /);
    expect(text).toContain("\nMore solar | ");
    expect(refusal({ grid: STREET, changes: wrong, variants: [wrong], overTime })).toMatch(/^Every variant has a mistake:\n- 0: .*\n- Wrong: /);
    const broken = { ...STREET, externalGrids: [{ name: "Net", bus: "Gird" }] };
    expect(refusal({ grid: broken, variants, overTime })).toContain('Nothing was calculated, because of mistakes in the grid:\n- External grid "Net": ');
  });

  test("can be the only ones that follow values", () => {
    const still = { ...STREET, loads: STREET.loads!.map(({ profile: _, ...load }) => load) };
    const text = run({ grid: still, variants, overTime });
    expect(text).toContain("The grid without changes has no row, because no load or generator in it follows any values.");
    expect(text).not.toMatch(/^0 \| |mistake/m);
    expect(text).toContain("Check this before you trust the numbers:\n- All variants: No load has values, so all of them draw the same power");
    expect(text).toContain("\nSolar | ");
    const nothing = "in overTime:\n- No load or generator follows any values.";
    const own = refusal({ grid: still, overTime });
    expect(own).toContain(nothing);
    expect(own).toMatch(/ Send its gridId with overTime, and with changes that give loads and generators a profile\.$/);
    // Only whoever has no values gets the built-in ones as an example.
    const none = refusal({ grid: still, overTime: {} });
    expect(none).toContain(nothing);
    expect(none).toMatch(/ Send its gridId with changes, such as loads \[\{"name": "\*", "profile": "home", "mwhPerYear": 3\}\], and overTime\.$/);
  });

  test("share the time, and go through the same moments", () => {
    let [now, looks] = [0, 0];
    // With 5 ms for each step, the three of them would take 131 seconds. The first steps take longer.
    const clock = (): number => (now += looks++ < 50 ? 50 : 5);
    vi.spyOn(performance, "now").mockImplementation(clock);
    vi.spyOn(Date, "now").mockImplementation(clock);
    const year = Object.fromEntries(Object.entries(DAY).map(([name, values]) => [name, Array.from({ length: 8760 }, (_, i) => values[i % 24])]));
    const text = run({ grid: STREET, variants, overTime: { profiles: year } });
    expect(now).toBeLessThan(35_000);
    expect(text).toMatch(/\n\nAll variants: 8760 hours .* To save time, only one step in \d+ is calculated, evenly spread\./);
    expect(text).toMatch(/\nSolar \| [^|]* \| 0 \| 34\.8 Line "Cable 1" on /);
  });

  test.each([0.7, 0.75])("go through every step if there is time for that, such as with %d ms for each", (ms) => {
    let now = 0;
    const clock = (): number => (now += ms);
    vi.spyOn(performance, "now").mockImplementation(clock);
    vi.spyOn(Date, "now").mockImplementation(clock);
    const year = Object.fromEntries(Object.entries(DAY).map(([name, values]) => [name, Array.from({ length: 8760 }, (_, i) => values[i % 24])]));
    expect(run({ grid: STREET, variants, overTime: { profiles: year } })).not.toContain("To save time");
    expect(now).toBeGreaterThan(3 * 8760 * ms);
    expect(now).toBeLessThan(25_000);
  });

  test("that would take too long are named", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 400));
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `Number ${i + 1}`, ...SOLAR }));
    const text = run({ grid: STREET, variants: many, overTime });
    const done = text.match(/^Number \d+ \| Static generators /gm)!.length;
    expect(done).toBeGreaterThan(5);
    expect(text).toContain(`\n\nThere was no time for the last ${40 - done}, from Number ${done + 1} on. Send fewer at once.`);
    // Putting everything into words takes time as well.
    expect(now).toBeLessThan(29_000);
  });
});

describe("details on request", () => {
  const start = { grid: STREET, changes: SOLAR, overTime: { profiles: DAY } };

  test("everything about one moment, as if it was calculated alone", () => {
    const text = run({ ...start, show: ["12:00", "House 3"] });
    const [year, moment] = text.split("\n\nEverything at 12:00:\n");
    expect(about(year)).toBe(about(run(start)));
    const now = inLibrary(changeGrid(STREET, SOLAR).grid, { values: DAY, stepMinutes: 60 }).networkAt("12:00");
    expect(moment).toBe(about(run({ grid: now.toJSON(), show: ["House 3"] })));
    expect(moment).toContain('{"name":"Solar House 3","pMw":0.027,"bus":"House 3"');
  });

  test("one moment of every variant", () => {
    const text = run({ grid: STREET, variants: [{ name: "Solar", ...SOLAR }], overTime: { profiles: DAY }, show: ["12:00", "House 3"] });
    const [, moment] = text.split("\n\nEverything at 12:00:\n");
    expect(moment).toMatch(/^variant \| what is different \| voltage pu \| highest loading % \| losses MW\n0 \| nothing \| .*\nSolar \| /);
    expect(moment).toMatch(/\n\nvoltage pu \| .* \| House 3\n0 \| .* \| 0\.99\d+\nSolar \| .* \| 1\.01\d+\n/);
  });

  test("months, names and lists", () => {
    const year = { home: Array.from({ length: 8760 }, (_, hour) => DAY.home[hour % 24]) };
    const text = run({ grid: STREET, overTime: { profiles: year }, show: ["months", "House 3", "Trafo", "Home at House 3", "sources"] });
    expect(text.match(/\n(January|February|December), 0, /g)).toHaveLength(3);
    expect(text).toMatch(/\nHouse 3, 0\.\d+, 1 January 19:00, 0\.\d+, 1 January 01:00, 0, 0\n/);
    expect(text).toMatch(/\nTrafo, 0, \d/);
    expect(text).toContain("externalGrids in the grid, in the given order:\nname, bus\nNet, Grid");
    expect(text).toContain('"loads":[{"name":"Home at House 3"');
    expect(run({ ...start, show: ["Haus 3"] })).toContain('There is no month, bus, line or transformer named "Haus 3". Closest names: "House 3"');
  });

  test("a time that does not exist, a whole day, and a name that looks like a time", () => {
    expect(run({ ...start, show: ["25:00"] })).toContain('There are no values for "25:00". They go from 00:00 to 23:00.');
    expect(run({ ...start, show: ["2025-07-09"] })).toContain('2025-07-09 is a whole day. Add a time, such as "2025-07-09 12:00"');
    const grid = { ...STREET, buses: [...STREET.buses, { name: "Bus 12:00", vnKv: 0.4 }] };
    expect(run({ ...start, grid, show: ["Bus 12:00"] })).toContain("\nBus 12:00, no voltage");
  });

  test("the grid itself", () => {
    const text = run({ ...start, show: ["grid"] });
    expect(text).toContain('\n\nThe grid in the form of gridTables:\n{"frequencyHz":50,"buses":{"columns":["name","vnKv"]');
    expect(text).toContain('"sun"');
  });
});

describe("the built-in year", () => {
  const gridFile = fileURLToPath(new URL("../evals/files/village.json", import.meta.url));
  const loads = [{ name: "*", profile: "home", mwhPerYear: 3.5 }, { name: "Heat pump *", every: 2, profile: "heat pump", mwhPerYear: 4.5 }];
  const solar = (profile: string): GridChanges => ({ staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.01, profile }] });

  // The same as in pandapower with these values.
  test.each([
    ["solar", "20.75 hours, highest 118.8% on 2019-05-29 13:30", "1.0572 pu (0.4229 kV) at loadbus_3_16 on 2019-05-29 13:30"],
    ["solar south", "223.75 hours, highest 131.9% on 2019-05-05 13:00", "1.0632 pu (0.4253 kV) at loadbus_3_16 on 2019-05-05 13:00"],
  ])("answers a question about a village with %s on every roof", (profile, overloaded, highest) => {
    const text = run({ gridFile, changes: { loads, ...solar(profile) }, overTime: {} });
    expect(text).toContain(`: Transformer "trafo 1" (${overloaded}).\nVoltage: from 0.9846 pu`);
    expect(text).toContain(` on 2019-12-24 16:45 to ${highest}. Always within`);
    expect(text).toContain("Solved, no warnings.");
    expect(text.match(/^- The values of "(home|heat pump|solar|solar south)" are built in: .*Germany/gm)).toHaveLength(3);
  });

  test("warns if every home gets the power that its cable has", () => {
    const text = run({ gridFile, changes: { loads: [{ name: "*", profile: "home" }] }, overTime: {} });
    expect(text).toContain('- Load "load 0": with "home" and pMw 0.006, it uses 16.4 MWh a year. A usual one needs about 3.');
  });

  test("asks for another calculation if the homes in a file have their full power all year", () => {
    const end =
      "\n\nBefore you answer, calculate this again with the profile from the warning above, unless these loads really need the same " +
      "power day and night. Otherwise it is not like a real year, and the grid looks much weaker than it is.";
    const chargers = { name: "Charger *", every: 2, pMw: 0.0037, profile: "single car" };
    const overTime = { from: "2019-01-07", to: "2019-01-13" };
    const text = run({ gridFile, changes: { loads: [chargers] }, overTime });
    expect(text).toMatch(/\n- Loads without values draw 98\.\d% .* That makes 52\.6 MWh a year for each one at up to 1 kV, and a home needs about 3\./);
    expect(text.endsWith(end)).toBe(true);

    // What the warning says works with the gridId, and gives the same as sending everything at once.
    const homes = JSON.parse(/: loads (\[\{.*\}\])\.$/m.exec(text)![1]) as Array<{ name: string }>;
    const again = run({ gridId: idIn(text), changes: { loads: homes }, overTime });
    const { description } = tool.inputSchema.properties.overTime as { description: string };
    const first = JSON.parse(/loads (\[\{.*?\}\])/.exec(description)![1]) as object[];
    expect(first).toEqual([{ ...homes[0], name: "*" }]);
    expect(idIn(run({ gridFile, changes: { loads: [...first, chargers] }, overTime }))).toBe(idIn(again));
    expect(again).toContain("Solved, no warnings.");
    expect(again).not.toContain("Before you answer");

    const compared = run({ gridFile, changes: { loads: [chargers] }, variants: [{ lines: [{ name: "*", parallel: 2 }] }], overTime });
    expect(compared).toContain("That makes 52.6 MWh a year for each one at up to 1 kV");
    expect(compared.endsWith(end)).toBe(true);
    expect(run({ gridFile, changes: { loads: [...first, chargers] }, variants: [{}], overTime })).not.toContain("Before you answer");
  });

  test("warns if a single roof follows all of Germany", () => {
    const loads = STREET.loads!.map((load) => ({ ...load, mwhPerYear: 3 }));
    const grid = { ...STREET, loads, staticGenerators: [{ name: "Solar", bus: "House 3", pMw: 0.01, profile: "German solar" }] };
    const warning = 'Static generator "Solar": "German solar" is the mean of a whole country, so its peaks are too low for a single place.';
    expect(run({ grid, overTime: {} })).toContain(`\nSolved, but check this before you trust the numbers:\n- ${warning}`);
    const variants = [{ staticGenerators: [{ name: "Solar", profile: "solar south" }] }];
    expect(run({ grid, variants, overTime: {} })).toContain(`\nCheck this before you trust the numbers:\n- Variant 0: ${warning}`);
  });

  test("comes after the values of the user", () => {
    const grid = { ...STREET, staticGenerators: [{ name: "Solar", bus: "House 3", pMw: 0.01, profile: "solar south" }] };
    const text = run({ grid, overTime: { profiles: { home: DAY.home } } });
    expect(text).toContain("8760 hours from 2019-01-01 00:00 to 2019-12-31 23:45, in steps of 15 minutes.");
    // Three homes with 10 kW times a mean of 0.5.
    expect(text).toContain("Energy: loads 131.4 MWh (at most 0.03 MW, on 2019-01-01 19:00), static generators 11.52 MWh");
    expect(text).toContain('- The values of "solar south" are built in: ');
    expect(text).toContain('- The values of "home" are for a single day, so every day is the same.');
    expect(text).not.toContain('"home" are built in');
  });

  test("is named in the description, with all of its values", () => {
    const { description } = (tool.inputSchema.properties.overTime as { properties: { profiles: { description: string } } }).properties.profiles;
    const named = [...description.split("Built in")[1].matchAll(/"([^"]+)"/g)].map(([, name]) => name);
    const all = [...Object.keys(germany2019.values), ...Object.keys(germany2019.single!)];
    expect(named.sort()).toEqual(all.filter((name) => !["solar east", "solar west", "German offshore wind"].includes(name)).sort());
    expect(description).toContain('"solar south" (or east, west), and for the whole country "German load"');
    expect(description).toContain('"German onshore wind" (or offshore)');
  });
});

describe("mistakes in overTime", () => {
  test.each<[string, unknown, string]>([
    ["an unknown field", { profile: DAY }, "overTime has no profile. It can have profiles, from, to and limits."],
    ["text in place of values", { profiles: { home: "a lot" } }, 'overTime.profiles: "home" must be a list of numbers.'],
    ["text among values", { profiles: { home: [1, "x"] } }, 'overTime.profiles: "home" must be a list of numbers.'],
    ["no names", { profiles: [0.1, 0.2] }, "overTime.profiles must be the path of a CSV file, or the values of one day, such as "],
    ["seven values", { profiles: { home: [1, 2, 3, 4, 5, 6, 7] } }, '"home" has 7 values. Give those of one day, such as 24 for every hour.'],
    ["25 values", { profiles: { home: Array(25).fill(1) } }, '"home" has 25 values. Give those of one day, such as 24 for every hour.'],
    ["a number as a time", { profiles: DAY, from: 6 }, 'overTime.from must be a time, such as "2025-07-01".'],
    ["a time that does not exist", { profiles: DAY, from: "noon" }, "noon"],
    ["an unknown limit", { profiles: DAY, limits: { loading: 80 } }, 'limits: "loading" is not a field here. Did you mean "loadingPercent"?'],
    ["a list", [DAY], "overTime must be an object such as "],
  ])("%s", (_case, overTime, message) => {
    expect(refusal({ grid: STREET, overTime })).toContain(message);
  });

  test("outages belong to one moment", () => {
    expect(refusal({ grid: STREET, outages: ["lines"], overTime: { profiles: DAY } })).toBe(
      "Outages are only calculated for one moment, so send them without overTime. " +
        "For equipment that is out all the time, send a variant that sets its inService to false.",
    );
  });

  test("the grid is kept, so that only the corrections have to be sent", () => {
    const message = refusal({ grid: STREET, changes: { loads: [{ name: "*", profile: "Hom" }] }, overTime: { profiles: { Home: DAY.home } } });
    expect(message).toContain('Load "Home at House 1": there are no values named "Hom". There are values for "Home", "single car", "home", "heat pump", ');
    expect(message).toContain("Send its gridId with overTime, and only the corrections as changes.");
    const changes = { loads: [{ name: "*", profile: "Home" }] };
    expect(run({ gridId: idIn(message), changes, overTime: { profiles: { Home: DAY.home } } })).toContain("Solved, no warnings.");
  });

  test("a gridId does not keep the values from a file", () => {
    const hint = "If the values are in a file, every call needs it in overTime.profiles.";
    const grid = { ...STREET, loads: STREET.loads!.map((load) => ({ ...load, profile: "Shop (kW)" })) };
    const profiles = save("shop.csv", ["Time,Shop (kW)", ...DAY.home.map((share, hour) => `2025-07-09 ${String(hour).padStart(2, "0")}:00,${20 * share}`)].join("\n"));
    const gridId = idIn(run({ grid, overTime: { profiles } }));
    const message = refusal({ gridId, overTime: {} });
    expect(message).toContain('Load "Home at House 1": there are no values named "Shop (kW)".');
    expect(message.endsWith(`Send its gridId with overTime, and only the corrections as changes. ${hint}`)).toBe(true);
    expect(refusal({ gridId, overTime: {}, variants: [{ lines: [{ name: "*", parallel: 2 }] }] }).endsWith(`\n${hint}`)).toBe(true);
    // Whoever sends it has another problem.
    expect(refusal({ gridId, changes: { loads: [{ name: "*", profile: "Shops" }] }, overTime: { profiles } })).not.toContain(hint);
  });
});
