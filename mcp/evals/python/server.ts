/** An MCP server with one tool, which runs Python code with pandapower in a sandbox. Only for macOS. */
import { spawn } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

const PACKAGES = fileURLToPath(new URL("../../../tools/reference/.venv", import.meta.url));
const SANDBOX = fileURLToPath(new URL("sandbox.sb", import.meta.url));
const PYTHON = join(PACKAGES, "bin/python");
const WORK = realpathSync(process.argv[2]);
const LONGEST_RUN_MS = 120_000;
const LONGEST_OUTPUT = 30_000;

const INSTRUCTIONS =
  "Runs Python with pandapower, which calculates voltages, loadings and losses in AC power grids. Use run_python whenever " +
  "a question depends on them, instead of estimating.";

const DESCRIPTION =
  "Runs a Python 3.12 script and returns what it prints. pandapower 3.5.6, numpy, scipy and pandas are installed, numba is " +
  "not. There is no internet access. Every call is a new process, but files stay in the current folder.";

let scripts = 0;

function runPython(code: string): Promise<{ text: string; isError: boolean }> {
  const script = join(WORK, `script-${++scripts}.py`);
  writeFileSync(script, code);
  const settings = { WORK, PACKAGES, PYTHON: dirname(dirname(realpathSync(PYTHON))) };
  const options = Object.entries(settings).flatMap(([name, value]) => ["-D", `${name}=${value}`]);
  const python = spawn("/usr/bin/sandbox-exec", [...options, "-f", SANDBOX, PYTHON, "-I", "-B", "-u", script], {
    cwd: WORK,
    env: { HOME: WORK, TMPDIR: WORK, PATH: "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: LONGEST_RUN_MS,
    killSignal: "SIGKILL",
  });
  let output = "";
  for (const stream of [python.stdout, python.stderr]) stream.on("data", (data) => (output += data));
  return new Promise((resolve) => {
    python.on("close", (exitCode, signal) => {
      if (signal) output += `\nStopped after ${LONGEST_RUN_MS / 1000} seconds.`;
      resolve({ text: shorten(withoutPaths(output)) || "(It printed nothing.)", isError: exitCode !== 0 });
    });
  });
}

/** The paths on this computer say who it belongs to, which is nobody else's business. */
const withoutPaths = (text: string) => text.replaceAll(PACKAGES, "/python").replaceAll(WORK, ".");

function shorten(text: string): string {
  if (text.length <= LONGEST_OUTPUT) return text.trim();
  const half = LONGEST_OUTPUT / 2;
  return `${text.slice(0, half)}\n[${text.length - LONGEST_OUTPUT} characters left out]\n${text.slice(-half)}`.trim();
}

serveStdio(() => {
  const server = new McpServer({ name: "python", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  const inputSchema = fromJsonSchema<{ code: string }>({
    type: "object",
    properties: { code: { type: "string" } },
    required: ["code"],
    additionalProperties: false,
  });
  server.registerTool("run_python", { title: "Run Python", description: DESCRIPTION, inputSchema }, async ({ code }) => {
    const { text, isError } = await runPython(code);
    return { content: [{ type: "text", text }], isError };
  });
  return server;
});
