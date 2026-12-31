import { NetworkError } from "../network/errors.ts";

type Sign = "." | ",";

export interface NumberReader {
  /** NaN if a cell is no number. */
  read(cell: string): number;
  /** Whether nothing in the file says if 1.200 is 1.2 or 1,200. */
  readonly isAmbiguous: boolean;
}

/** Finds out how a file writes numbers. Both 1,234.5 and 1.234,5 are common. */
export function numberReader(cells: Iterable<string>): NumberReader {
  let [decimal, isUnsure]: [Sign | undefined, Sign | undefined] = [undefined, undefined];
  for (const cell of cells) {
    const sign = decimalIn(cell);
    if (sign === undefined) continue;
    if (sign.isSure) {
      decimal = sign.sign;
      break;
    }
    isUnsure ??= sign.sign;
  }
  const point = decimal ?? isUnsure ?? ".";
  const { plain, grouped, other } = FORMS[point];
  return {
    isAmbiguous: decimal === undefined && isUnsure !== undefined,
    read(cell) {
      if (cell === "") return NaN;
      if (plain.test(cell)) return Number(point === "," ? cell.replace(",", ".") : cell);
      const joined = join(cell);
      if (grouped.test(joined)) return Number(joined.replaceAll(point === "," ? "." : ",", "").replace(",", "."));
      if (other.test(joined)) {
        throw new NetworkError(TWO_KINDS);
      }
      return NaN;
    },
  };
}

const TWO_KINDS =
  "Some numbers in the file have a decimal comma and others a decimal point, so it is not clear what they mean.";

const formsOf = (decimal: string, group: string): Record<"plain" | "grouped" | "other", RegExp> => ({
  plain: new RegExp(`^[+-]?(?:\\d+(?:\\${decimal}\\d*)?|\\${decimal}\\d+)(?:e[+-]?\\d+)?$`, "i"),
  grouped: new RegExp(`^[+-]?(?:\\d{1,3}(?:\\${group}\\d{3})+|\\d+)(?:\\${decimal}\\d+)?$`),
  other: new RegExp(`^[+-]?\\d*\\${group}\\d+$`),
});
const FORMS = { ".": formsOf(".", ","), ",": formsOf(",", ".") };

/** Without spaces and apostrophes between the thousands, and with a simple minus. */
const join = (cell: string): string => cell.replace(/[\s'’]/g, "").replace("−", "-");

/** What a number says about the sign in front of its decimals. In 1.200, the point may also separate thousands. */
function decimalIn(cell: string): { sign: Sign; isSure: boolean } | undefined {
  const joined = join(cell);
  const signs = joined.match(/[.,]/g);
  if (signs === null || !/^[+-]?[\d.,]+(?:e[+-]?\d+)?$/i.test(joined)) return undefined;
  const last = signs.at(-1) as Sign;
  if (signs.length === 1) return { sign: last, isSure: !/^[+-]?[1-9]\d{0,2}[.,]\d{3}$/.test(joined) };
  // 1.234,5 or 1.234.567
  const sign = [last, last === "," ? "." : ","].find((sign) => FORMS[sign as Sign].grouped.test(joined));
  return sign === undefined ? undefined : { sign: sign as Sign, isSure: true };
}
