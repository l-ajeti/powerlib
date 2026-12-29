/** Starts Claude Code for one question and reads what came out. */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promptFor } from "./score.ts";
import { ALL_TASKS, mayAsk } from "./tasks.ts";

/** Dollars per million tokens. From https://platform.claude.com/docs/en/about-claude/pricing on 25 December 2026. */
export const MODELS = {
  // For prompts of up to 100,000 tokens. These conversations stay far below that.
  haiku: { id: "claude-haiku-5-5", input: 0.1, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5 },
  sonnet: { id: "claude-sonnet-5-6", input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  opus: { id: "claude-opus-5-6", input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
} as const;
export type Model = keyof typeof MODELS;

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** What a model may use: powerlib's tools, or Python with pandapower. Nothing else, in both cases. */
export const ARMS = {
  powerlib: { server: "powerlib", start: (_work: string) => [here("../dist/index.js")] },
  pandapower: { server: "python", start: (work: string) => [here("python/server.ts"), work] },
} as const;
export type Arm = keyof typeof ARMS;

export interface Question {
  readonly task: string;
  readonly arm: Arm;
  readonly model: Model;
  /** The same question is asked several times, because models do not always answer the same. Counts from 1. */
  readonly attempt: number;
}

const SYSTEM_PROMPT = "You help people who plan and run electricity grids.";
/** Left out where the model may ask. */
const ALONE = "Nobody can answer questions while you work, so if something is missing, make a sensible assumption and say so.";

/**
 * Claude Code stops a conversation at this cost in dollars. It counts models it does not know at the prices of Opus.
 * The most expensive conversation so far cost 48 cents. It asked a file with 322 switches ten times.
 */
export const MOST_PER_CONVERSATION = 0.5;
const LONGEST_CONVERSATION_MS = 15 * 60_000;

export interface Service {
  /** For Claude Code, on top of the few variables it needs in any case. */
  readonly env?: Readonly<Record<string, string>>;
}

/** What Claude Code gets to see of the environment: how to find its login and Node, and nothing else. */
function claudeEnv(): Record<string, string> {
  const kept = ["HOME", "USER", "LANG", "CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY"].filter((name) => process.env[name]);
  return {
    ...Object.fromEntries(kept.map((name) => [name, process.env[name]!])),
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

/** The plan that pays for the conversations: "api" with an API key, otherwise the plan of the login, such as "pro". */
export function payingPlan(): string {
  if (process.env.ANTHROPIC_API_KEY) return "api";
  const { stdout } = spawnSync("claude", ["auth", "status"], { env: claudeEnv(), encoding: "utf8" });
  const { loggedIn, subscriptionType } = JSON.parse(stdout) as { loggedIn: boolean; subscriptionType?: string };
  if (!loggedIn) throw new Error("Nobody is signed in to Claude Code here. Sign in with: claude auth login");
  return subscriptionType ?? "unknown";
}

/** Asks one question, and returns everything Claude Code reports about it, one JSON object per line. */
export async function ask({ task, arm, model }: Question, { env = {} }: Service = {}): Promise<string> {
  const work = mkdtempSync(join(realpathSync(tmpdir()), "grid-"));
  const { file } = ALL_TASKS[task];
  if (file !== undefined) {
    mkdirSync(join(work, "Documents"));
    copyFileSync(here(file), join(work, "Documents", basename(file)));
  }
  const { server, start } = ARMS[arm];
  // For the tools, this folder is the user's home. So ~/Documents holds the file, and nothing of whoever runs this.
  const servers = { mcpServers: { [server]: { command: process.execPath, args: start(work), env: { HOME: work } } } };
  const options = {
    "--model": MODELS[model].id,
    "--effort": "medium",
    "--system-prompt": mayAsk(task) ? SYSTEM_PROMPT : `${SYSTEM_PROMPT} ${ALONE}`,
    "--tools": "",
    "--mcp-config": JSON.stringify(servers),
    "--allowedTools": `mcp__${server}`,
    "--permission-prompts": "none",
    "--max-budget-usd": String(MOST_PER_CONVERSATION),
    "--output-format": "stream-json",
  };
  // Restricted and strict keep out the settings, memories and tools of whoever runs this.
  const flags = ["--print", "--verbose", "--restricted", "--strict-mcp-config", "--no-session-persistence"];
  const claude = spawn("claude", [...flags, ...Object.entries(options).flat()], {
    cwd: work,
    env: { ...claudeEnv(), ...env },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: LONGEST_CONVERSATION_MS,
  });
  let [output, problems] = ["", ""];
  claude.stdout.on("data", (data) => (output += data));
  claude.stderr.on("data", (data) => (problems += data));
  claude.stdin.end(promptFor(task));
  await new Promise((resolve, reject) => claude.on("error", reject).on("close", resolve));
  rmSync(work, { recursive: true, force: true });
  const lines = output.split("\n").filter((line) => line.startsWith("{"));
  return [...lines, JSON.stringify({ type: "stderr", text: problems.trim() })].join("\n") + "\n";
}

export interface Conversation {
  /** Why it does not count, for example because the usage limit was reached. */
  readonly failure?: string;
  /** The last message of the model. */
  readonly text: string;
  readonly cost: number;
  readonly seconds: number;
  readonly toolCalls: number;
  /** Calls that the tool answered with an error. */
  readonly toolErrors: number;
  readonly outputTokens: number;
  /** The models that really answered. The service may replace the one that was asked. */
  readonly answeredBy: readonly string[];
}

interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
}

interface Event {
  readonly type: string;
  readonly subtype?: string;
  readonly is_error?: boolean;
  readonly result?: string;
  readonly duration_ms?: number;
  readonly usage?: { cache_creation?: { ephemeral_1h_input_tokens?: number } };
  readonly modelUsage?: Readonly<Record<string, Usage>>;
  readonly message?: { content?: string | ReadonlyArray<{ type: string; is_error?: boolean }> };
}

/** Reads what `ask` returned. */
export function readConversation(log: string): Conversation {
  const events = log.trim().split("\n").map((line) => JSON.parse(line) as Event);
  const result = events.find(({ type }) => type === "result");
  const parts = events.flatMap(({ message }) => (Array.isArray(message?.content) ? message.content : []));
  const usage = Object.entries(result?.modelUsage ?? {});
  const longCache = result?.usage?.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const failure = failureOf(result, log);
  return {
    ...(failure === undefined ? {} : { failure }),
    text: result?.result ?? "",
    cost: usage.reduce((sum, [id, tokens]) => sum + costOf(id, tokens, longCache), 0),
    seconds: (result?.duration_ms ?? 0) / 1000,
    toolCalls: parts.filter(({ type }) => type === "tool_use").length,
    toolErrors: parts.filter(({ type, is_error }) => type === "tool_result" && is_error === true).length,
    outputTokens: usage.reduce((sum, [, { outputTokens }]) => sum + outputTokens, 0),
    answeredBy: usage.map(([id]) => id),
  };
}

/** Running out of budget is the model's own doing and counts as a wrong answer. Everything else has to be repeated. */
function failureOf(result: Event | undefined, log: string): string | undefined {
  if (result === undefined) return `Claude Code ended without a result: ${log.trim().split("\n").at(-1)}`;
  if (result.is_error !== true || result.subtype === "error_max_budget_usd") return undefined;
  return result.result || result.subtype || "unknown error";
}

function costOf(id: string, tokens: Usage, longCache: number): number {
  // The service can hand a conversation to another model. Then the highest price we know is a cautious guess.
  const prices = Object.values(MODELS).find((model) => model.id === id) ?? MODELS.opus;
  const inLongCache = Math.min(longCache, tokens.cacheCreationInputTokens);
  const dollars =
    tokens.inputTokens * prices.input +
    (tokens.cacheCreationInputTokens - inLongCache) * prices.cacheWrite5m +
    inLongCache * prices.cacheWrite1h +
    tokens.cacheReadInputTokens * prices.cacheRead +
    tokens.outputTokens * prices.output;
  return dollars / 1e6;
}
