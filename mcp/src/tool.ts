import { NetworkError } from "powerlib";

/** A tool that a model can call. */
export interface Tool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** JSON Schema of the arguments. */
  readonly inputSchema: { readonly properties: Readonly<Record<string, unknown>>; readonly [keyword: string]: unknown };
  /** Returns the answer as text. */
  run(args: Record<string, unknown>): string;
}

/** Something the model can correct. It gets the message as the answer. */
export class ToolError extends Error {}

/** Does something that fails with a NetworkError if the grid has a mistake, and explains it to the model. */
export function correctable<T>(action: () => T, explain: (mistakes: string) => string): T {
  try {
    return action();
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    throw new ToolError(explain(error.message.replace(/^/gm, "- ")));
  }
}
