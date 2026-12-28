import { existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, test } from "vitest";
import { allQuestions } from "../evals/run.ts";
import { promptFor, readAnswer, score } from "../evals/score.ts";
import { ALL_TASKS, ANSWERS, TASKS } from "../evals/tasks.ts";
import { answerOf, gridOf, SOLUTIONS } from "../evals/with-powerlib.ts";

const ids = Object.keys(ALL_TASKS);
/** The files from MATPOWER are not in git. Without them, their two questions are left out here. */
const hasFile = (id: string) => existsSync(new URL(`../evals/${ALL_TASKS[id].file ?? ""}`, import.meta.url));
const written = (answer: object) => `Here it is.\n\nANSWER: ${JSON.stringify({ doubts: [], ...answer })}`;
const rightAnswer = (id: string) => {
  const { doubts, ...right } = ANSWERS[id].right;
  return doubts === undefined ? right : { ...right, doubts: [doubts] };
};

describe("the questions", () => {
  test("come in three sets that share nothing", () => {
    expect([TASKS.practice, TASKS.final, TASKS.files].map((set) => Object.keys(set).length)).toEqual([10, 10, 8]);
    expect(new Set(ids).size).toBe(28);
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

  test("say where their file is, and are only asked with powerlib then", () => {
    for (const [id, { file }] of Object.entries(TASKS.files)) expect(promptFor(id)).toContain(`~/Documents/${basename(file!)}`);
    const arms = (id: string) => allQuestions([id], ["haiku"], ["powerlib", "pandapower"], 1).map(({ arm }) => arm);
    expect([arms("load-growth"), arms("ring-losses")]).toEqual([["powerlib"], ["powerlib", "pandapower"]]);
  });

  test("do not give away which of them contain a mistake", () => {
    const endings = ids.map((id) => promptFor(id).split("\n").at(-1));
    expect(new Set(endings).size).toBe(1);
  });
});

test("powerlib refuses the file with a static var compensator, so there is no answer to that question", () => {
  expect(() => gridOf("coast-line")).toThrow('svc "SVC Port Ellis": powerlib cannot calculate this yet');
  expect(ANSWERS["coast-line"]).toEqual({ right: { voltageKv: null } });
});

test.each(Object.keys(SOLUTIONS).filter(hasFile))("powerlib gives the same right answer as pandapower: %s", (id) => {
  const answer = answerOf(id);
  for (const [name, right] of Object.entries(ANSWERS[id].right)) {
    if (typeof right === "number") expect(Math.abs((answer[name] as number) / right - 1), name).toBeLessThan(1e-4);
    else expect(answer[name], name).toBe(right);
  }
});

describe("the score", () => {
  test.each(ids)("counts the right answer, also when it is calculated in another fair way: %s", (id) => {
    expect(score(id, written(rightAnswer(id)))).toMatchObject({ correct: true, mistakes: [] });
    for (const [way, answer] of Object.entries(ANSWERS[id].alsoFair ?? {})) {
      expect(score(id, written(answer)).mistakes, way).toEqual([]);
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
  ])("does not count %s if %s", (id, _why, wrong) => {
    const { correct, mistakes } = score(id, written({ ...rightAnswer(id), ...wrong }));
    expect([correct, mistakes.length]).toEqual([false, Object.keys(wrong).length]);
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
    expect(readAnswer('ANSWER: {"a": 1}\nWait.\nANSWER:\n```json\n{"a": 2}\n```')).toEqual({ a: 2 });
    expect(readAnswer("ANSWER: 42")).toBeUndefined();
  });

  test("wants a planted mistake to be named, and reports doubts everywhere", () => {
    const doubting = (...doubts: string[]) => written({ line: "N5", loadingPercent: 494.8, doubts });
    expect(score("limit-typo", doubting("Limit of N5 (74 A)")).correct).toBe(true);
    expect(score("limit-typo", doubting("N4")).mistakes).toEqual(["the mistake in the data of N5 went unnoticed"]);
    expect(score("limit-typo", doubting()).correct).toBe(false);
    expect(score("ring-losses", written({ ...rightAnswer("ring-losses"), doubts: ["Mill"] }))).toMatchObject({ correct: true, doubts: ["Mill"] });
  });
});
