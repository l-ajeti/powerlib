/** Counts the right answers in saved conversations. Run it with node evals/report.ts <name>. */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Arm, ARMS, type Conversation, type Model, MODELS, type Question, readConversation } from "./conversation.ts";
import { type Score, score } from "./score.ts";
import { ALL_TASKS, ANSWERS } from "./tasks.ts";

export const fileFor = (folder: string, { task, arm, model, attempt }: Question): string =>
  join(folder, `${task}.${arm}.${model}.${attempt}.jsonl`);

export interface Result extends Question, Conversation, Score {}

export function readResults(folder: string): Result[] {
  const files = readdirSync(folder).filter((file) => file.endsWith(".jsonl")).sort();
  return files.map((file) => {
    const [task, arm, model, attempt] = basename(file, ".jsonl").split(".");
    const conversation = readConversation(readFileSync(join(folder, file), "utf8"));
    const question = { task, arm: arm as Arm, model: model as Model, attempt: Number(attempt) };
    return { ...question, ...conversation, ...score(task, conversation.text) };
  });
}

/** The results as Markdown. */
export function report(folder: string): string {
  const results = readResults(folder);
  const groups = Object.keys(MODELS).flatMap((model) =>
    Object.keys(ARMS).map((arm) => ({ model, arm, of: results.filter((result) => result.model === model && result.arm === arm) })),
  );
  const summary = groups.filter(({ of }) => of.length > 0).map(({ model, arm, of }) => {
    const right = of.filter(({ correct }) => correct).length;
    return [
      model, arm, `${right} of ${of.length} (${Math.round((100 * right) / of.length)}%)`,
      `$${mean(of, ({ cost }) => cost).toPrecision(2)}`, `${Math.round(mean(of, ({ seconds }) => seconds))} s`,
      mean(of, ({ toolCalls }) => toolCalls).toFixed(1), mean(of, ({ toolErrors }) => toolErrors).toFixed(1),
    ];
  });

  const columns = groups.filter(({ of }) => of.length > 0);
  const perTask = Object.keys(ALL_TASKS).filter((task) => results.some((result) => result.task === task)).map((task) => [
    task,
    ...columns.map(({ of }) => {
      const tries = of.filter((result) => result.task === task);
      return tries.length === 0 ? "" : `${tries.filter(({ correct }) => correct).length}/${tries.length}`;
    }),
  ]);

  const wrong = results.filter(({ correct }) => !correct).map((result) => `- ${nameOf(result)}: ${result.mistakes.join("; ")}`);
  const falseAlarms = results.filter(({ task }) => ANSWERS[task].right.doubts === undefined).flatMap((result) => {
    const doubts = result.doubts.filter((doubt) => !ALL_TASKS[result.task].fairDoubt?.test(doubt));
    return doubts.length === 0 ? [] : [`- ${nameOf(result)}: ${doubts.join("; ")}`];
  });
  const needless = results.filter(({ task, missing }) => missing.length > 0 && ALL_TASKS[task].leftOut === undefined);
  const replaced = results.filter(({ model, answeredBy }) => String(answeredBy) !== MODELS[model].id);
  const total = results.reduce((sum, { cost }) => sum + cost, 0);
  return [
    ...table(["Model", "With", "Right", "Cost per answer", "Time", "Tool calls", "Tool errors"], summary),
    "",
    ...table(["Question", ...columns.map(({ model, arm }) => `${model}, ${arm}`)], perTask),
    "",
    `Total: $${total.toFixed(2)} at list prices for ${results.length} conversations.`,
    ...(wrong.length === 0 ? [] : ["", "Wrong answers:", ...wrong]),
    ...(falseAlarms.length === 0 ? [] : ["", "Doubts about data that is fine:", ...falseAlarms]),
    ...(needless.length === 0 ? [] : ["", "Asked for something, although nothing was left out:"]),
    ...needless.map((result) => `- ${nameOf(result)}: ${result.missing.join("; ")}`),
    ...(replaced.length === 0 ? [] : ["", "Not answered by the model that was asked, or not only:"]),
    ...replaced.map((result) => `- ${nameOf(result)}: ${result.answeredBy.join(", ")}`),
  ].join("\n");
}

const nameOf = ({ task, arm, model, attempt }: Question) => `${task}, ${arm}, ${model}, attempt ${attempt}`;
const mean = <T>(items: readonly T[], of: (item: T) => number) => items.reduce((sum, item) => sum + of(item), 0) / items.length;
const table = (header: string[], rows: string[][]) =>
  [header, header.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`);

if (import.meta.main) console.log(report(fileURLToPath(new URL(`runs/${process.argv[2]}`, import.meta.url))));
