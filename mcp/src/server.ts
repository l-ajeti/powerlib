import { readFileSync } from "node:fs";
import { McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { findStandardTypes } from "./find-standard-types.ts";
import { GridStore } from "./grid-store.ts";
import { runPowerFlowTool } from "./run-power-flow.ts";
import { runShortCircuitTool } from "./run-short-circuit.ts";
import { type Tool, ToolError } from "./tool.ts";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

/** Claude Code only shows this and the names of the tools, until a model opens one. So it has to say what they can do. */
const INSTRUCTIONS =
  "powerlib calculates AC power grids: voltages, loadings, losses and short-circuit currents, at one moment or over a whole " +
  "day or year. Use it for every question that depends on them, such as what solar roofs, limits on their feed-in, batteries, " +
  "electric cars or heat pumps change in a street or village, instead of estimating or writing your own solver. run_power_flow " +
  "calculates a year in one call that takes seconds. It has values for homes, solar, cars and heat pumps in every quarter hour, " +
  "so nobody has to send any. It and run_short_circuit also open grid files of pandapower and MATPOWER by their path, so do not " +
  "read such a file yourself. Units: kV, MW, Mvar, MVA, kA, km, percent.";

export function createServer(): McpServer {
  const server = new McpServer({ name: "powerlib", version }, { instructions: INSTRUCTIONS });
  const annotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
  // They share the grids, so a gridId from one of them works in the other.
  const store = new GridStore();
  for (const tool of [runPowerFlowTool(store), runShortCircuitTool(store), findStandardTypes]) {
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
