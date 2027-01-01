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
      const isRepeated = group.every(({ text }) => text === group[0].text);
      const inFull = isRepeated || group.length > 3 ? group.slice(0, 1) : group;
      const messages = inFull.map(({ label, text }) => `${label}: ${text}`);
      const start = isRepeated ? "The same goes for" : "Others have the same problem, some with other values:";
      messages[messages.length - 1] += andOthers(start, group.slice(inFull.length).map(({ label }) => label));
      return messages;
    });
  }
}

/** Collects usual values that stand in for missing data, and the equipment that each one is for. */
export class Assumptions {
  readonly #labels = new Map<string, string[]>();

  /** The value ends with a comma, and the equipment follows. */
  add(value: string, label: string): void {
    const labels = this.#labels.get(value);
    if (labels === undefined) this.#labels.set(value, [label]);
    else labels.push(label);
  }

  get messages(): string[] {
    return [...this.#labels].map(([value, labels]) => `${value} for ${shortList(labels)}.`);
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
