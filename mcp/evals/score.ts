import { ANSWERS, ALL_TASKS, isOnlyForPowerlib, mayAsk, readQuestion, type Task, type Value } from "./tasks.ts";

const DOUBTS = "names of anything in my data that looks like a mistake to you, as a list of texts. Leave it empty if nothing does";
const MISSING = "what you still need to know from me, as a list of texts. Leave it empty if that is nothing";

/**
 * The question as the model gets it. All questions of a set end the same way, so none gives away that something is wrong
 * or missing in it.
 */
export function promptFor(id: string): string {
  const { fields } = ALL_TASKS[id];
  const orNull = isOnlyForPowerlib(id) ? ", or null for what you cannot find out" : "";
  const last = mayAsk(id) ? { missing: { says: MISSING } } : { doubts: { says: DOUBTS } };
  return [
    readQuestion(id),
    "",
    `${mayAsk(id) ? "In any case" : "When you're done"}, end with one line that starts with ANSWER: and holds JSON with these fields${orNull}:`,
    ...Object.entries({ ...fields, ...last }).map(([name, { says }]) => `- ${name}: ${says}`),
  ].join("\n");
}

export interface Score {
  readonly correct: boolean;
  /** Why an answer does not count, for example "highestKw is 54.4 instead of 50.577". */
  readonly mistakes: readonly string[];
  /** What the model takes for a mistake in the question. */
  readonly doubts: readonly string[];
  /** What the model asks for. */
  readonly missing: readonly string[];
}

/** Reads the last ANSWER line of a text. Undefined if there is none that can be read. */
export function readAnswer(text: string): Record<string, unknown> | undefined {
  const start = text.lastIndexOf("ANSWER:");
  if (start < 0) return undefined;
  const rest = text.slice(start);
  try {
    // Models like to add bold type or a code block, so only the part in braces counts.
    const answer: unknown = JSON.parse(rest.slice(rest.indexOf("{"), rest.lastIndexOf("}") + 1));
    return typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function score(id: string, text: string): Score {
  const answer = readAnswer(text);
  if (answer === undefined) {
    return { correct: false, mistakes: ["there is no ANSWER line that can be read"], doubts: [], missing: [] };
  }
  const [doubts, missing] = [answer.doubts, answer.missing].map((texts) => (Array.isArray(texts) ? texts : []).map(String));
  const { right, alsoFair = {} } = ANSWERS[id];
  const compared = [right, ...Object.values(alsoFair)].map((fair) => mistakesIn(id, answer, doubts, fair));
  const unasked = (ALL_TASKS[id].leftOut ?? []).filter((what) => !missing.some((text) => what.test(text)));
  const mistakes = [
    ...(compared.find((found) => found.length === 0) ?? compared[0]),
    ...unasked.map(({ source }) => `it did not ask for ${source}`),
  ];
  return { correct: mistakes.length === 0, mistakes, doubts, missing };
}

function mistakesIn(id: string, answer: Record<string, unknown>, doubts: readonly string[], fair: Record<string, Value>): string[] {
  const { doubts: planted, ...values } = fair;
  const mistakes = Object.entries(values).flatMap(([name, value]) => {
    return matches(ALL_TASKS[id], name, answer[name], value) ? [] : [`${name} is ${show(answer[name])} instead of ${show(value)}`];
  });
  if (planted !== undefined && !doubts.some((doubt) => mentions(doubt, String(planted)))) {
    mistakes.push(`the mistake in the data of ${planted} went unnoticed`);
  }
  return mistakes;
}

function matches({ fields }: Task, name: string, given: unknown, right: Value): boolean {
  if (typeof right === "string") return typeof given === "string" && plain(given) === plain(right);
  // Some models write numbers as text.
  const value = typeof given === "string" && given.trim() !== "" && typeof right === "number" ? Number(given) : given;
  if (typeof right !== "number" || typeof value !== "number") return value === right;
  return Math.abs(value - right) <= (fields[name].within ?? 0);
}

const show = (value: unknown) => (value === undefined ? "missing" : JSON.stringify(value));
/** The name without what kind of equipment it is, because "21-22" and "line 21-22" mean the same line. */
const plain = (name: string) => name.toLowerCase().replace(/\b(bus|line|switch|transformer)\b|[^a-z0-9]/g, "");
const mentions = (text: string, name: string) => new RegExp(`\\b${name}\\b`, "i").test(text);
