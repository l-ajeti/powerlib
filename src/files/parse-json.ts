import { NetworkError } from "../network/errors.ts";

/** Parses JSON, also with NaN and Infinity, which Python writes. The message never repeats what is in the file. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (/\b(NaN|Infinity)\b/.test(text)) {
      try {
        return JSON.parse(withoutNaN(text));
      } catch {
        // The first error says more.
      }
    }
    const position = /position (\d+)/.exec((error as Error).message)?.[1];
    const line = position === undefined ? "" : ` The first mistake is in line ${text.slice(0, Number(position)).split("\n").length}.`;
    throw new NetworkError(`The file is not valid JSON.${line}`);
  }
}

/** Replaces NaN and Infinity by null, except inside of text. */
function withoutNaN(text: string): string {
  const parts: string[] = [];
  let at = 0;
  while (at < text.length) {
    const quote = text.indexOf('"', at);
    const start = quote < 0 ? text.length : quote;
    let end = start + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
    parts.push(text.slice(at, start).replace(/-?\b(NaN|Infinity)\b/g, "null"), text.slice(start, end + 1));
    at = end + 1;
  }
  return parts.join("");
}
