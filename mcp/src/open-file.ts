import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { ToolError } from "./tool.ts";

const LARGEST_MB = 100;

/** Which files an argument can name. */
export interface FileKind {
  /** The argument. */
  readonly field: string;
  readonly ending: RegExp;
  /** Goes after the name of the argument if the file has another ending. */
  readonly explained: string;
  /** Files that belong in another argument, and what to say about them. */
  readonly elsewhere?: { readonly ending: RegExp; readonly explained: string };
  /** Such as "~/Documents/grid.json". */
  readonly example: string;
}

/**
 * Reads the one file that a model asks for. A web page could trick the model into asking for a file that is private. So this
 * only opens files that end like those for powerlib. If something else is in there, no answer may repeat it.
 */
export function openFile(given: string, { field, ending, explained, elsewhere, example }: FileKind): { text: string; name: string } {
  // Windows puts quotation marks around a path that somebody copies.
  const wanted = given.trim().replace(/^(["'])(.*)\1$/, "$2");
  // Opening a network path on Windows would sign in to that computer.
  if (/^\s*[\\/]{2}/.test(wanted)) throw new ToolError(`${field} cannot be a network path. Copy the file to this computer first.`);
  const path = resolve(wanted.replace(/^~(?=[\\/])/, () => homedir()));
  if (!ending.test(path)) throw new ToolError(`${field} ${explained}${elsewhere?.ending.test(path) ? ` ${elsewhere.explained}` : ""}`);
  const found = attempt(path, example, () => statSync(path));
  if (!found.isFile()) throw new ToolError(`${path} is not a file.`);
  if (found.size > LARGEST_MB * 1e6) throw new ToolError(`${path} is larger than ${LARGEST_MB} MB.`);
  return { text: decode(attempt(path, example, () => readFileSync(path))), name: basename(path) };
}

/** Reads UTF-8, UTF-16 with a mark at the start, and what Windows writes in western Europe. */
function decode(bytes: Uint8Array): string {
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (first === 0xfe && second === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function attempt<T>(path: string, example: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new ToolError(`There is no file ${path}. Use the path as the user gave it, such as ${example}.`);
    }
    if (code === "EACCES" || code === "EPERM") {
      const where = "System Settings, Privacy & Security, Files and Folders";
      const hint = process.platform === "darwin" ? ` On a Mac, the user can allow this app to use the folder in ${where}.` : "";
      throw new ToolError(`This app is not allowed to open ${path}.${hint}`);
    }
    throw new ToolError(`${path} cannot be opened (${code}).`);
  }
}
