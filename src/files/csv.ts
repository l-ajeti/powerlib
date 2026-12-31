import { clean } from "./grid-draft.ts";
import { isDate, isTimeOfDay } from "./times.ts";

/** A text file with a time at the start of each line, and values behind it. */
export interface TimeTable {
  /** All lines from the first one with values to the last one, cut into cells. */
  readonly rows: ReadonlyArray<readonly string[]>;
  /** Which cells have the time. A date and a time of day can be apart. */
  readonly timeColumns: readonly number[];
  /** The other columns that can have values, and what stands above them. */
  readonly columns: ReadonlyArray<{ readonly place: number; readonly heading: string }>;
  /** The lines before and after that. */
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/** From the most to the least likely one, if several cut the lines equally well. A comma can also be in a number. */
const SEPARATORS = [";", "\t", "|", ","];
/** The time is in one of the first columns. */
const MOST_COLUMNS_BEFORE_TIME = 4;

/** Finds the times and values in a text file. Without any times, timeColumns is empty. Undefined if there are no values. */
export function readTimeTable(text: string): TimeTable | undefined {
  const lines = joinQuoted(text.split(/\r\n|\n|\r/)).filter((line) => /[^\s;,|]/.test(line));
  const separator = findSeparator(lines.slice(0, 400));
  const cut = (line: string): string[] => cellsOf(line, separator);

  const start = findStart(lines, cut);
  if (start === undefined) return undefined;
  const { first, timeColumns } = start;
  const isRow = (line: string): boolean =>
    timeColumns.length > 0 ? isTimeIn(cut(line), timeColumns[0]) : cut(line).every(isNumberOrEmpty);
  let end = lines.length;
  while (end > first && !isRow(lines[end - 1])) end--;
  const rows = lines.slice(first, end).map(cut);

  // Some programs leave out empty cells at the end of a line.
  const width = rows.slice(0, 100).reduce((most, { length }) => Math.max(most, length), 0);
  // Other columns with times, such as the end of each step, have no values.
  const others = Array.from({ length: width }, (_, place) => place).filter((place) => !isTimeIn([rows[0][place] ?? ""], 0));
  // In front of the time is usually a number for the line or the meter.
  const behind = others.filter((place) => place > (timeColumns[0] ?? -1));
  const places = behind.length > 0 ? behind : others;
  const headings = headingsIn(lines.slice(0, first).map(cut), width, places);
  const columns = places.map((place) => ({ place, heading: headings[place] ?? "" }));
  return { rows, timeColumns, columns, before: lines.slice(0, first), after: lines.slice(end) };
}

/** Quotation marks can enclose a cell with a line break in it. */
function joinQuoted(lines: string[]): string[] {
  const isHalf = (line: string): boolean => line.includes('"') && line.split('"').length % 2 === 0;
  if (!lines.some(isHalf)) return lines;
  const joined: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    // More than a few lines are no cell, but a mistake.
    const more = isHalf(lines[i]) ? lines.slice(i + 1, i + 6).findIndex(isHalf) + 1 : 0;
    joined.push(lines.slice(i, i + more + 1).join(" "));
    i += more;
  }
  return joined;
}

/** Finds what cuts most lines with a time into the same number of cells. Without any times, all lines count. */
function findSeparator(lines: readonly string[]): string {
  const hasTime = (cells: readonly string[]): boolean => timePlaceIn(cells) >= 0;
  for (const isWanted of [hasTime, () => true]) {
    const counts = SEPARATORS.map((separator) => {
      const howMany = new Map<number, number>();
      for (const line of lines) {
        const cells = cellsOf(line, separator);
        if (cells.length > 1 && isWanted(cells)) howMany.set(cells.length, (howMany.get(cells.length) ?? 0) + 1);
      }
      return Math.max(0, ...howMany.values());
    });
    const most = Math.max(...counts);
    if (most > 1) return SEPARATORS[counts.indexOf(most)];
  }
  return "";
}

function cellsOf(line: string, separator: string): string[] {
  if (separator === "") return [line.replaceAll('"', "").trim()];
  if (!line.includes('"')) return line.split(separator).map((cell) => cell.trim());
  const cells: string[] = [];
  let [cell, isQuoted] = ["", false];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') {
      // Two of them inside of a cell stand for one.
      if (isQuoted && line[i + 1] === '"') cell += line[i++];
      else isQuoted = !isQuoted;
    } else if (line[i] === separator && !isQuoted) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += line[i];
    }
  }
  return [...cells, cell.trim()];
}

const isNumberOrEmpty = (cell: string): boolean => /^[+-]?[\d.,\s]*(?:e[+-]?\d+)?$/i.test(cell);
const isTimeIn = (cells: readonly string[], place: number): boolean =>
  isDate(cells[place] ?? "", cells[place + 1]) || isTimeOfDay(cells[place] ?? "");
const timePlaceIn = (cells: readonly string[]): number =>
  cells.slice(0, MOST_COLUMNS_BEFORE_TIME + 1).findIndex((_, place) => isTimeIn(cells, place));

/** Finds the first line with values. Its time has to be in the same place as in the next line. */
function findStart(lines: readonly string[], cut: (line: string) => string[]): { first: number; timeColumns: number[] } | undefined {
  for (let first = 0; first + 1 < lines.length; first++) {
    const cells = cut(lines[first]);
    const place = timePlaceIn(cells);
    if (place < 0 || !isTimeIn(cut(lines[first + 1]), place)) continue;
    const isApart = !isTimeOfDay(cells[place]) && isTimeOfDay(cells[place + 1] ?? "");
    return { first, timeColumns: isApart ? [place, place + 1] : [place] };
  }
  const isNumbers = (line: string): boolean => cut(line).every(isNumberOrEmpty);
  const first = lines.findIndex((line, i) => isNumbers(line) && isNumbers(lines[i + 1] ?? line));
  return first < 0 ? undefined : { first, timeColumns: [] };
}

/** What stands above each column. Units can have a line of their own, below the names. */
function headingsIn(before: string[][], width: number, places: readonly number[]): string[] {
  /** A line may only have names for the values, but not for the time. */
  const align = (cells: string[]): string[] => (cells.length === width - 1 ? ["", ...cells] : cells);
  const isHeading = (cells: string[] | undefined): cells is string[] => cells !== undefined && cells.length >= width - 1;
  const [above, last] = [before.at(-2), before.at(-1)];
  if (!isHeading(last)) return [];
  const headings = align(last).map(clean);
  const isUnit = (cell: string): boolean => /^[[(]?(?:[kmg]?wh?|[km]?varh?|%)[\])]?$/i.test(cell);
  const given = places.map((place) => headings[place] ?? "").filter((heading) => heading !== "");
  if (given.length === 0 || !given.every(isUnit) || !isHeading(above)) return headings;
  const names = align(above).map(clean);
  return headings.map((unit, place) => (names[place] ? `${names[place]} (${unit.replace(/[[\]()]/g, "")})` : unit));
}
