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
