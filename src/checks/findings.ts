import { listed } from "../network/names.ts";

/** Collects what was found, and shortens findings that say the same about different equipment. */
export class Findings {
  readonly #groups = new Map<string, Array<{ label: string; text: string }>>();

  /** Findings with the same rule count as saying the same. */
  add(rule: string, label: string, text: string): void {
    const group = this.#groups.get(rule);
    if (group) group.push({ label, text });
    else this.#groups.set(rule, [{ label, text }]);
  }

  get messages(): string[] {
    return [...this.#groups.values()].flatMap((group) => {
      const messages = group.map(({ label, text }) => `${label}: ${text}`);
      const [{ text: inFull }, ...more] = group;
      const labels = (isSame: boolean): string[] => more.filter(({ text }) => (text === inFull) === isSame).map(({ label }) => label);
      const [same, others] = [labels(true), labels(false)];
      if (others.length > 0 && group.length <= 3) return messages;
      // Without this difference, a model twice took the values of the first one for those of all.
      const withOthers = andOthers("Others have the same problem with other values:", others);
      return [`${messages[0]}${andOthers("The same goes for", same)}${withOthers}`];
    });
  }
}

/** A usual value that stands in for missing data. It ends with a comma, because the equipment follows, and then maybe a hint. */
export type Assumed = string | readonly [value: string, hint: string];

/** Collects usual values that stand in for missing data, and the equipment that each one is for. */
export class Assumptions {
  readonly #groups = new Map<string, { labels: string[]; hints: readonly string[] }>();

  add(assumed: Assumed, label: string): void {
    const [value, ...hints] = typeof assumed === "string" ? [assumed] : assumed;
    const group = this.#groups.get(value);
    if (group === undefined) this.#groups.set(value, { labels: [label], hints });
    else group.labels.push(label);
  }

  get messages(): string[] {
    return [...this.#groups].map(([value, { labels, hints }]) => [`${value} for ${shortList(labels)}.`, ...hints].join(" "));
  }
}

/** The first sentence of a warning without its numbers. If that is the same, the warnings say the same. */
export const gistOf = (warning: string): string => withoutNumbers(/^(?:"[^"]*"|[^".]|\.(?! ))*/.exec(warning)![0]);
/** Numbers inside of names stay. */
export const withoutNumbers = (text: string): string =>
  text.replace(/"[^"]*"|\d+(?:[.,]\d+)*/g, (part) => (part.startsWith('"') ? part : "#"));

/** The start must not sound as if the others had the same values, unless they have. */
export const andOthers = (start: string, labels: readonly string[]): string =>
  labels.length === 0 ? "" : ` ${start} ${shortList(labels)}.`;

/** Names the first few and counts the rest. */
export const shortList = (labels: readonly string[], most = 6): string =>
  listed(labels.length > most ? [...labels.slice(0, most - 1), `${labels.length - most + 1} more`] : labels);

/** A calculated number, short enough to read. */
export const short = (value: number): string => value.toLocaleString("en-US", { maximumSignificantDigits: 3 });

/** A given number in another unit, without the noise of floating point. */
export const converted = (value: number, factor: number): string => String(Number((value * factor).toPrecision(6)));

/** What to say about an energy that is so small that somebody probably converted kWh twice. */
export function convertedTwice(field: string, mwh: number, when = ""): string {
  const [inKwh, probableKwh] = [1000, 1e6].map((factor) => converted(mwh, factor));
  return `${field} is ${mwh}, which is only ${inKwh} kWh${when}. It is in MWh, so ${probableKwh} kWh is ${inKwh}.`;
}
