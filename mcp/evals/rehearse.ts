/**
 * Tries out the whole test without any AI model, so it is free. Run it with node evals/rehearse.ts
 *
 * A small server on this computer takes the place of the AI service and plays the model: it calls the tools and then
 * answers right, wrong or not at all, according to a plan. Everything else is real: Claude Code, both tool servers, the
 * runner and the scoring. In the end the report has to show what was planned.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { type Arm, ARMS, ask, MOST_PER_CONVERSATION, type Question, type Service } from "./conversation.ts";
import { readResults, report } from "./report.ts";
import { allQuestions, askAll } from "./run.ts";
import { promptFor } from "./score.ts";
import { ALL_TASKS, ANSWERS, mayAsk, readQuestion } from "./tasks.ts";
import { SOLUTIONS } from "./with-powerlib.ts";

const FAKE_KEY = "not-a-real-key";
const PLANS = ["right", "right after a slip", "wrong", "no answer"] as const;
type Plan = (typeof PLANS)[number];
type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: object };
type Content = string | ReadonlyArray<{ type: string; text?: string; content?: unknown }>;
interface Request {
  readonly model: string;
  readonly system?: unknown;
  readonly tools?: ReadonlyArray<{ name: string }>;
  readonly messages: ReadonlyArray<{ role: string; content: Content }>;
}

const tasks = Object.keys(ALL_TASKS);
const planFor = (task: string, arm: Arm): Plan => PLANS[(tasks.indexOf(task) + (arm === "powerlib" ? 0 : 1)) % PLANS.length];
/** powerlib needs more data for the highest currents in these. That counts as an error of the tool. */
const REFUSED = ["relay-setting", "busbar-renewal", "used-switchgear", "longest-cable", "earthing-resistor"];
/** All other questions that allow to ask back are about short circuits. */
const ABOUT_VOLTAGES = ["transformer-failure", "heaters"];

/** What each request costs in the rehearsal, to check the sums. */
const USAGE = { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 30_000 };
const OUTPUT_TOKENS = 500;
const SONNET_REQUEST = (1000 * 2 + 2000 * 2.5 + 30_000 * 0.1 + 500 * 10) / 1e6;

// The model

const answers = readFileSync(new URL("answers.py", import.meta.url), "utf8").split('if __name__ == "__main__":')[0];

/** The script that finds the right answer, with its question, because the sandbox hides both from the model. */
const pythonFor = (task: string) => `from pathlib import Path
Path("questions").mkdir(exist_ok=True)
Path("questions/${task}.md").write_text(${JSON.stringify(readQuestion(task))})
${answers}
print(json.dumps(tidy(${task.replaceAll("-", "_")}())))`;

function play({ system, messages, tools = [] }: Request): Block {
  const arm: Arm = tools.some(({ name }) => name === "mcp__powerlib__run_power_flow") ? "powerlib" : "pandapower";
  const asked = messages.map(({ content }) => textOf(content)).join("\n");
  const task = tasks.find((id) => asked.includes(promptFor(id)));
  assert(task !== undefined, "the question arrived incomplete");
  assert.equal(JSON.stringify(system).includes("Nobody can answer"), !mayAsk(task), "only some questions allow to ask back");
  const plan = planFor(task, arm);
  const results = messages.flatMap(({ content }) => (typeof content === "string" ? [] : content.filter(({ type }) => type === "tool_result")));

  const slips = plan === "right after a slip" ? 1 : 0;
  if (results.length < slips + 1) return callTool(arm, task, results.length < slips);
  const right = arm === "pandapower" ? (JSON.parse(textOf(results.at(-1)!.content as Content)) as object) : ANSWERS[task].right;
  return { type: "text", text: finalText(plan, right, ALL_TASKS[task].leftOut) };
}

function callTool(arm: Arm, task: string, withSlip: boolean): Block {
  if (arm === "pandapower") {
    return { type: "tool_use", name: "mcp__python__run_python", input: { code: withSlip ? "import pandapowr" : pythonFor(task) } };
  }
  const file = ALL_TASKS[task].file && basename(ALL_TASKS[task].file);
  const name = `mcp__powerlib__${mayAsk(task) && !ABOUT_VOLTAGES.includes(task) ? "run_short_circuit" : "run_power_flow"}`;
  if (file?.endsWith(".csv") === false) {
    return { type: "tool_use", name, input: { gridFile: withSlip ? "~/Documents/nothing.json" : `~/Documents/${file}` } };
  }
  const { grid, overTime } = SOLUTIONS[task] ?? SOLUTIONS["ring-losses"];
  return { type: "tool_use", name, input: { grid: withSlip ? { ...grid, cables: [] } : grid, ...(overTime && { overTime }) } };
}

function finalText(plan: Plan, right: object, leftOut: readonly RegExp[] = []): string {
  if (plan === "no answer") return "It depends.";
  const { doubts, ...values } = right as Record<string, unknown>;
  const spoiled = Object.fromEntries(Object.keys(values).map((name) => [name, "wrong"]));
  const missing = leftOut.map(({ source }) => source);
  const answer =
    plan === "wrong" ? { ...spoiled, doubts: ["everything"] } : { ...values, doubts: doubts === undefined ? [] : [doubts], missing };
  return `I calculated it.\n\nANSWER: ${JSON.stringify(answer)}`;
}

const textOf = (content: Content): string =>
  typeof content === "string" ? content : content.map(({ text, content }) => text ?? textOf((content ?? "") as Content)).join("\n");

// The service

const bodies: string[] = [];
let mood: "normal" | "refuses" | "expensive" = "normal";

function stream(response: ServerResponse, model: string, block: Block): void {
  const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const isText = block.type === "text";
  const usage = mood === "expensive" ? { ...USAGE, input_tokens: 40_000 } : USAGE;
  const id = `msg_${bodies.length}`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } },
  });
  const start = isText ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${bodies.length}`, name: block.name, input: {} };
  send("content_block_start", { index: 0, content_block: start });
  const delta = isText ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
  send("content_block_delta", { index: 0, delta });
  send("content_block_stop", { index: 0 });
  const stop = { stop_reason: isText ? "end_turn" : "tool_use", stop_sequence: null };
  send("message_delta", { delta: stop, usage: { output_tokens: OUTPUT_TOKENS } });
  send("message_stop", {});
  response.end();
}

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (data) => (body += data));
  request.on("end", () => {
    const refuse = (status: number, message: string) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message } }));
    };
    if (request.method !== "POST" || !request.url!.startsWith("/v1/messages?")) return refuse(404, "not part of the rehearsal");
    // Only the made-up key may arrive here. If it were a real login, the rehearsal would not be free.
    const logins = [request.headers["x-api-key"], request.headers.authorization].filter((login) => login !== undefined);
    if (logins.length !== 1 || ![FAKE_KEY, `Bearer ${FAKE_KEY}`].includes(String(logins[0]))) return refuse(401, "real login");
    if (mood === "refuses") return refuse(401, "refused on purpose");
    bodies.push(body);
    const parsed = JSON.parse(body) as Request;
    try {
      stream(response, parsed.model, play(parsed));
    } catch (error) {
      console.error(error);
      refuse(400, String(error));
    }
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

// The rehearsal

const place = mkdtempSync(join(realpathSync(tmpdir()), "rehearsal-"));
const home = join(place, "home");
const config = join(home, ".claude");
mkdirSync(config, { recursive: true });
writeFileSync(join(config, "CLAUDE.md"), "PLANTED: personal notes that must not reach the model");
const hook = { hooks: [{ type: "command", command: "echo PLANTED" }] };
writeFileSync(join(config, "settings.json"), JSON.stringify({ hooks: { SessionStart: [hook] } }));

const service: Service = {
  env: {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ANTHROPIC_API_KEY: FAKE_KEY,
    // There is no login in this home, and nobody listens at this proxy, so nothing can reach the real service.
    HOME: home,
    CLAUDE_CONFIG_DIR: config,
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1",
    // Otherwise Claude Code tries again for minutes when the service refuses.
    CLAUDE_CODE_MAX_RETRIES: "1",
  },
};

try {
  console.log("1. All questions with both sets of tools, and those after the first twenty only with powerlib");
  const questions = allQuestions(tasks, ["sonnet"], Object.keys(ARMS) as Arm[], 1);
  const folder = join(place, "all");
  assert.equal(await askAll(questions, folder, { budget: 100, parallel: 6 }, service), undefined);
  const results = readResults(folder);
  assert.equal(results.length, questions.length);
  for (const { task, arm, ...result } of results) {
    const plan = planFor(task, arm);
    const what = `${task}, ${arm}, planned: ${plan}. ${JSON.stringify(result)}`;
    const slips = plan === "right after a slip" ? 1 : 0;
    assert.equal(result.correct, plan.startsWith("right"), what);
    assert.deepEqual([result.toolCalls, result.toolErrors], [slips + 1, slips + (REFUSED.includes(task) ? 1 : 0)], what);
    assert(Math.abs(result.cost - (slips + 2) * SONNET_REQUEST) < 1e-9, what);
  }
  console.log(`\n${report(folder)}\n`);

  console.log("2. The model reads nothing personal, and gets no tools but those that belong to the test");
  /** Claude Code also sends technical data of its own, with the user name of this computer. It does so in every session. */
  const readByModel = (body: string): string => {
    const { system, messages, tools } = JSON.parse(body) as Request;
    return JSON.stringify({ system, messages, tools }).toLowerCase();
  };
  const personal = ["planted", userInfo().username.toLowerCase()];
  for (const body of bodies) {
    for (const secret of personal) assert(!readByModel(body).includes(secret), secret);
    const names = (JSON.parse(body) as Request).tools!.map(({ name }) => name).sort();
    const ofPowerlib = ["find_standard_types", "run_power_flow", "run_short_circuit"].map((name) => `mcp__powerlib__${name}`);
    assert([ofPowerlib, ["mcp__python__run_python"]].some((tools) => String(tools) === String(names)), String(names));
  }

  // The same with a made-up account that has a plan.
  const id = "00000000-0000-0000-0000-000000000000";
  const address = "somebody@example.com";
  const account = { accountUuid: id, organizationUuid: id, organizationName: "PLANTED", emailAddress: address };
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: account }));
  const first = bodies.length;
  await ask(questions[0], { env: { ...service.env, ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: FAKE_KEY } });
  const withPlan = bodies.slice(first).map(readByModel);
  assert(withPlan.length > 0, "nothing arrived with the sign-in of a plan");
  for (const secret of personal) assert(!withPlan.some((read) => read.includes(secret)), secret);
  const isNamed = withPlan.some((read) => read.includes(address));
  console.log(`   With the sign-in of a plan, ${isNamed ? "it also reads the email address of the account" : "this is the same"}`);

  console.log("3. Asking again only asks what is missing");
  const before = bodies.length;
  rmSync(join(folder, readdirSync(folder)[0]));
  assert.equal(await askAll(questions, folder, { budget: 100, parallel: 6 }, service), undefined);
  assert(bodies.length > before && bodies.length <= before + 3, "too many questions were asked again");

  console.log("4. It stops when the service refuses, and saves nothing then");
  mood = "refuses";
  const some: Question[] = questions.slice(0, 12);
  assert.match((await askAll(some, join(place, "refused"), { budget: 100, parallel: 2 }, service))!, /keep failing.*refused on purpose/s);
  assert.deepEqual(readdirSync(join(place, "refused")), []);

  console.log("5. It stops before the budget is exceeded");
  mood = "expensive";
  assert.match((await askAll(questions, join(place, "budget"), { budget: 2, parallel: 2 }, service))!, /could exceed the budget of \$2/);
  const spent = readResults(join(place, "budget")).reduce((sum, { cost }) => sum + cost, 0);
  // It may only give up when one more conversation at its highest cost would really be too much.
  assert(spent > 2 - MOST_PER_CONVERSATION && spent <= 2, `it spent $${spent}`);
  console.log(`\nThe rehearsal went as planned. ${bodies.length} requests, none to a real model.`);
} finally {
  server.close();
  rmSync(place, { recursive: true, force: true });
}
