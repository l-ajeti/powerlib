import { readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { promptFor, readAnswer, score } from "../evals/score.ts";
import { ALL_TASKS, ANSWERS, TASKS } from "../evals/tasks.ts";
import { answerOf, SOLUTIONS } from "../evals/with-powerlib.ts";

const ids = Object.keys(ALL_TASKS);
const written = (answer: object) => `Here it is.\n\nANSWER: ${JSON.stringify({ doubts: [], ...answer })}`;
const rightAnswer = (id: string) => {
  const { doubts, ...right } = ANSWERS[id].right;
  return doubts === undefined ? right : { ...right, doubts: [doubts] };
};

describe("the questions", () => {
  test("come in two sets of ten that share nothing", () => {
    expect([Object.keys(TASKS.practice).length, Object.keys(TASKS.final).length, new Set(ids).size]).toEqual([10, 10, 20]);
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

  test("do not give away which of them contain a mistake", () => {
    const endings = ids.map((id) => promptFor(id).split("\n").at(-1));
    expect(new Set(endings).size).toBe(1);
  });
});

test.each(Object.keys(SOLUTIONS))("powerlib gives the same right answer as pandapower: %s", (id) => {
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
