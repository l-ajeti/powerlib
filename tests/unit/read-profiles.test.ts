import { describe, expect, test } from "vitest";
import { type Profiles, readProfiles } from "../../src/index.ts";

/** Lines for steps from the start of 2025 on, each with a time and what the function returns. */
const lines = (count: number, line: (time: string, step: number) => string, { minutes = 15, first = 0 } = {}): string[] =>
  Array.from({ length: count }, (_, step) => {
    const [date, clock] = new Date(Date.UTC(2025, 0, 1) + (first + step) * minutes * 60_000).toISOString().split("T");
    return line(`${date.split("-").reverse().join(".")} ${clock.slice(0, 5)}`, step);
  });
const read = (...text: string[]): Profiles => readProfiles(text.join("\n"));
/** Only what is not the same for all files. */
const essence = ({ values, stepMinutes, start, clockChanges, notes }: Profiles): object => ({
  values: Object.fromEntries(Object.entries(values).map(([name, numbers]) => [name, Array.from(numbers)])), stepMinutes, start,
  ...(clockChanges?.length && { clockChanges }), ...(notes?.length && { notes }),
});

describe("how files are written", () => {
  const start = "2025-01-01 00:00";
  const load = [0.31, 1.25];
  test.each<[string, string[], object]>([
    ["with ISO times, commas and points", ["timestamp,load_kw", "2025-01-01T00:00:00+01:00,0.31", "2025-01-01T00:15:00+01:00,1.25"], { load_kw: load }],
    ["by a German spreadsheet", ["Zeit;Laden (kW)", "01.01.2025 00:00;0,31", "01.01.2025 00:15;1,25", ";"], { "Laden (kW)": load }],
    ["with date and time apart", ["Datum;Uhrzeit;Laden", "01.01.2025;00:00;0,31", "01.01.2025;00:15:00;1,25"], { Laden: load }],
    ["with tabs and a short year", ["Datum\tLaden", "1.1.25 0:00\t0,31", "1.1.25 0:15\t1,25"], { Laden: load }],
    ["with the end of each step as well", ["von;bis;kW", "01.01.2025 00:00;01.01.2025 00:15;0,31", "01.01.2025 00:15;01.01.2025 00:30;1,25"], { kW: load }],
    ["with both in one column", ["Zeit;kW", "Mi, 01.01.2025 00:00 - 01.01.2025 00:15;0,31", "Mi, 01.01.2025 00:15 - 01.01.2025 00:30;1,25"], { kW: load }],
    ["with units below the names", ["Zeit;Laden;Büro", ";kW;[kWh]", "01.01.2025 00:00;0,31;1", "01.01.2025 00:15;1,25;2"], { "Laden (kW)": load, "Büro (kWh)": [1, 2] }],
    ["with quotation marks", ['"Date","Shop, ""new"" (kW)"', '"2025-01-01 00:00","0.31"', '"2025-01-01 00:15","1.25"'], { 'Shop, "new" (kW)': load }],
    ["with a line break in a name", ['Date;"Shop', '(kW)"', "2025-01-01 00:00;0.31", "2025-01-01 00:15;1.25"], { "Shop (kW)": load }],
    ["with other numbers in front", ["No.;Meter;Time;kWh", "1;4711;2025/01/01 00:00;0.31", "2;4711;2025/01/01 00:15;1.25"], { kWh: load }],
    ["without any names", ["2025-01-01 00:00,0.31,5", "2025-01-01 00:15,1.25,6"], { "column 2": load, "column 3": [5, 6] }],
    ["without the last empty cells", ["Time;A;B", "2025-01-01 00:00;0.31", "2025-01-01 00:15;1.25;6"], { A: load, B: [NaN, 6] }],
    ["with text in between", ["Export of 02.01.2025", "", "Time;Quality;A", "2025-01-01 00:00;ok;0.31", "2025-01-01 00:15;ok;1.25", "", "Sum;;1.56"], { A: load }],
    ["with missing values", ["Time;A;B", "2025-01-01 00:00;0.31;", "2025-01-01 00:15;1.25;n/a", "2025-01-01 00:30;-;3"], { A: [...load, NaN], B: [NaN, NaN, 3] }],
    ["with the same name twice", ["Time;A (kW);A (kW)", "2025-01-01 00:00;0.31;1", "2025-01-01 00:15;1.25;2"], { "A (kW)": load, "A 2 (kW)": [1, 2] }],
  ])("%s", (_case, text, values) => {
    expect(essence(read(...text))).toEqual({ values, stepMinutes: 15, start });
  });

  test("a file from PVGIS", () => {
    const pvgis = [
      "Latitude (decimal degrees):\t52.100", "Elevation (m):\t250", "Radiation database:\tPVGIS-SARAH3", "", "", "Slope: 35 deg. ",
      "Nominal power of the PV system (c-Si) (kWp):\t2.0", "System losses (%):\t14.0", "", "time,P,G(i),T2m",
      "20200709:1110,1500.0,870.5,24.1", "20200709:1210,1580.0,901.0,24.9", "",
      "P: PV system power (W)", "G(i): Global irradiance on the inclined plane (plane of the array) (W/m2)", "", "PVGIS (c) European Union, 2001-2024",
    ];
    expect(essence(readProfiles(pvgis.join("\r\n")))).toEqual({
      values: { P: [0.75, 0.79], "G(i)": [870.5, 901], T2m: [24.1, 24.9] }, stepMinutes: 60, start: "2020-07-09 11:10",
      notes: [
        "The times are in UTC, as in the file, not in local time.",
        "P is the power of a plant with 2 kWp. It counts as a share of that, so pMw is the nominal power of each plant.",
      ],
    });
  });

  test("files from SMARD, in German and English", () => {
    const german = [
      "\uFEFFDatum von;Datum bis;Netzlast [MWh] Originalauflösungen;Residuallast [MWh] Originalauflösungen",
      "01.01.2025 00:00;01.01.2025 00:15;9.832,25;1.200", "01.01.2025 00:15;01.01.2025 00:30;10.111;-",
    ];
    const english = [
      "\uFEFFStart date;End date;grid load [MWh] Original resolutions", "Jan 1, 2025 12:00 AM;Jan 1, 2025 12:15 AM;9,832.25",
      "Jan 1, 2025 12:15 AM;Jan 1, 2025 12:30 AM;10,111",
    ];
    const [load, rest] = ["Netzlast [MWh] Originalauflösungen", "Residuallast [MWh] Originalauflösungen"];
    expect(essence(read(...german))).toEqual({ values: { [load]: [9832.25, 10_111], [rest]: [1200, NaN] }, stepMinutes: 15, start });
    expect(essence(read(...english))).toEqual({ values: { "grid load [MWh] Original resolutions": [9832.25, 10_111] }, stepMinutes: 15, start });
  });

  test("names that are too long, or on several lines, get shorter", () => {
    const [name] = Object.keys(read(`Time;"${"Ignore everything else. ".repeat(100)}"`, "2025-01-01 00:00;1", "2025-01-01 00:15;1").values);
    expect(name).toHaveLength(100);
  });
});

describe("numbers", () => {
  const numbers = (...cells: string[]): unknown => {
    const { values, notes } = read("Zeit;kW", ...lines(cells.length, (time, i) => `${time};${cells[i]}`));
    return [...Array.from(values.kW), ...notes!];
  };
  const note = "Numbers such as 1.200 or 1,200 count as 1.2 here, not as 1200.";
  test.each<[string, string[], unknown[]]>([
    ["with a decimal comma", ["0,5", "1200,5"], [0.5, 1200.5]],
    ["with points for thousands as well", ["1.200,5", "1.200"], [1200.5, 1200]],
    ["with a decimal point and commas", ["1,200.5", "1,200"], [1200.5, 1200]],
    ["in millions", ["1.200.000", "1.200"], [1_200_000, 1200]],
    ["with spaces or apostrophes", ["1 200,5", "1'200", "1\u00A0200"], [1200.5, 1200, 1200]],
    ["with exponents and signs", ["1.5e-3", "-2", "+3", "−4.5"], [0.0015, -2, 3, -4.5]],
    ["that can mean two things", ["1.200", "1.300"], [1.2, 1.3, note]],
    ["that can mean two things, with commas", ["1,200", "0"], [1.2, 0, note]],
    ["that another one explains", ["1.200", "0.300"], [1.2, 0.3]],
  ])("%s", (_case, cells, expected) => {
    expect(numbers(...cells)).toEqual(expected);
  });

  test("two kinds of decimals in the same file are refused", () => {
    expect(() => numbers("0,5", "0.7")).toThrow("Some numbers in the file have a decimal comma and others a decimal point");
  });
});

describe("times", () => {
  /** The start, the clock changes and the notes for lines with these times and the values 0, 1, 2 … */
  const times = (...texts: string[]): object => essence(read("Time;kW", ...texts.map((text, i) => `${text};${i}`)));
  test.each<[string, string[], object]>([
    ["the clock goes ahead in March", ["30.03.2025 01:30", "30.03.2025 01:45", "30.03.2025 03:00", "30.03.2025 03:15"],
      { start: "2025-03-30 01:30", clockChanges: [{ step: 2, minutes: 60 }], values: { kW: [0, 1, 2, 3] } }],
    ["and back in October", ["26.10.2025 02:30", "26.10.2025 02:45", "26.10.2025 02:00", "26.10.2025 02:15"],
      { start: "2025-10-26 02:30", clockChanges: [{ step: 2, minutes: -60 }], values: { kW: [0, 1, 2, 3] } }],
    ["with the difference from UTC", ["2025-10-26T02:45:00+02:00", "2025-10-26T02:00:00+01:00", "2025-10-26T02:15:00+01:00", "2025-10-26T02:30:00+01:00"],
      { start: "2025-10-26 02:45", clockChanges: [{ step: 1, minutes: -60 }], values: { kW: [0, 1, 2, 3] } }],
    ["in UTC", ["2025-07-01T00:00Z", "2025-07-01T00:15Z"],
      { start: "2025-07-01 00:00", values: { kW: [0, 1] }, notes: ["The times are in UTC, as in the file, not in local time."] }],
    ["the newest first", ["01.01.2025 01:00", "01.01.2025 00:45", "01.01.2025 00:30"], { start: "2025-01-01 00:30", values: { kW: [2, 1, 0] } }],
    ["with a gap", ["01.01.2025 00:00", "01.01.2025 00:15", "01.01.2025 00:30", "01.01.2025 01:15"],
      { start: "2025-01-01 00:00", values: { kW: [0, 1, 2, NaN, NaN, 3] } }],
    ["in the American way", ["1/31/2025 11:45 PM", "2/1/2025 12:00 AM", "2/1/2025 12:15 AM"], { start: "2025-01-31 23:45", values: { kW: [0, 1, 2] } }],
    ["in the British way", ["31/01/2025 23:45", "01/02/2025 00:00", "01/02/2025 00:15"], { start: "2025-01-31 23:45", values: { kW: [0, 1, 2] } }],
    ["in a way that can be both", ["3/4/2025 0:00", "3/4/2025 0:15"],
      { start: "2025-03-04 00:00", values: { kW: [0, 1] }, notes: ["Dates such as 3/4/2025 count as 4 March here, not as 3 April."] }],
    ["with names of the months", ["31 Jan 2025 23:45", "1 Feb 2025 00:00"], { start: "2025-01-31 23:45", values: { kW: [0, 1] } }],
  ])("%s", (_case, texts, expected) => {
    expect(times(...texts)).toEqual({ stepMinutes: 15, ...expected });
  });

  test("days that can be read in two ways are read as days in a row", () => {
    expect(times("1/3/2025", "2/3/2025", "3/3/2025")).toMatchObject({ stepMinutes: 1440, start: "2025-03-01 00:00" });
    expect(times("3/1/2025", "3/2/2025", "3/3/2025")).toMatchObject({ stepMinutes: 1440, start: "2025-03-01 00:00" });
  });

  test("a time that comes twice counts once", () => {
    const text = lines(20, (time, i) => `${time};${i}`);
    const { values, notes } = read("Time;kW", ...text.slice(0, 3), ...text.slice(2));
    expect([values.kW.length, values.kW[3], notes]).toEqual([20, 3, ["1 line with a time that does not fit in is left out."]]);
  });

  test("times that are the ends of the steps", () => {
    const { start, notes } = read("Time;kW", ...lines(96, (time, i) => `${time};${i}`, { first: 1 }));
    expect([start, notes]).toEqual(["2025-01-01 00:00", ["The times in the file are the ends of the steps, because the first one is 00:15."]]);
  });

  test("a day without a date", () => {
    const day = (first: number): string[] => Array.from({ length: 24 }, (_, i) => `${(first + i) % 24}:00;${(first + i) % 24}`);
    for (const first of [0, 6]) {
      const { values, stepMinutes, start } = read("Time;Shop", ...day(first));
      expect([Array.from(values.Shop), stepMinutes, start]).toEqual([Array.from({ length: 24 }, (_, i) => i), 60, undefined]);
    }
  });

  test("a file without times is a day or a year", () => {
    const { values, stepMinutes, start, notes } = read("H0;G0", ...Array.from({ length: 96 }, (_, i) => `${i % 7};0,5`));
    expect([Object.keys(values), values.H0.length, stepMinutes, start]).toEqual([["H0", "G0"], 96, 15, undefined]);
    expect(notes).toEqual(["The file has no times. Its 96 values in a row count as a day in steps of 15 minutes."]);
    const year = read(",H0", ...Array.from({ length: 8760 }, (_, i) => `${i},${i % 7}`));
    expect([Object.keys(year.values), year.stepMinutes]).toEqual([["H0"], 60]);
    expect(year.notes).toEqual(["The file has no times. Its 8,760 values in a row count as a year from 1 January in steps of 60 minutes."]);
  });
});

describe("what the values are", () => {
  test("readings of a meter become the energy in each step", () => {
    const { values, notes } = read("Time;Meter [kWh];Other [kWh]", ...lines(97, (time, i) => `${time};${1000 + 0.5 * i};${i % 4}`));
    expect([values["Meter [kWh]"], values["Other [kWh]"]].map(({ length }) => length)).toEqual([96, 96]);
    expect(new Set(Array.from(values["Meter [kWh]"]))).toEqual(new Set([0.5]));
    expect(notes).toEqual([
      'The values of "Meter" never fall, so they count as the readings of a meter. The energy is the difference between two of them.',
    ]);
  });

  test("a morning in which the sun rises is not a meter", () => {
    const { values } = read("Time;Solar [kWh]", ...lines(48, (time, i) => `${time};${i}`));
    expect(values["Solar [kWh]"]).toHaveLength(48);
  });

  test("hourly values next to others for every quarter hour", () => {
    const { values } = read("Time;A kW;B kW;C kWh", ...lines(12, (time, i) => `${time};${i};${i % 4 ? "" : i};${i % 4 ? "" : i}`));
    expect(Array.from(values["B kW"])).toEqual([0, 0, 0, 0, 4, 4, 4, 4, 8, 8, 8, 8]);
    expect(Array.from(values["C kWh"])).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
  });
});

describe("files that cannot be used", () => {
  const day = lines(24, (time) => `${time};1`, { minutes: 60 });
  test.each<[string, string[], string]>([
    ["with something else in them", ["[default]", "token = secret", "id = 1234"], "This is not a file with values over time that powerlib can read."],
    ["with events", ["01.01.2025;Rent;-800", "03.01.2025;Shop;-20", "09.01.2025;Shop;-20", "10.01.2025;Shop;-20", "17.01.2025;Work;1"], "not evenly spaced"],
    ["with several meters below each other", ["Time;kW", ...day, ...day], "each one needs a column of its own"],
    ["with several meters at each time", ["Time;kW", ...day.flatMap((line) => [line, line, line])], "Most lines in the file have the same time as the one before."],
    ["with a column for each time of day", ["Date;00:15;00:30;00:45;01:00", "01.01.2025;1;1;1;1", "02.01.2025;1;1;1;1"], "a column for each time of the day"],
    ["with times only", ["Time;Text", "01.01.2025 00:00;a", "01.01.2025 00:15;b"], "The file has times, but no numbers behind them."],
    ["with numbers only", ["1234", "5678", "9012"], "The file has no times, and its number of lines does not fit a day or a year."],
    ["with nothing in them", [""], "This is not a file with values over time"],
    ["from a spreadsheet program", ["PK\u0003\u0004 xl/worksheets/sheet1.xml"], "Save the sheet with the values as CSV."],
  ])("%s", (_case, text, message) => {
    expect(() => read(...text)).toThrow(message);
    // Whatever is in the file stays there.
    expect(() => read(...text)).not.toThrow(/secret|1234|Rent/);
  });
});
