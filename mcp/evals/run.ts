/**
 * Asks AI models the questions, once with powerlib and once with Python and pandapower. This costs money. Run it with
 *   node evals/run.ts <name> --budget <dollars> --plan <plan> [--set practice] [--models haiku,sonnet,opus] [--attempts 1]
 * The sets are practice, final, files, short-circuits, version-0.4, over-time, single-phase, batteries and feed-in. Only the first
 * two are also asked with pandapower.
 * Conversations are saved in evals/runs/<name>. Run it again with the same name to continue where it stopped.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  type Arm, ARMS, ask, type Model, MODELS, MOST_PER_CONVERSATION, payingPlan, type Question, readConversation, type Service,
} from "./conversation.ts";
import { fileFor, report } from "./report.ts";
import { ALL_TASKS, isOnlyForPowerlib, TASKS } from "./tasks.ts";

export interface Limits {
  /** In dollars. Conversations only start if the total stays below this even if they get as expensive as they can. */
  readonly budget: number;
  readonly parallel: number;
}

/** Asks all questions that have no saved answer yet. Returns why it stopped early, if it did. */
export async function askAll(questions: readonly Question[], folder: string, limits: Limits, service?: Service): Promise<string | undefined> {
  mkdirSync(folder, { recursive: true });
  const saved = questions.map((question) => fileFor(folder, question)).filter((file) => existsSync(file));
  let spent = saved.reduce((sum, file) => sum + readConversation(readFileSync(file, "utf8")).cost, 0);
  let reserved = 0;
  let failuresInARow = 0;
  let stopped: string | undefined;
  const waiting = questions.filter((question) => !existsSync(fileFor(folder, question)));
  let done = questions.length - waiting.length;

  async function answer(question: Question): Promise<void> {
    reserved += MOST_PER_CONVERSATION;
    const log = await ask(question, service);
    reserved -= MOST_PER_CONVERSATION;
    const { failure, cost } = readConversation(log);
    spent += cost;
    if (failure === undefined) {
      failuresInARow = 0;
      writeFileSync(fileFor(folder, question), log);
      console.log(`${++done}/${questions.length} ${question.task}, ${question.arm}, ${question.model}: $${cost.toFixed(4)}`);
    } else {
      console.log(`Failed: ${question.task}, ${question.arm}, ${question.model}: ${failure}`);
      // One failure can be bad luck. Several mean that nothing works any more, such as a usage limit.
      if (++failuresInARow >= 2) stopped = `Conversations keep failing: ${failure}`;
    }
  }

  const running = new Set<Promise<void>>();
  const tooExpensive = () => spent + reserved + MOST_PER_CONVERSATION > limits.budget;
  for (const question of waiting) {
    // What is still running mostly turns out far cheaper than its limit, so wait for it before giving up.
    while (running.size >= limits.parallel || (running.size > 0 && tooExpensive())) await Promise.race(running);
    if (stopped === undefined && tooExpensive()) {
      stopped = `The next conversation could exceed the budget of $${limits.budget}. So far it was $${spent.toFixed(2)}.`;
    }
    if (stopped !== undefined) break;
    const conversation: Promise<void> = answer(question).finally(() => running.delete(conversation));
    running.add(conversation);
  }
  await Promise.all(running);
  return stopped;
}

/** Every question to every model with every set of tools. Ordered so that an early stop leaves complete comparisons. */
export function allQuestions(tasks: readonly string[], models: readonly Model[], arms: readonly Arm[], attempts: number): Question[] {
  const armsFor = (task: string) => arms.filter((arm) => arm === "powerlib" || !isOnlyForPowerlib(task));
  return Array.from({ length: attempts }, (_, i) => i + 1).flatMap((attempt) =>
    models.flatMap((model) => tasks.flatMap((task) => armsFor(task).map((arm) => ({ task, arm, model, attempt })))),
  );
}

function pick<Name extends string>(what: string, given: string, known: object): Name[] {
  const names = given.split(",");
  const wrong = names.filter((name) => !Object.hasOwn(known, name));
  if (wrong.length > 0) throw new Error(`Unknown ${what}: ${wrong.join(", ")}. Known are ${Object.keys(known).join(", ")}.`);
  return names as Name[];
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      budget: { type: "string" },
      plan: { type: "string" },
      set: { type: "string", default: "practice" },
      tasks: { type: "string" },
      models: { type: "string", default: "haiku,sonnet,opus" },
      arms: { type: "string", default: "powerlib,pandapower" },
      attempts: { type: "string", default: "1" },
      parallel: { type: "string", default: "4" },
    },
  });
  const [name] = positionals;
  const [budget, attempts, parallel] = [values.budget, values.attempts, values.parallel].map(Number);
  if (!name || !(budget > 0) || !(attempts > 0) || !(parallel > 0)) {
    throw new Error("Usage: node evals/run.ts <name> --budget <dollars> --plan <plan>. The readme lists more options.");
  }
  const plan = payingPlan();
  if (values.plan !== plan) throw new Error(`The plan "${plan}" would pay for this. If that is right, add --plan ${plan}.`);
  const [set] = pick<keyof typeof TASKS>("set", values.set, TASKS);
  const tasks = values.tasks === undefined ? Object.keys(TASKS[set]) : pick("tasks", values.tasks, ALL_TASKS);
  const questions = allQuestions(tasks, pick("models", values.models, MODELS), pick("arms", values.arms, ARMS), attempts);
  const folder = fileURLToPath(new URL(`runs/${name}`, import.meta.url));

  const stopped = await askAll(questions, folder, { budget, parallel });
  console.log(`\n${report(folder)}`);
  if (stopped !== undefined) {
    console.log(`\nStopped early. ${stopped}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
