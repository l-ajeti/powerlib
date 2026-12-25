/** Thrown when a network is described in a way that cannot be right, such as a line with no length. */
export class NetworkError extends Error {
  override readonly name = "NetworkError";
  /** Everything that is wrong, one problem each. The message lists the first ones. */
  readonly problems: readonly string[];

  constructor(problems: string | readonly string[]) {
    const all = typeof problems === "string" ? [problems] : problems;
    const shown = all.length > 20 ? [...all.slice(0, 20), `There are ${all.length - 20} more problems.`] : all;
    super(shown.join("\n"));
    this.problems = all;
  }
}
