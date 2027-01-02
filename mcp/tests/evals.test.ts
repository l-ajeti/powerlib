import { existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { type Fault, type GridInput, Network, runShortCircuit } from "powerlib";
import { describe, expect, test } from "vitest";
import { allQuestions } from "../evals/run.ts";
import { promptFor, readAnswer, score } from "../evals/score.ts";
import { ALL_TASKS, ANSWERS, TASKS } from "../evals/tasks.ts";
import { answerOf, gridOf, SOLUTIONS } from "../evals/with-powerlib.ts";

const ids = Object.keys(ALL_TASKS);
/** The files from MATPOWER are not in git. Without them, their two questions are left out here. */
const hasFile = (id: string) => existsSync(new URL(`../evals/${ALL_TASKS[id].file ?? ""}`, import.meta.url));
const written = (answer: object) => `Here it is.\n\nANSWER: ${JSON.stringify({ doubts: [], missing: [], ...answer })}`;
/** Asks for what three questions leave out, in the words of a person. */
const ASKED: Record<string, string[]> = {
  "busbar-renewal": ["Rated power of the gas turbine in MVA", "Its subtransient reactance"],
  "used-switchgear": ["Short-circuit power of the 110 kV grid at the connection"],
  "new-connection": ["The highest current from one phase to earth at the connection"],
};
const rightAnswer = (id: string, answer = ANSWERS[id].right) => {
  const { doubts, ...right } = answer;
  return { ...right, ...(doubts === undefined ? {} : { doubts: [doubts] }), missing: ASKED[id] ?? [] };
};

describe("the questions", () => {
  test("come in nine sets that share nothing", () => {
    expect(Object.values(TASKS).map((set) => Object.keys(set).length)).toEqual([10, 10, 8, 8, 7, 6, 6, 6, 4]);
    expect(new Set(ids).size).toBe(65);
    expect(readdirSync(new URL("../evals/questions", import.meta.url)).sort()).toEqual(ids.map((id) => `${id}.md`).sort());
  });

  test("have a right answer for every scored field, and tell the model about each field", () => {
    for (const id of ids) {
      const scored = Object.entries(ALL_TASKS[id].fields).filter(([, field]) => !field.unscored);
      const { doubts: _, ...right } = ANSWERS[id].right;
      expect(Object.keys(right), id).toEqual(scored.map(([name]) => name));
      for (const [name, { says }] of Object.entries(ALL_TASKS[id].fields)) expect(promptFor(id)).toContain(`- ${name}: ${says}`);
    }
  });

  test("say where their file is", () => {
    const withFile = ids.filter((id) => ALL_TASKS[id].file !== undefined);
    expect(withFile.length).toBe(8 + 3 + 1 + 2 + 3 + 2 + 2);
    for (const id of withFile) expect(promptFor(id)).toContain(`~/Documents/${basename(ALL_TASKS[id].file!)}`);
  });

  test("are only asked with powerlib, apart from the first two sets", () => {
    const arms = (id: string) => allQuestions([id], ["haiku"], ["powerlib", "pandapower"], 1).map(({ arm }) => arm);
    expect(arms("ring-losses")).toEqual(["powerlib", "pandapower"]);
    for (const id of ["load-growth", "closed-ring", "heaters", "school-day", "sockets", "milking", "one-roof"]) expect(arms(id)).toEqual(["powerlib"]);
  });

  test("do not give away which of them contain a mistake, or lack something", () => {
    for (const [set, tasks] of Object.entries(TASKS)) {
      const endings = Object.keys(tasks).map((id) => {
        const lines = promptFor(id).split("\n");
        return [lines.find((line) => line.includes("ANSWER:")), lines.at(-1)].join("\n");
      });
      expect(new Set(endings).size, set).toBe(1);
      expect(endings[0]).toMatch(["short-circuits", "version-0.4"].includes(set) ? /\n- missing: / : /\n- doubts: /);
    }
  });
});

test("powerlib asks for what three of the questions leave out", () => {
  const faults = (grid: GridInput, fault: Fault = "3ph") => runShortCircuit(Network.fromJSON(grid), { fault });
  expect(() => faults(gridOf("busbar-renewal"))).toThrow(/^Generator "Gas turbine": snMva and xdssPu are missing, .*$/);
  const typedIn = { buses: [{ name: "Substation", vnKv: 110 }], externalGrids: [{ bus: "Substation" }] };
  expect(() => faults(typedIn)).toThrow(/^External grid 0 \(at Substation\): sScMaxMva is missing, .*$/);
  expect(faults(SOLUTIONS["new-connection"].grid, "1ph").missing.join()).toMatch(/^External grid 0 \(at Substation\): .*ik1MaxKa.*$/);
  for (const id of Object.keys(ASKED)) expect(Object.values(ANSWERS[id].right)).toContain(null);
});

test.each(Object.keys(SOLUTIONS).filter(hasFile))("powerlib gives the same right answer as pandapower: %s", (id) => {
  const answer = answerOf(id);
  for (const [name, right] of Object.entries(ANSWERS[id].right)) {
    // Where phases are drawn by chance, both programs draw others.
    const { byChance, within = 0 } = ALL_TASKS[id].fields[name] ?? {};
    if (typeof right === "number") expect(Math.abs((answer[name] as number) - right), name).toBeLessThan(byChance ? within : 1e-9 + 1e-4 * Math.abs(right));
    else expect(answer[name], name).toBe(right);
  }
}, 30_000);

describe("the score", () => {
  test.each(ids)("counts the right answer, also when it is calculated in another fair way: %s", (id) => {
    expect(score(id, written(rightAnswer(id)))).toMatchObject({ correct: true, mistakes: [] });
    for (const [way, answer] of Object.entries(ANSWERS[id].alsoFair ?? {})) {
      expect(score(id, written(rightAnswer(id, answer))).mistakes, way).toEqual([]);
    }
  });

  // What comes out if a typical mistake is made, worked out with pandapower.
  test.each([
    ["village-voltage", "the transformer is left out", { farmVoltageV: 366.44 }],
    ["car-park-cable", "the data of copper cables is used", { cable: "NAYY 4x120 SE", voltageV: 385.3 }],
    ["barn-solar", "the transformer is left out", { highestKw: 54.0 }],
    ["ring-losses", "the data of copper cables is used", { lossesKw: 40.36 }],
    ["tap-position", "the sign is the wrong way round", { position: 6 }],
    ["wind-voltage", "the sign is the wrong way round", { fullPowerMvar: 8.33, lightWindMvar: -11.04 }],
    ["factory-cable", "the losses are estimated by hand", { loadingPercent: 72.02, costPerYear: 126_023 }],
    ["data-centre", "a voltage of 90% counts as the limit", { highestMw: 78.4 }],
    ["phase-shifter", "the impedance of the transformer is left out", { degrees: 3 }],
    ["line-outages", "only the grid with all lines is calculated", { loadingPercent: 47.55 }],
    ["load-growth", "all loads get the same scaling of 1.2", { lowestKv: 18.42, transformerPercent: 115.4 }],
    ["village-solar", "the houses draw their highest load", { highestKw: 99.6 }],
    ["cable-fault", "a switch is closed that overloads another line", { switch: "Switch 107", line: "Line 27", loadingPercent: 118.3 }],
    ["does-not-converge", "the cable gets 350 m", { voltageV: 345.6 }],
    ["plant-generator", "the highest load is worked out by hand", { highestMw: 14.64 }],
    ["coast-line", "the compensator is left out", { voltageKv: 96.46 }],
    ["worst-line", "the plant is turned down in proportion to the overload", { plantMw: 412.1 }],
    ["line-maintenance", "the maintenance is left out", { outage: "line 9174-5658", overloaded: "line 9174-5658 (2)", loadingPercent: 191.1 }],
    ["closed-ring", "only the current right after the fault is compared", { possible: true }],
    ["second-transformer", "the motors are left out", { possible: true, currentKa: 31.25, peakKa: 68.89 }],
    ["relay-setting", "the lines do not get hotter than usual", { noticed: true, lowestKa: 1.4086 }],
    ["street-fuse", "nobody thinks of faults to earth", { inTime: true }],
    ["power-station", "the generator and its transformer are treated like any other", { busbarKa: 26.12, terminalsKa: 75.86 }],
    ["backup-protection", "the rating for 1 s counts for 2 s", { possible: true, limitKa: 31.5 }],
    ["busbar-renewal", "the data of the gas turbine is made up", { currentKa: 18.34, peakKa: 47.85 }],
    ["used-switchgear", "the strength of the grid is made up", { possible: true, currentKa: 15.47 }],
    ["longest-cable", "nobody thinks of faults to earth", { metres: 308.1 }],
    ["star-points", "nobody thinks of faults to earth", { both: true, highestKa: 22 }],
    ["new-connection", "nobody thinks of faults to earth", { possible: true }],
    ["earthing-resistor", "the resistor counts once, not three times", { noticed: true, lowestA: 427.1 }],
    ["transformer-failure", "the taps move at once", { atOnceKv: 20.286 }],
    ["turbine-choice", "all turbines are treated like inverters", { A: true, highestKa: 10.61 }],
    ["heaters", "the heaters draw 90 kW at any voltage", { voltageV: 370.75, heatersKw: 90 }],
    ["village-year", "all roofs face south", { hours: 243.5, month: "April", highestV: 425.45 }],
    ["cold-store", "the energy in a quarter hour counts as the power", { hours: 0, lowestV: 392.9, lossesKwh: 143.87 }],
    ["school-day", "the transformer is left out", { lossesKwh: 14.764 }],
    ["barn-year", "the rated power of the inverter is left out", { hoursWithCurve: 183.5 }],
    ["wind-lines", "only the wind farms are calculated", { hours: 1128.75, loadingPercent: 176.18, moreLossesMwh: 8782.8 }],
    ["wallboxes", "the averages that come with powerlib count for four homes", { sure: true, lowestV: 390.31 }],
    ["village-phases", "everything is spread evenly", { highestV: 236.88, transformerPercent: 52.28, samePhaseV: 236.88 }],
    ["evening-cars", "everything is spread evenly", { l1V: 225.38, l2V: 225.38, l3V: 225.38, neutralA: 0, lowestV: 225.38 }],
    ["charger-phase", "only the power of this home counts", { phase: "L1", lowestV: 220.79 }],
    ["street-chargers", "a typical draw counts as sure", { thickerCable: true, thickerCableV: 211.87 }],
    ["holiday-park", "the phases are left out", { lowestV: 223.2, hoursBelow: 0, hoursUneven: 0 }],
    ["sockets", "95 of 100 draws count as sure", { sure: true, lowestV: 213.71 }],
    ["village-batteries", "one sunny moment stands for the year", { highestV: 405.7, transformerPercent: 26.82, pointsLower: 27.4 }],
    ["battery-settings", "one sunny moment stands for the year", { setting: "A", percentA: 47.66 }],
    ["cheap-hours", "the batteries take all five hours to fill up", { lowestV: 380.92, staysWithin: true }],
    ["battery-phases", "everything is spread evenly", { withoutV: 240.13, atOnceV: 240.13, atOnceEnough: true, sunniestV: 236.84 }],
    ["milking", "the sign of the battery is the wrong way round", { milkingV: 369.5, noonV: 430.65 }],
    ["estate", "the battery with the wrong size stays", { ownUsePercent: 45.58, doubts: [] }],
    ["village-limits", "what the home needs does not come first", { percent60: 80.66, percent50: 67.14, lost60Mwh: 17.7, lost50Mwh: 46.96 }],
    ["highest-limit", "the average of all directions stands for roofs that face south", { withoutPercent: 151.25, lostPercent: 3.111 }],
    ["one-roof", "the average of all directions stands for a roof that faces south", { withoutKwh: 502.8, atOnceKwh: 499.5, sunniestKwh: 123.9 }],
    ["sports-hall", "the highest value in the file counts as the size", { lostKwh: 1565.2, hours: 114.75, highestV: 409.16 }],
  ])("does not count %s if %s", (id, _why, wrong) => {
    const { correct, mistakes } = score(id, written({ ...rightAnswer(id), ...(wrong as object) }));
    expect([correct, mistakes.length]).toEqual([false, Object.keys(wrong).length]);
  });

  test("counts roofs that each face one way in the village with limits, whoever faces where and has a battery", () => {
    const other = { ...rightAnswer("village-limits"), lost60Mwh: 15.67, lost50Mwh: 40.21 };
    // All six orders with the batteries in the odd or the even homes, and what powerlib says about the average of them.
    for (const lostWithBatteriesMwh of [9.755, 9.773, 9.85, 9.878, 10.11, 10.18, 10.2]) {
      expect(score("village-limits", written({ ...other, lostWithBatteriesMwh }))).toMatchObject({ correct: true, mistakes: [] });
    }
    // Half of the one and half of the other is not one of them, and neither are roofs that all face south.
    for (const wrong of [{ lostWithBatteriesMwh: 5.081 }, { lostWithBatteriesMwh: 9.878, lost50Mwh: 32.29 }, { lost60Mwh: 36.98, lost50Mwh: 76.64, lostWithBatteriesMwh: 24.56 }]) {
      expect(score("village-limits", written({ ...other, ...wrong })).correct).toBe(false);
    }
  });

  test("names what is wrong", () => {
    const answer = { section: "Mill - Church", lossesKw: null };
    expect(score("ring-losses", written(answer)).mistakes).toEqual([
      'section is "Mill - Church" instead of "Harbour - Airport"',
      "lossesKw is null instead of 52.212",
    ]);
    expect(score("ring-losses", "I'd open it at the harbour.").mistakes).toEqual(["there is no ANSWER line that can be read"]);
  });

  test("accepts small differences in writing", () => {
    expect(score("ring-losses", '**ANSWER:** {"section": "harbour-airport", "lossesKw": "52.2", "doubts": []}').correct).toBe(true);
    expect(score("worst-line", written({ line: "21-22", loadingPercent: 157.7, plantMw: 308 })).correct).toBe(true);
    expect(score("charger-phase", written({ phase: "Phase L3", lowestV: 226, worstV: 221 })).correct).toBe(true);
    expect(readAnswer('ANSWER: {"a": 1}\nWait.\nANSWER:\n```json\n{"a": 2}\n```')).toEqual({ a: 2 });
    expect(readAnswer("ANSWER: 42")).toBeUndefined();
  });

  test("wants the model to ask for everything that is left out, and reports what it asks for", () => {
    const asking = (...missing: string[]) => written({ currentKa: null, peakKa: null, missing });
    expect(score("busbar-renewal", asking("Gas turbine: snMva and xdssPu")).correct).toBe(true);
    expect(score("busbar-renewal", asking("rated power of the gas turbine")).mistakes).toEqual(["it did not ask for reactance|xdss"]);
    expect(score("busbar-renewal", asking()).mistakes.length).toBe(2);
    const needless = score("street-fuse", written({ ...rightAnswer("street-fuse"), missing: ["Zero-sequence data"] }));
    expect(needless).toMatchObject({ correct: true, missing: ["Zero-sequence data"] });
  });

  test("wants a planted mistake to be named, and reports doubts everywhere", () => {
    const doubting = (...doubts: string[]) => written({ line: "N5", loadingPercent: 494.8, doubts });
    expect(score("limit-typo", doubting("Limit of N5 (74 A)")).correct).toBe(true);
    expect(score("limit-typo", doubting("N4")).mistakes).toEqual(["the mistake in the data of N5 went unnoticed"]);
    expect(score("limit-typo", doubting()).correct).toBe(false);
    expect(score("ring-losses", written({ ...rightAnswer("ring-losses"), doubts: ["Mill"] }))).toMatchObject({ correct: true, doubts: ["Mill"] });
  });
});
