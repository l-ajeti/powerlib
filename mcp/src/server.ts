import { readFileSync } from "node:fs";
import { McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { findStandardTypes } from "./find-standard-types.ts";
import { runPowerFlowTool } from "./run-power-flow.ts";
import { type Tool, ToolError } from "./tool.ts";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const INSTRUCTIONS =
  "powerlib calculates voltages, loadings and losses in AC power grids. Use run_power_flow whenever a question depends " +
  "on them, instead of estimating or writing your own solver. It also opens grid files of pandapower and MATPOWER. " +
  "Units: kV, MW, Mvar, MVA, kA, km, percent.";

export function createServer(): McpServer {
  const server = new McpServer({ name: "powerlib", version }, { instructions: INSTRUCTIONS });
  const annotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
  for (const tool of [runPowerFlowTool(), findStandardTypes]) {
    const { name, title, description } = tool;
    const inputSchema = unchecked(tool.inputSchema);
    server.registerTool(name, { title, description, annotations, inputSchema }, (args) => call(tool, args));
  }
  return server;
}

function call(tool: Tool, args: Record<string, unknown>) {
  const text = (answer: string) => [{ type: "text" as const, text: answer }];
  try {
    const known = Object.keys(tool.inputSchema.properties);
    const unknown = Object.keys(args).filter((name) => !known.includes(name));
    if (unknown.length > 0) {
      throw new ToolError(`${tool.name} has no argument ${unknown.join(", ")}. The arguments are ${known.join(", ")}.`);
    }
    return { content: text(tool.run(args)) };
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    return { content: text(error.message), isError: true };
  }
}

/** Shows the schema to the model, but leaves the checks to powerlib, because its messages say how to fix a mistake. */
function unchecked(schema: Tool["inputSchema"]): StandardSchemaWithJSON<Record<string, unknown>> {
  return {
    "~standard": {
      version: 1,
      vendor: "powerlib",
      validate: (value) => ({ value: value as Record<string, unknown> }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  };
}
