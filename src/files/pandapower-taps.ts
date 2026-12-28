import { NetworkError } from "../network/errors.ts";
import { contentOf, numberIn, type Row, type Tables } from "./pandapower-tables.ts";

export interface Taps {
  /** Columns to use in place of those in the file. */
  readonly columns?: Record<string, unknown>;
  /** The fields of the tap changer, if it has an effect. */
  readonly fields?: Record<string, unknown>;
  /** Why the tap cannot be changed, if there is a reason. */
  readonly fixed?: string;
}

const OTHER_VALUES = "the tap cannot be changed, because the file has other values for each position.";

/** Reads the tap changer of a transformer in the table "trafo" or "trafo3w". */
export function readTaps(table: string, row: Row, tables: Tables): Taps {
  if (row.tap_dependency_table === true) return fromTable(row, tables);
  const [first, second] = (["tap", "tap2"] as const).flatMap(
    (prefix) => tapChanger(row, prefix, tables.hasColumn(table, `${prefix}_changer_type`)) ?? [],
  );
  if (second !== undefined) return combined(row, first, second);
  const columns = impedancesAtTap(row, tables);
  if (first === undefined) return { columns };
  const { side, position, neutral, isIdeal, percent, degrees } = first;
  if (isIdeal && percent !== 0) {
    const fixed = "the tap cannot be changed, because the steps are not equal.";
    return { columns, fields: fixedTap(side, position, effectOf(first)), fixed };
  }
  const isFixed = Object.keys(columns).length > 0;
  const [tapMin, tapMax] = isFixed ? [position, position] : [numberIn(row.tap_min), numberIn(row.tap_max)];
  const fields = {
    tapSide: side,
    tapNeutral: neutral,
    tapPos: position,
    ...(tapMin <= position && { tapMin }),
    ...(tapMax >= position && { tapMax }),
    ...(isIdeal ? { tapChangerType: "Ideal" } : { tapStepPercent: percent }),
    ...(degrees !== 0 && { tapStepDegree: degrees }),
  };
  return { columns, fields, ...(isFixed && { fixed: OTHER_VALUES }) };
}

/** The short-circuit voltages of both kinds of transformers, which can depend on the tap position. */
const IMPEDANCES = [
  "vk_percent", "vkr_percent", "vk_hv_percent", "vkr_hv_percent", "vk_mv_percent", "vkr_mv_percent", "vk_lv_percent",
  "vkr_lv_percent",
];

/** pandapower can look up everything about a tap position in a table. */
function fromTable(row: Row, tables: Tables): Taps {
  const { id_characteristic_table: id, tap_side: side, tap_pos: position } = row;
  const entry = tables.rows("trafo_characteristic_table").find((e) => e.id_characteristic === id && e.step === position);
  if (entry === undefined) throw new NetworkError(`the table in the file has no values for tap ${position}.`);
  const columns = Object.fromEntries(IMPEDANCES.filter((name) => name in entry).map((name) => [name, entry[name]]));
  if (side === undefined) return { columns, fixed: OTHER_VALUES };
  const effect = { ratio: numberIn(entry.voltage_ratio, 1), angle: numberIn(entry.angle_deg, 0) };
  return { columns, fields: fixedTap(side, Number(position), effect), fixed: OTHER_VALUES };
}

/** Until version 3, pandapower had curves for impedances that depend on the tap position. */
function impedancesAtTap(row: Row, tables: Tables): Record<string, number> {
  if (row.tap_dependent_impedance !== true) return {};
  const values: Record<string, number> = {};
  for (const column of IMPEDANCES) {
    const number = row[`${column}_characteristic`];
    if (number === undefined) continue;
    const curve = tables.rows("characteristic").find(({ index }) => index === number)?.object;
    const { x_vals: x, y_vals: y } = contentOf((curve ?? {}) as Record<string, unknown>) as Record<string, number[]>;
    const at = x?.indexOf(Number(row.tap_pos)) ?? -1;
    if (at < 0) throw new NetworkError(`the curve in the file has no point at tap ${row.tap_pos}.`);
    values[column] = y[at];
  }
  return values;
}

interface TapChanger {
  readonly side: unknown;
  readonly position: number;
  readonly neutral: number;
  /** Whether it only changes the angle. */
  readonly isIdeal: boolean;
  /** The size of a step. An ideal one has only one of the two. */
  readonly percent: number;
  readonly degrees: number;
}

/** The tap changer in the columns "tap_…" or "tap2_…", if it has an effect. */
function tapChanger(row: Row, prefix: "tap" | "tap2", hasType: boolean): TapChanger | undefined {
  const [side, position, neutral, type] = ["side", "pos", "neutral", "changer_type"].map((name) => row[`${prefix}_${name}`]);
  const [percent, degrees] = ["percent", "degree"].map((unit) => numberIn(row[`${prefix}_step_${unit}`], 0));
  if (side === undefined || position === undefined || neutral === undefined) return undefined;
  // Before pandapower 3, the steps say what kind it is.
  const isIdeal = hasType ? type === "Ideal" : percent === 0;
  if (isIdeal ? percent === 0 && degrees === 0 : percent === 0 || (hasType && type === undefined)) return undefined;
  if (isIdeal && percent !== 0 && degrees !== 0) {
    throw new NetworkError("the tap changer is ideal, so the steps can be in percent or in degrees, but not in both.");
  }
  return { side, position: Number(position), neutral: Number(neutral), isIdeal, percent, degrees };
}

/** What a tap changer does to the rated voltage of its winding: a factor, and an angle in degrees. */
interface Effect {
  readonly ratio: number;
  readonly angle: number;
}

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const toDegrees = (radians: number): number => (radians * 180) / Math.PI;

function effectOf({ position, neutral, isIdeal, percent, degrees }: TapChanger): Effect {
  const steps = position - neutral;
  // The steps of an ideal one in percent are chords, so each adds a slightly larger angle than the one before.
  if (isIdeal) return { ratio: 1, angle: degrees === 0 ? 2 * toDegrees(Math.asin((steps * percent) / 200)) : steps * degrees };
  const change = (steps * percent) / 100;
  const [real, imaginary] = [1 + change * Math.cos(toRadians(degrees)), change * Math.sin(toRadians(degrees))];
  return { ratio: Math.hypot(real, imaginary), angle: toDegrees(Math.atan2(imaginary, real)) };
}

/** A tap changer that has this effect at its present position, and no other position. */
function fixedTap(side: unknown, position: number, { ratio, angle }: Effect): Record<string, unknown> {
  const tap = { tapSide: side, tapPos: position, tapMin: position, tapMax: position };
  if (ratio === 1 && angle === 0) return { ...tap, tapNeutral: position };
  const [real, imaginary] = [ratio * Math.cos(toRadians(angle)) - 1, ratio * Math.sin(toRadians(angle))];
  const sign = real < 0 ? -1 : 1;
  return {
    ...tap,
    tapNeutral: position - 1,
    tapStepPercent: 100 * sign * Math.hypot(real, imaginary),
    tapStepDegree: toDegrees(Math.atan2(sign * imaginary, sign * real)),
  };
}

/** One tap changer in the place of two. */
function combined(row: Row, first: TapChanger, second: TapChanger): Taps {
  const fixed = "the tap cannot be changed, because there are two tap changers.";
  const [a, b] = [effectOf(first), effectOf(second)];
  if (first.side === second.side) {
    const effect = { ratio: a.ratio * b.ratio, angle: a.angle + b.angle };
    return { fields: fixedTap(first.side, first.position, effect), fixed };
  }
  // Moved to the high-voltage side. The one at the low voltage also counts for the impedances, which refer to that side.
  const [hv, lv] = first.side === "hv" ? [a, b] : [b, a];
  const effect = { ratio: hv.ratio / lv.ratio, angle: hv.angle - lv.angle };
  const scaled = (column: string, factor: number) => [column, numberIn(row[column]) * factor];
  const columns = Object.fromEntries([
    ...["vk_percent", "vkr_percent"].map((column) => scaled(column, lv.ratio ** 2)),
    ...["pfe_kw", "i0_percent"].map((column) => scaled(column, 1 / lv.ratio ** 2)),
  ]);
  return { columns, fields: fixedTap("hv", first.position, effect), fixed };
}
