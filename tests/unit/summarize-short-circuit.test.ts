import { describe, expect, test } from "vitest";
import {
  type LineId, type LineInput, Network, NetworkError, runShortCircuit, type ShortCircuitOptions, type ShortCircuitSummaryOptions,
  summarizeShortCircuit, type Switchgear,
} from "../../src/index.ts";

/**
 * A station with 500 MVA at 20 kV and R/X 0.1, and a village with 0.4 kV behind a cable and a transformer.
 *
 * By hand, the station has Ik'' = 500 / (root of 3 * 20) = 14.43 kA. kappa is 1.02 + 0.98 * exp(-0.3) = 1.746, so the peak
 * is 1.746 * root of 2 * 14.43 = 35.64 kA. m is 0.0341 for 1 s and 0.0114 for 3 s, so Ith is 14.68 or 14.52 kA. The village
 * has 6.01 + j 24.2 milliohm, with K_T = 1.0097. So Ik'' is 1.1 * 0.4 / (root of 3 * 0.02489) = 10.21 kA, kappa is 1.485, and
 * the peak 21.43 kA.
 */
function village(line: Partial<LineInput> = {}): Network {
  const network = new Network();
  for (const [name, vnKv] of [["Station", 20], ["Mill", 20], ["Village", 0.4]] as const) network.addBus({ name, vnKv });
  network.addExternalGrid({ name: "Grid", bus: "Station", sScMaxMva: 500, sScMinMva: 300, rxMax: 0.1 });
  network.addLine({
    name: "Cable", fromBus: "Station", toBus: "Mill", lengthKm: 5, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250, ...line,
  });
  network.addTransformer({
    name: "T", hvBus: "Mill", lvBus: "Village", snMva: 0.4, vnHvKv: 20, vnLvKv: 0.4, vkPercent: 6, vkrPercent: 1.4,
  });
  return network;
}
const summaryOf = (options?: ShortCircuitSummaryOptions, calculation?: ShortCircuitOptions, network = village()): string =>
  summarizeShortCircuit(network, runShortCircuit(network, calculation), options);
const checked = (switchgear: Switchgear[], calculation?: ShortCircuitOptions): string[] =>
  summaryOf({ switchgear }, calculation).split("\n").filter((line) => /^- .* kA/.test(line)).map((line) => line.slice(2));

describe("a summary of short circuits", () => {
  test("starts with the highest current at each voltage, and lists all buses", () => {
    expect(summaryOf()).toBe(`The highest short-circuit currents after IEC 60909, for faults between three phases. No warnings.
Faults to earth are not included. Next to a transformer or grid with an earthed neutral point, they can have higher currents.

20 kV, 2 buses: from 7.376 kA at Mill to 14.43 kA at Station, with a peak of up to 35.64 kA at Station.
0.4 kV: 10.21 kA at Village, with a peak of 21.43 kA.

bus, voltage kV, Ik'' kA, peak ip kA, Ith for 1 s kA, Sk'' MVA
Station, 20, 14.43, 35.64, 14.68, 500
Village, 0.4, 10.21, 21.43, 10.28, 7.071
Mill, 20, 7.376, 12.32, 7.398, 255.5`);
  });

  test("starts with the lowest current if that was asked for, and says what was assumed", () => {
    const text = summaryOf({}, { case: "min", tkS: 0.5 });
    expect(text.split("\n").slice(0, 4)).toEqual([
      "The lowest short-circuit currents after IEC 60909, for faults between two phases. No warnings.",
      "Faults to earth are not included. They can have lower currents, so this does not say whether the fuses in a low-voltage grid trip.",
      "",
      expect.stringMatching(/^20 kV, 2 buses: from \S+ kA at Mill to 7\.5 kA at Station\.$/),
    ]);
    expect(text).toContain(`
Assumed, because the grid does not say it:
- 80 as endtempDegree, the temperature of the conductor at the end of the fault, for Line "Cable".

bus, voltage kV, Ik'' kA, peak ip kA, Ith for 0.5 s kA
Mill, 20, `);
  });

  test("counts the open ends of lines for the lowest current, but not for the highest one", () => {
    const network = village();
    const line = { fromBus: "Mill", toBus: "Station", lengthKm: 9, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 };
    network.addLine({ name: "Way back", ...line });
    network.addLine(line);
    network.addSwitch({ bus: "Station", line: "Way back", closed: false });
    const before = summaryOf({}, {}, network);
    network.addSwitch({ bus: "Station", line: network.lines.get(2 as LineId).id, closed: false });

    const text = summaryOf({ show: ["Way back"] }, { case: "min" }, network);
    expect(text).toMatch(/\n20 kV, 2 buses and 2 open line ends: from (\S+) kA at the open end of Line "Way back" at Station to 7\.5 kA at Station\.\n/);
    expect(text).toMatch(/\nopen end of Line "Way back" at Station, 20, .*\nopen end of Line 2 \(Mill to Station\) at Station, 20, /);
    expect(text).not.toContain("There is no bus");
    expect(summaryOf({ show: ["Cable"] }, { case: "min" }, network)).toMatch(/There is no bus named "Cable"\.(?!.*Way back)/);
    expect(before).toContain("\n20 kV, 2 buses: ");
    expect(before).not.toContain("open");
  });

  test("says so if the current is the same at all buses with a voltage", () => {
    const network = village();
    network.addBus({ name: "Busbar 2", vnKv: 20 });
    network.addSwitch({ bus: "Station", toBus: "Busbar 2" });
    network.addSwitch({ name: "Mill switch", bus: "Mill", line: "Cable", closed: false });
    expect(summaryOf({}, {}, network)).toContain(
      "\n20 kV, 2 buses: 14.43 kA at each, with a peak of up to 35.64 kA at Station.\nNothing feeds a fault at Mill and Village.\n",
    );
  });

  test("leaves out the lowest voltages if there are many", () => {
    const network = village();
    const add = (vnKv: number): void => {
      network.addBus({ name: `${vnKv} kV`, vnKv });
      network.addExternalGrid({ bus: `${vnKv} kV`, sScMaxMva: 1000 });
    };
    for (let vnKv = 30; vnKv <= 40; vnKv++) add(vnKv);
    expect(summaryOf({}, {}, network)).toMatch(/\n30 kV: .*\n20 kV, 2 buses: .*\nThe lowest voltage is left out here\.\n\n/);
    add(41);
    expect(summaryOf({}, {}, network)).toMatch(/\n30 kV: .*\nThe 2 lowest voltages are left out here\.\n\n/);
  });

  test("puts warnings first", () => {
    expect(summaryOf({}, {}, village({ rOhmPerKm: 40 }))).toMatch(
      /for faults between three phases\. Check this before you trust the numbers:\n- Line "Cable": rOhmPerKm is 40.*\nFaults to earth/,
    );
  });

  test("names buses that nothing feeds", () => {
    const network = village();
    network.addBus({ name: "Island", vnKv: 20 });
    expect(summaryOf({}, {}, network)).toContain("35.64 kA at Station.\n0.4 kV: 10.21 kA at Village, with a peak of 21.43 kA.\nNothing feeds a fault at Island.\n");
  });

  test("stops after 30 or 100 buses, but adds those that were asked for", () => {
    const network = village();
    for (let i = 0; i < 150; i++) {
      network.addBus({ name: `Farm ${i}`, vnKv: 20 });
      network.addLine({ fromBus: "Station", toBus: `Farm ${i}`, lengthKm: 1 + i / 10, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 });
    }
    const rows = (text: string): string[] => text.slice(text.indexOf("\nbus, ") + 1).split("\n").slice(1);
    const short = summaryOf({ show: ["Farm 149", "Farm 0", "Farn 3"] }, {}, network);
    expect(short).toContain('The 30 of 153 buses with the highest currents. Ask for others by name, or for "buses" to get more of them.\n');
    expect(rows(short).slice(0, 3).map((row) => row.split(",")[0])).toEqual(["Station", "Farm 0", "Farm 1"]);
    expect(rows(short).slice(30)).toEqual([
      expect.stringMatching(/^Farm 149, 20, /), "", 'There is no bus named "Farn 3". Closest names: "Farm 3", "Farm 0", "Farm 1".',
    ]);
    const long = summaryOf({ show: ["buses"] }, {}, network);
    expect(long).toContain("The 100 of 153 buses with the highest currents. Ask for others by name.\n");
    expect(rows(long)).toHaveLength(100);
  });
});

describe("switchgear", () => {
  test("has to take the current, its heat and its first peak", () => {
    // The highest share: 14.68 of 16 kA is 91.7%, and 35.64 of 40 kA is 89.1%.
    expect(checked([{ vnKv: 20, ikKa: 16, tkS: 1, ipKa: 40 }])).toEqual([
      "20 kV, 16 kA for 1 s and a peak of 40 kA: enough at both buses. The highest is Station (Ik'' 14.43, Ith 14.68, ip 35.64 kA), 91.7% of what it can take.",
    ]);
    // 14.43 kA is below 14.5, but it heats as much as 14.68 kA.
    expect(checked([{ vnKv: 20, ikKa: 14.5, tkS: 1, ipKa: 40 }])).toEqual([
      "20 kV, 14.5 kA for 1 s and a peak of 40 kA: NOT enough at 1 of 2 buses: Station (Ik'' 14.43, Ith 14.68, ip 35.64 kA). The other one reaches 51% of what it can take.",
    ]);
    expect(checked([{ bus: "Station", ikKa: 16, tkS: 1, ipKa: 31.5 }])).toEqual([
      "Station, 16 kA for 1 s and a peak of 31.5 kA: NOT enough for Station (Ik'' 14.43, Ith 14.68, ip 35.64 kA).",
    ]);
  });

  test("can carry less in a fault that lasts longer, but not more in a shorter one", () => {
    // The heat stays the same if 16 kA for 1 s become 16 / root of 3 = 9.238 kA for 3 s.
    expect(checked([{ bus: "Station", ikKa: 16, tkS: 1, ipKa: 40 }], { tkS: 3 })).toEqual([
      "Station, 16 kA for 1 s, so 9.238 kA for 3 s and a peak of 40 kA: NOT enough for Station (Ik'' 14.43, Ith 14.52, ip 35.64 kA).",
    ]);
    expect(checked([{ bus: "Station", ikKa: 16, tkS: 3, ipKa: 40 }], { tkS: 3 })[0]).toContain("enough for Station");
    expect(checked([{ bus: "Station", ikKa: 14, tkS: 3, ipKa: 40 }], { tkS: 1 })[0]).toContain("NOT enough for Station");
  });

  test("without a place is checked at each voltage, except where there is another one", () => {
    const places = (switchgear: Switchgear[]): string[] => checked(switchgear).map((line) => line.replace(/(enough[^.(]*)[^]*/, "$1").trim());
    expect(places([{ ikKa: 12, tkS: 1, ipKa: 30 }])).toEqual([
      "20 kV, 12 kA for 1 s and a peak of 30 kA: NOT enough at 1 of 2 buses: Station",
      "0.4 kV, 12 kA for 1 s and a peak of 30 kA: enough for Village",
    ]);
    expect(places([{ ikKa: 12, tkS: 1, ipKa: 30 }, { vnKv: 20, ikKa: 9, tkS: 1, ipKa: 20 }, { bus: "Station", ikKa: 25, tkS: 1, ipKa: 63 }])).toEqual([
      "0.4 kV, 12 kA for 1 s and a peak of 30 kA: enough for Village",
      "20 kV, 9 kA for 1 s and a peak of 20 kA: enough for Mill",
      "Station, 25 kA for 1 s and a peak of 63 kA: enough for Station",
    ]);
  });

  test("with a missing rating is not checked for that, and says so", () => {
    expect(checked([{ vnKv: 0.4, ikKa: 15 }, { vnKv: 20, ipKa: 40 }])).toEqual([
      "0.4 kV, 15 kA for 1 s (assumed): enough for Village (Ik'' 10.21, Ith 10.28 kA), 68.5% of what it can take. Not checked, because it is not given: the peak that it can take (ipKa).",
      "20 kV, a peak of 40 kA: enough at both buses. The highest is Station (ip 35.64 kA), 89.1% of what it can take. Not checked, because it is not given: the current that it can carry and switch off (ikKa).",
    ]);
  });

  test("names the worst ten buses", () => {
    const network = village();
    for (let i = 0; i < 12; i++) {
      network.addBus({ name: `Farm ${i}`, vnKv: 20 });
      network.addLine({ fromBus: "Station", toBus: `Farm ${i}`, lengthKm: 1 + i / 10, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 });
    }
    const text = summaryOf({ switchgear: [{ vnKv: 20, ikKa: 7 }] }, {}, network);
    const [line] = /^- 20 kV, .*$/m.exec(text)!;
    expect(line).toContain(": NOT enough at 14 of 14 buses: Station (Ik'' 14.43, Ith 14.68 kA), Farm 0 (");
    expect(line).toMatch(/\bFarm 7 \([^)]*\) and 5 more\. Not checked/);
  });

  test("where nothing feeds a fault can take that", () => {
    const network = village();
    network.addBus({ name: "Island", vnKv: 10 });
    expect(summaryOf({ switchgear: [{ vnKv: 10, ikKa: 16, ipKa: 40 }] }, {}, network)).toContain(
      "- 10 kV, 16 kA for 1 s (assumed) and a peak of 40 kA: enough, because nothing feeds a fault there.",
    );
  });

  test.each<[string, object, string]>([
    ["another voltage", { vnKv: 24, ikKa: 16 }, "no bus has a vnKv of 24. This grid has 20 and 0.4 kV."],
    ["an unknown bus", { bus: "Mil", ikKa: 16 }, 'bus must be an existing bus, got "Mil". Closest names: "Mill", "Village", "Station".'],
    ["no rating", { vnKv: 20, tkS: 1 }, "ikKa or ipKa is missing, the current in kA that it can take."],
    ["unknown fields", { ikKa: 16, iscKa: 16 }, '"iscKa" is not a field here. The fields are vnKv, bus, ikKa, tkS and ipKa.'],
    ["text for a number", { ikKa: "16 kA" }, 'ikKa must be greater than 0, got "16 kA".'],
  ])("with %s is refused", (_case, switchgear, message) => {
    expect(() => summaryOf({ switchgear: [{ ikKa: 16 }, switchgear] })).toThrow(new NetworkError(`switchgear[1]: ${message}`));
  });

  test("does not go with lower currents", () => {
    for (const options of [{ case: "min" }, { fault: "2ph" }] as const) {
      expect(() => summaryOf({ switchgear: [{ ikKa: 16 }] }, options)).toThrow(
        new NetworkError('switchgear has to take the highest currents, so it only goes with case "max" and fault "3ph".'),
      );
    }
  });
});
