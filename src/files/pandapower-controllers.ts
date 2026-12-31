import { isObject } from "../network/grid-json.ts";
import { contentOf, numberIn, type Row, type Tables } from "./pandapower-tables.ts";
import type { Taps } from "./pandapower-taps.ts";
import { parseJson } from "./parse-json.ts";

/** What a controller in the file does with the taps of one transformer, in the fields of powerlib. */
export interface TapControl {
  readonly controlSide: unknown;
  readonly vmLowerPu: number;
  readonly vmUpperPu: number;
}

/** pandapower has many kinds of controllers. This one moves taps step by step, as real ones do. */
export const isTapControl = (row: Row): boolean => objectIn(row)._class === "DiscreteTapControl";
/** This one sets values over time. */
export const isConstControl = (row: Row): boolean => objectIn(row)._class === "ConstControl";
/** And this one the reactive power of inverters. pandapower does not save the points of their curve. */
export const isInverterControl = (row: Row): boolean => objectIn(row)._class === "DERController";

/** Before version 2.2, the column had another name. */
const objectIn = ({ object, controller }: Row): Record<string, unknown> => {
  const saved = object ?? controller;
  return isObject(saved) ? saved : {};
};

/** The values that a controller holds. */
export function stateOf(row: Row): Record<string, unknown> {
  const saved = contentOf(objectIn(row));
  return isObject(saved._state) ? saved._state : saved;
}

/** What the controllers in service do, by the table and number of the transformer, such as "trafo 3". */
export function readTapControls(tables: Tables): ReadonlyMap<string, TapControl> {
  const found = new Map<string, TapControl>();
  for (const row of tables.rows("controller")) {
    if (row.in_service === false || !isTapControl(row)) continue;
    const values = stateOf(row);
    /** The first of these that is there. Older versions have other names for the same. */
    const valueOf = (...names: string[]): unknown =>
      plain(names.map((name) => values[name] ?? undefined).find((value) => value !== undefined));
    const table = valueOf("element", "trafotable") ?? (valueOf("trafotype") === "3W" ? "trafo3w" : "trafo");
    const numbers = [valueOf("element_index", "transformer_index", "tid")].flat();
    const [lower, upper] = [valueOf("vm_lower_pu", "u_lower"), valueOf("vm_upper_pu", "u_upper")];
    numbers.forEach((number, i) => {
      const limit = (value: unknown): number => numberIn(plain(Array.isArray(value) ? value[i] : value));
      const control = { controlSide: valueOf("side"), vmLowerPu: limit(lower), vmUpperPu: limit(upper) };
      found.set(`${table} ${plain(number)}`, control);
    });
  }
  return found;
}

/** Numbers and lists can be saved as objects of numpy or pandas, and a list of numpy can hold such objects as well. */
export function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (!isObject(value) || !("_object" in value)) return value;
  const { _object: content } = value;
  return plain(typeof content === "string" ? parseJson(content) : content);
}

/** Whether taps can move by themselves in powerlib. They need a range, and steps of the same size that change the voltage. */
export function canMove({ fields = {}, fixed }: Taps, { vmLowerPu, vmUpperPu }: TapControl): boolean {
  const { tapMin, tapMax, tapStepPercent, tapStepDegree = 0 } = fields;
  const turnsMostly = Math.abs(Math.cos((Number(tapStepDegree) * Math.PI) / 180)) < 0.1;
  const isComplete = [tapMin, tapMax, tapStepPercent].every((value) => value !== undefined);
  return fixed === undefined && isComplete && !turnsMostly && vmLowerPu < vmUpperPu;
}
