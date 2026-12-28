import { NetworkError } from "../network/errors.ts";

/** What a formula gives for a row, and for one of the columns that it is assigned to. */
type Formula = (row: number, column: number) => number;

/** A table is only read once somebody asks for it, because the largest ones in grid files are about costs. */
interface Table {
  /** Where it starts in the code. */
  readonly start: number;
  readonly source: string;
  rows?: number[][];
}

const CONSTANTS = { pi: Math.PI, Inf: Infinity, inf: Infinity };
const { sqrt, abs, sin, cos, tan, asin, acos, atan } = Math;
const FUNCTIONS = new Map(Object.entries({ sqrt, abs, sin, cos, tan, asin, acos, atan }));

/** Columns of a table, in all rows or in one of them, as in mpc.bus(:, [PD, QD]), mpc.bus(:, 3:4) or mpc.bus(1, PD). */
const COLUMNS = /([\w.]+)\(\s*(:|\w+)\s*,\s*(?:\[([\w\s,]+)\]|(\w+)(?:\s*:\s*(\w+))?)\s*\)/;
const isColumns = new RegExp(`^${COLUMNS.source}$`);
const TOKENS = new RegExp(`${COLUMNS.source}|(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?|[a-zA-Z][\\w.]*|\\.[*/^]|\\S`, "g");

const wordsIn = (list: string): string[] => list.split(/[\s,]+/).filter((word) => word !== "");

/**
 * The values that a MATLAB file gives to its variables.
 *
 * It understands tables, and the little code that is usual in grid files, such as converting a column from kW to MW.
 * Anything else is refused, because without it the grid would be a different one.
 */
export class MatlabFile {
  readonly #code: string;
  readonly #texts: string[] = [];
  readonly #values = new Map<string, number | Table | string[]>(Object.entries(CONSTANTS));
  /** Where the statement starts that is being read. */
  #start = 0;

  /** The lists are what some functions return: constants, which the code can give names of its own. */
  constructor(text: string, lists: Record<string, Record<string, number>>) {
    this.#code = this.#withoutComments(text);
    const statements = statementsOf(this.#code);
    for (let i = 0; i < statements.length; i++) {
      const { start, source } = statements[i];
      this.#start = start;
      if (/^(function\b.*|return|end)$/s.test(source)) continue;
      if (source === "define_constants") {
        for (const list of Object.values(lists)) this.#name(Object.keys(list), list);
      } else if (/^if\b/.test(source)) {
        if (this.#number(source.slice(2)) !== 0) continue;
        const end = statements.findIndex((other, j) => j > i && other.source === "end");
        const skipped = statements.slice(i + 1, end);
        if (end < 0 || skipped.some((other) => /^(if|else|elseif|for|while|switch|try)\b/.test(other.source))) this.#fail();
        i = end;
      } else {
        this.#assign(source, lists);
      }
    }
  }

  /** The names of all tables, of numbers or of texts. */
  get tables(): string[] {
    return [...this.#values].filter(([, value]) => typeof value === "object").map(([name]) => name);
  }

  /** The rows of a table of numbers, or undefined if there is none with this name. */
  table(name: string): number[][] | undefined {
    const table = this.#values.get(name);
    if (typeof table !== "object" || Array.isArray(table)) return undefined;
    table.rows ??= Array.from(table.source.matchAll(/[^;\n]+/g), ({ 0: row, index }) => {
      this.#start = table.start + index;
      return wordsIn(row).map((word) => (Number.isNaN(Number(word)) ? this.#number(word) : Number(word)));
    }).filter((row) => row.length > 0);
    return table.rows;
  }

  number(name: string): number | undefined {
    const value = this.#values.get(name);
    return typeof value === "number" ? value : undefined;
  }

  texts(name: string): string[] | undefined {
    const value = this.#values.get(name);
    return Array.isArray(value) ? value : undefined;
  }

  /** Takes out comments, and puts numbers in the place of texts, so that they cannot be mistaken for code. */
  #withoutComments(text: string): string {
    const withoutBlocks = text
      .replace(/\r\n?/g, "\n")
      .replace(/^[ \t]*%\{[ \t]*\n[^]*?\n[ \t]*%\}[ \t]*$/gm, (block) => block.replace(/[^\n]/g, ""));
    // An apostrophe right after a name or a bracket is no text, but turns a table around.
    const pieces = /(?<![\w)\]}'.])'((?:[^'\n]|'')*)'|"([^"\n]*)"|%[^\n]*|\.\.\.[^\n]*\n/g;
    return withoutBlocks.replace(pieces, (found, single?: string, double?: string) => {
      const content = single?.replaceAll("''", "'") ?? double;
      if (content !== undefined) return `'${this.#texts.push(content) - 1}'`;
      // Code that goes on in the next line still counts as two lines, for the number in a message.
      return found.startsWith("%") ? "" : "\r";
    });
  }

  #assign(statement: string, lists: Record<string, Record<string, number>>): void {
    const equals = statement.indexOf("=");
    const [target, source] = [statement.slice(0, Math.max(0, equals)).trim(), statement.slice(equals + 1).trim()];
    if (/^[a-zA-Z][\w.]*$/.test(target)) {
      if (/^\[[^]*\]$/.test(source)) {
        this.#values.set(target, { start: this.#start + statement.indexOf("[") + 1, source: source.slice(1, -1) });
      } else if (/^(\{[^]*\}'?|'\d+')$/.test(source)) {
        this.#values.set(target, Array.from(source.matchAll(/'(\d+)'/g), ([, i]) => this.#texts[Number(i)]));
      } else {
        this.#values.set(target, this.#number(source));
      }
    } else if (/^\[[\w\s,]+\]$/.test(target) && Object.hasOwn(lists, source)) {
      this.#name(wordsIn(target.slice(1, -1)), lists[source]);
    } else {
      this.#assignColumns(target, this.#formula(source));
    }
  }

  #name(names: string[], list: Record<string, number>): void {
    const values = Object.values(list);
    if (names.length > values.length) this.#fail();
    names.forEach((name, i) => this.#values.set(name, values[i]));
  }

  #assignColumns(target: string, formula: Formula): void {
    const { rows, only, columns } = this.#columns(target);
    const chosen = only === undefined ? [...rows.keys()] : [only];
    // All values first, because a formula can use the columns that it changes.
    const values = chosen.map((i) => columns.map((_, j) => formula(i, j)));
    chosen.forEach((row, i) =>
      columns.forEach((column, j) => {
        if (Number.isNaN(values[i][j]) || rows[row]?.[column] === undefined) this.#fail();
        rows[row][column] = values[i][j];
      }),
    );
  }

  /** A formula for a single number. */
  #number(source: string): number {
    const number = this.#formula(source)(NaN, 0);
    return Number.isNaN(number) ? this.#fail() : number;
  }

  /** The rows of a table, the number of the only one that is meant if it is not all of them, and the columns. */
  #columns(reference: string): { rows: number[][]; only: number | undefined; columns: number[] } {
    const [, name, row, several, first, last] = isColumns.exec(reference) ?? [];
    const start = this.#start;
    const rows = name === undefined ? undefined : this.table(name);
    this.#start = start;
    if (rows === undefined) return this.#fail();
    const columns = wordsIn(several ?? first).map((column) => this.#number(column) - 1);
    for (const end = last === undefined ? -1 : this.#number(last) - 1; columns.at(-1)! < end; ) columns.push(columns.at(-1)! + 1);
    return { rows, only: row === ":" ? undefined : this.#number(row) - 1, columns };
  }

  /** Understands numbers, names, columns, a few functions, + - * / ^ and parentheses. */
  #formula(source: string): Formula {
    const tokens = source.match(TOKENS) ?? [];
    let next = 0;
    const take = (...wanted: string[]): string | undefined => (wanted.includes(tokens[next]) ? tokens[next++] : undefined);

    const chain = (operators: Record<string, (a: number, b: number) => number>, operand: () => Formula) => (): Formula => {
      const signs = Object.keys(operators).flatMap((sign) => [sign, `.${sign}`]);
      let left = operand();
      for (let sign = take(...signs); sign !== undefined; sign = take(...signs)) {
        const [a, b, operator] = [left, operand(), operators[sign.slice(-1)]];
        left = (row, column) => operator(a(row, column), b(row, column));
      }
      return left;
    };
    const inParentheses = (): Formula => {
      const inside = sum();
      return take(")") ? inside : this.#fail();
    };
    const single = (): Formula => {
      if (take("(")) return inParentheses();
      const token = tokens[next++] ?? this.#fail();
      const value = this.#values.get(token) ?? Number(token);
      if (typeof value === "number" && !Number.isNaN(value)) return () => value;
      if (isColumns.test(token)) {
        const { rows, only, columns } = this.#columns(token);
        return (i, j) => rows[only ?? i]?.[columns[columns.length === 1 ? 0 : j]] ?? NaN;
      }
      const call = FUNCTIONS.get(token);
      if (call === undefined || !take("(")) return this.#fail();
      const inside = inParentheses();
      return (row, column) => call(inside(row, column));
    };
    const power = chain({ "^": (a, b) => a ** b }, single);
    const signed = (): Formula => {
      const sign = take("-", "+");
      if (sign === undefined) return power();
      const value = signed();
      return sign === "+" ? value : (row, column) => -value(row, column);
    };
    const product = chain({ "*": (a, b) => a * b, "/": (a, b) => a / b }, signed);
    const sum: () => Formula = chain({ "+": (a, b) => a + b, "-": (a, b) => a - b }, product);

    const formula = sum();
    return next === tokens.length ? formula : this.#fail();
  }

  #fail(): never {
    const line = this.#code.slice(0, this.#start).split(/[\n\r]/).length;
    throw new NetworkError(
      `powerlib does not understand the MATLAB code in line ${line} of this file. In MATLAB or Octave, ` +
        "savecase('grid.m', loadcase('this file')) writes the same grid as plain tables, which powerlib can read.",
    );
  }
}

/** Splits code at every semicolon and at the end of every line, except inside of brackets. */
function statementsOf(code: string): Array<{ start: number; source: string }> {
  const statements: Array<{ start: number; source: string }> = [];
  let start = 0;
  let open = 0;
  const add = (end: number): void => {
    const source = code.slice(start, end);
    if (source.trim() !== "") statements.push({ start: start + source.search(/\S/), source: source.trim() });
    start = end + 1;
  };
  for (const { 0: mark, index } of code.matchAll(/[[({\])};\n]/g)) {
    if ("[({".includes(mark)) open++;
    else if ("])}".includes(mark)) open--;
    else if (open === 0) add(index);
  }
  add(code.length);
  return statements;
}
