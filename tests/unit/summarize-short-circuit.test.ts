import { describe, expect, test } from "vitest";
import {
  type ExternalGridInput, type Fault, type LineId, type LineInput, Network, NetworkError, runShortCircuit,
  type ShortCircuitOptions, type ShortCircuitSummaryOptions, summarizeShortCircuit, type Switchgear, type TransformerInput,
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

    const text = summaryOf({}, { case: "min" }, network);
    expect(text).toMatch(/\n20 kV, 2 buses and 2 open line ends: from (\S+) kA at the open end of Line "Way back" at Station to 7\.5 kA at Station\.\n/);
    expect(text).toMatch(/\nopen end of Line "Way back" at Station, 20, .*\nopen end of Line 2 \(Mill to Station\) at Station, 20, /);
    expect(summaryOf({ show: ["Way back"] }, { case: "min" }, network)).toMatch(
      /\nbus, voltage kV, .*\nopen end of Line "Way back" at Station, 20, [^\n]*$/,
    );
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

  test("stops after 30 or 100 buses, or only lists those that were asked for", () => {
    const network = village();
    for (let i = 0; i < 150; i++) {
      network.addBus({ name: `Farm ${i}`, vnKv: 20 });
      network.addLine({ fromBus: "Station", toBus: `Farm ${i}`, lengthKm: 1 + i / 10, rOhmPerKm: 0.16, xOhmPerKm: 0.12, cNfPerKm: 250 });
    }
    const rows = (text: string): string[] => text.slice(text.indexOf("\nbus, ") + 1).split("\n").slice(1);
    const short = summaryOf({}, {}, network);
    expect(short).toContain('The 30 of 153 buses with the highest currents. Ask for others by name, or for "buses" to get more of them.\n');
    expect(rows(short)).toHaveLength(30);
    expect(rows(short).slice(0, 3).map((row) => row.split(",")[0])).toEqual(["Station", "Farm 0", "Farm 1"]);
    const long = summaryOf({ show: ["buses"] }, {}, network);
    expect(long).toContain("The 100 of 153 buses with the highest currents. Ask for others by name.\n");
    expect(rows(long)).toHaveLength(100);

    const missing = 'There is no bus named "Farn 3". Closest names: "Farm 3", "Farm 0", "Farm 1".';
    const asked = summaryOf({ show: ["Farm 149", "Farm 0", "Farn 3"] }, {}, network);
    expect(rows(asked)).toEqual([expect.stringMatching(/^Farm 0, 20, /), expect.stringMatching(/^Farm 149, 20, /), "", missing]);
    expect(asked).not.toContain("Ask for others");
    // The lines above the table are still about the whole grid.
    expect(asked).toContain("\n20 kV, 152 buses: from 3.316 kA at Farm 149 to 14.43 kA at Station, ");
    expect(rows(summaryOf({ show: ["Farn 3"] }, {}, network))).toEqual([...rows(short), "", missing]);
    const both = rows(summaryOf({ show: ["Farm 149", "buses", "Farm 0"] }, {}, network));
    expect(both).toEqual([...rows(long), expect.stringMatching(/^Farm 149, /)]);
  });
});

describe("several kinds of fault side by side", () => {
  /** The village with a transformer whose star point is earthed. At 20 kV, only the cable leads to earth. */
  const EARTHED = { vectorGroup: "Dyn5" };
  function earthed(transformer: Partial<TransformerInput> = EARTHED, grid: Partial<ExternalGridInput> = { ik1MaxKa: 0 }): Network {
    const network = village();
    network.transformers.update("T", transformer);
    network.externalGrids.update("Grid", grid);
    return network;
  }
  const sideBySide = (network: Network, faults: Fault[], options?: ShortCircuitSummaryOptions, which: "max" | "min" = "max"): string =>
    summarizeShortCircuit(network, faults.map((fault) => runShortCircuit(network, { fault, case: which })), options);

  test("each get their own part, and share the table", () => {
    // At 20 kV, 1.1 * 20 kV * root of 3 * 2 pi * 50 Hz * 250 nF * 5 km is 14.96 A. The village has 6.009 + j 24.15 milliohm for
    // all faults, and 5.654 + j 22.38 on the way back through the transformer. So one phase gets 1.1 * 0.4 kV * root of 3 /
    // 72.87 milliohm = 10.46 kA.
    expect(sideBySide(earthed(), ["3ph", "1ph"], { switchgear: [{ vnKv: 0.4, ikKa: 16, tkS: 1, ipKa: 40 }] })).toBe(
      `The highest short-circuit currents after IEC 60909, for faults between three phases and from one phase to earth. No warnings.

Between three phases:
- 20 kV, 2 buses: from 7.376 kA at Mill to 14.43 kA at Station, with a peak of up to 35.64 kA at Station.
- 0.4 kV: 10.21 kA at Village, with a peak of 21.43 kA.

From one phase to earth:
- 20 kV, 2 buses: no short circuit, because no star point is earthed there, or only through a coil. Current to earth: 0.01498 kA at each.
- 0.4 kV: 10.46 kA at Village, with a peak of 21.96 kA.
Where it is no short circuit, the grid can often stay in service for a while.

Switchgear:
- 0.4 kV, 16 kA for 1 s and a peak of 40 kA: enough for Village (one phase to earth: Ik'' 10.46, Ith 10.53, ip 21.96 kA), 65.8% of what it can take.

Assumed, because the grid does not say it:
- 4 times rOhmPerKm and xOhmPerKm as r0OhmPerKm and x0OhmPerKm, which hardly matters without an earthed star point, for Line "Cable".
- cNfPerKm as c0NfPerKm, the capacitance to earth, for Line "Cable".
- 0.95 times the usual reactance as vk0Percent, the short-circuit voltage for currents to earth, for Transformer "T".

bus, voltage kV, Ik'' kA, peak ip kA, Ith for 1 s kA, Sk'' MVA, Ik'' from one phase to earth kA
Station, 20, 14.43, 35.64, 14.68, 500, 0.01498
Village, 0.4, 10.21, 21.43, 10.28, 7.071, 10.46
Mill, 20, 7.376, 12.32, 7.398, 255.5, 0.01498`,
    );
  });

  test("start the table with the lowest current that is a short circuit", () => {
    const rows = (faults: Fault[]): string[] => sideBySide(earthed(), faults, {}, "min").split("\n\nbus, ")[1].split("\n").slice(1);
    // The two buses at 20 kV have a lower current to earth, but that is no short circuit.
    expect(rows(["1ph"]).map((row) => row.split(",")[0])).toEqual(["Village", "Station", "Mill"]);
    expect(rows(["2ph", "1ph"]).map((row) => row.split(",")[0])).toEqual(["Mill", "Village", "Station"]);
  });

  test("say what is missing for some buses, and what flows at the others", () => {
    // The farm has 0.2893 + j 3.288 ohm for all faults, and 0.2018 + j 2.292 on the way back through its transformer. So one
    // phase gets 1.1 * 20 kV * root of 3 / 8.903 ohm = 4.28 kA, and kappa is 1.773. With vk0Percent 6, the village has
    // 5.654 + j 23.56 milliohm on the way back, so 10.3 kA.
    const network = earthed({ vectorGroup: "Dyn5", vk0Percent: 6 }, { ik1MaxKa: undefined });
    network.addBus({ name: "Farm", vnKv: 20 });
    network.addTransformer({ hvBus: "Station", lvBus: "Farm", snMva: 10, vnHvKv: 20, vnLvKv: 20, vkPercent: 6, vkrPercent: 0.5, vectorGroup: "Dyn11" });
    const text = sideBySide(network, ["3ph", "1ph"], { switchgear: [{ vnKv: 20, ikKa: 16, tkS: 1, ipKa: 40 }, { vnKv: 0.4, ikKa: 16, tkS: 1, ipKa: 40 }] });
    const [, toEarth] = text.split("From one phase to earth:\n");
    expect(toEarth.split("\n\n")[0]).toBe(
      `- 20 kV: 4.28 kA at Farm, with a peak of 10.73 kA.
- 20 kV, 2 buses (Station and Mill): not known, because data is missing.
- 0.4 kV: 10.3 kA at Village, with a peak of 21.62 kA.`,
    );
    const missing = `
Missing data for faults to earth at Station and Mill:
- External grid "Grid": x0xMax is missing, the reactance of that grid for currents to earth divided by the usual one. Its operator knows it. The highest current from one line to earth there, ik1MaxKa, does as well.
`;
    expect(text).toContain(`\n${missing}\n`);
    // Two kinds of fault to earth lack the same data, so it is only there once.
    expect(sideBySide(network, ["2ph-earth", "3ph", "1ph"]).split(missing)).toHaveLength(2);
    expect(text).toMatch(/\n- 20 kV, .* 91\.7% of what it can take\. Faults to earth are not checked at 2 of them, because data is missing\.\n/);
    expect(text).toMatch(/\n- 0\.4 kV, .* 64\.8% of what it can take\.\n/);
    expect(text).toMatch(/\nMill, 20, 7\.376, 12\.32, 7\.398, 255\.5, unknown\nFarm, 20, 3\.848, 9\.646, 3\.922, 133\.3, 4\.28$/);
  });

  test("say what is missing if there are no results for faults to earth", () => {
    const missing = ["Transformer 0: vectorGroup is missing.", "External grid 0: x0xMax is missing."];
    const text = sideBySide(earthed(), ["3ph"], { missing, switchgear: [{ vnKv: 20, ikKa: 16 }] });
    expect(text).toMatch(
      /^The highest .*, for faults between three phases\. No warnings\.\nFaults to earth are not included, because data is missing\. Next to a transformer or grid with an earthed neutral point, they can have higher currents\.\n\n20 kV, /,
    );
    expect(text).toContain(`\n\nMissing data for faults to earth:\n- ${missing.join("\n- ")}\n\nSwitchgear:\n- 20 kV, `);
  });

  test("have a column for the current in the earth if two phases are at earth", () => {
    const text = sideBySide(earthed(), ["2ph-earth"]);
    expect(text).toMatch(/^The highest .*, for faults between two phases and earth\. No warnings\.\n\n20 kV, 2 buses: from 6\.39 kA at Mill/);
    expect(text).toContain("\nbus, voltage kV, Ik'' kA, peak ip kA, Ith for 1 s kA, into the earth kA\nStation, 20, 12.5, ");
    expect(text).toMatch(/\nStation, .*, 0\.007485\n/);
  });

  test("have to be all the highest or all the lowest", () => {
    const network = earthed();
    const results = (["max", "min"] as const).map((which) => runShortCircuit(network, { case: which }));
    expect(() => summarizeShortCircuit(network, results)).toThrow(
      new NetworkError("The highest and the lowest currents need a summary of their own, but these results have both."),
    );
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

  test("that is close to its limit may depend on the assumed ratio of an external grid", () => {
    const peaks = (rxMax: number | undefined): number[] => {
      const network = village();
      network.externalGrids.update("Grid", { rxMax });
      return runShortCircuit(network).buses.map(({ ipKa }) => ipKa);
    };
    const [usual, highest] = [peaks(undefined), peaks(0)];
    // By hand: at the station, kappa is 2 at most, so the peak is 2 * root of 2 * 14.43 kA.
    expect(highest[0]).toBeCloseTo(2 * Math.SQRT2 * (500 / (Math.sqrt(3) * 20)), 9);
    const check = (bus: string, ipKa: number, rxMax?: number): string => {
      const network = village();
      network.externalGrids.update("Grid", { rxMax });
      return /^- .*ip .*$/m.exec(summaryOf({ switchgear: [{ bus, ikKa: 25, ipKa }] }, {}, network))![0];
    };
    const HINT = "of what it can take. With a lower rxMax than the assumed 0.1, the peak can be too high.";
    for (const [i, bus] of ["Station", "Mill", "Village"].entries()) {
      expect(usual[i]).toBeLessThan(highest[i]);
      const [between, nearly] = [0.5, 0.9].map((share) => usual[i] + share * (highest[i] - usual[i]));
      expect(check(bus, between)).toContain(HINT);
      expect(check(bus, nearly)).toContain(HINT);
      expect(check(bus, 1.05 * highest[i])).toMatch(/of what it can take\.$/);
      // A given ratio leaves no doubt, and neither does a peak that is too high anyway.
      expect(check(bus, between, 0.1)).toMatch(/: enough .* of what it can take\.$/);
      expect(check(bus, 0.999 * usual[i])).toMatch(/: NOT enough [^.]*\([^)]*\)\.$/);
    }
    const network = village();
    network.externalGrids.update("Grid", { rxMax: undefined });
    expect(summaryOf({ switchgear: [{ vnKv: 20, ikKa: 16, tkS: 1, ipKa: 40 }] }, {}, network)).toContain(
      ` enough at both buses. The highest is Station (Ik'' 14.43, Ith 14.68, ip 35.64 kA), 91.7% ${HINT}\n`,
    );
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
