import { NetworkError } from "../network/errors.ts";
import { isObject } from "../network/grid-json.ts";
import type { Profiles } from "../profiles/profiles.ts";
import { splitUnit } from "../profiles/units.ts";
import { clean, type GridDraft } from "./grid-draft.ts";
import { isConstControl, plain, stateOf } from "./pandapower-controllers.ts";
import { capacityIn, contentOf, isTable, numberIn, type Row, type Tables } from "./pandapower-tables.ts";
import { type Steps, stepsFromCount, stepsFromText, stepsFromTimes } from "./steps.ts";

/** Values over time in a pandapower file. */
export interface FileProfiles {
  readonly profiles: readonly Profiles[];
  /** What loads and generators need to follow them, by their table and number, such as "load 3". */
  readonly fields: ReadonlyMap<string, object>;
  /** The numbers of the controllers that would set these values in pandapower. */
  readonly controllers: ReadonlySet<number>;
  readonly notes: readonly string[];
}

/** The tables whose power can follow values, and the columns that matter for it. */
const TABLES = ["load", "sgen", "gen", "storage"];
const VARIABLES = ["p_mw", "q_mvar", "scaling"];

/** pandapower does not have to know how long a step is. Most values over time are for quarter hours. */
const USUAL_STEP_MINUTES = 15;

type Read = (step: number) => number;

/** Finds the values that pandapower or SimBench would use to calculate the grid over time. */
export function readFileProfiles(net: Record<string, unknown>, tables: Tables, draft: GridDraft): FileProfiles {
  const { controllers, ...found } = readConstControls(tables, draft);
  // SimBench can also turn its values into controllers, which then say everything.
  return { controllers, ...(controllers.size > 0 ? found : readSimBench(net, tables, draft)) };
}

/** Values from controllers that set powers from a table (ConstControl with DFData). */
function readConstControls(tables: Tables, draft: GridDraft): FileProfiles {
  const controllers = new Set<number>();
  const columnsOf = new Map<string, Record<string, Column>>();
  // Every controller has its own copy of the table.
  const frames = new Map<unknown, Frame>();
  let first: Frame | undefined;
  for (const row of tables.rows("controller")) {
    if (row.in_service === false || !isConstControl(row)) continue;
    const { element, variable, element_index, profile_name, scale_factor, data_source } = stateOf(row);
    const saved = isObject(data_source) && data_source._class === "DFData" ? contentOf(data_source).df : undefined;
    if (!isObject(saved) || !TABLES.includes(String(element)) || !VARIABLES.includes(String(variable))) continue;
    controllers.add(row.index);
    const frame = frames.get(saved._object) ?? frameIn(saved, frames.size);
    frames.set(saved._object, frame);
    first ??= frame;
    const origin = { table: "controller", number: row.index, name: row.name };
    const leaveOut = (why: string): void => draft.note(origin, `left out. ${why}`);
    if (frame.problem !== undefined || !hasSameSteps(frame, first)) {
      leaveOut(frame.problem ?? "Its values are for other times than those of the controllers before.");
      continue;
    }
    const [names, factors] = [eachOf(profile_name), eachOf(scale_factor)];
    [plain(element_index)].flat().forEach((number, i) => {
      const [name, factor] = [names(i), numberIn(factors(i), 1)];
      const read = frame.column(name);
      if (read === undefined) return leaveOut(`Its table has no column "${clean(String(name))}".`);
      const label = `${element} ${number}`;
      const column = { key: `${frame.number} ${name} ${factor}`, name: String(name), read: (step: number) => read(step) * factor };
      columnsOf.set(label, { ...columnsOf.get(label), [String(variable)]: column });
    });
  }

  const rules = new Rules();
  const fields = new Map<string, object>();
  for (const table of TABLES) {
    for (const row of tables.rows(table)) {
      const columns = columnsOf.get(`${table} ${row.index}`);
      const isBattery = table === "storage" && capacityIn(row) !== undefined;
      if (columns !== undefined) fields.set(`${table} ${row.index}`, follow(rules, row, columns, isBattery));
    }
  }
  return { profiles: fields.size === 0 ? [] : [rules.finish(first!)], fields, controllers, notes: [] };
}

/** Values the way that SimBench saves them: tables of shares of p_mw and q_mvar, which the column profile refers to. */
function readSimBench(net: Record<string, unknown>, tables: Tables, draft: GridDraft): Omit<FileProfiles, "controllers"> {
  const fields = new Map<string, object>();
  const all = isObject(net.profiles) ? Object.values(net.profiles).filter(isTable).map(frameIn) : [];
  const frames = all.filter(({ steps }) => steps !== undefined);
  const rules = new Rules();
  for (const table of frames.length > 0 ? TABLES : []) {
    for (const row of tables.rows(table)) {
      if (row.profile === undefined) continue;
      const find = (name: string): Read | undefined =>
        frames.filter((frame) => hasSameSteps(frame, frames[0])).map((frame) => frame.column(name)).find((read) => read !== undefined);
      const isLoad = table === "load";
      const active = find(isLoad ? `${row.profile}_pload` : String(row.profile));
      if (active === undefined) {
        const text = `the file has no values for the profile "${clean(row.profile)}", so the power stays the same all the time.`;
        draft.note({ table, number: row.index, name: row.name }, text);
        continue;
      }
      const reactive = isLoad ? find(`${row.profile}_qload`) : undefined;
      const rule = { key: `${isLoad} ${row.profile}`, name: String(row.profile), active, isInMw: false, reactive, isInMvar: false };
      fields.set(`${table} ${row.index}`, { profile: rules.add(rule, numberIn(row.q_mvar, 0)) });
    }
  }
  const isProblem = all.length > 0 && frames.length === 0;
  return {
    profiles: fields.size === 0 ? [] : [rules.finish(frames[0])], fields,
    notes: isProblem ? [`The values over time in the file are left out. ${all[0].problem}`] : [],
  };
}

/** Values that something in a table of equipment gets over time. */
interface Column {
  /** The same if two of them have the same values. */
  readonly key: string;
  readonly name: string;
  readonly read: Read;
}

/** Works out which values equipment follows if some of its columns change over time. Returns what it needs for that. */
function follow(
  rules: Rules, row: Row, { p_mw: p, q_mvar: q, scaling }: Record<string, Column | undefined>, isBattery: boolean,
): object {
  const [pMw, qMvar, given] = [numberIn(row.p_mw, 0), numberIn(row.q_mvar, 0), numberIn(row.scaling, 1)];
  // The scaling in the file multiplies everything. If it is 0, such as after a calculation that ended at night, the values
  // have to say it all.
  const isOff = scaling !== undefined && given === 0;
  const share: Read = (step) => (scaling === undefined ? 1 : scaling.read(step) / (isOff ? 1 : given));
  // Batteries have no scaling, so it has to be in the values.
  const inValues = isBattery && !isOff ? given : 1;
  const [isInMw, isInMvar] = [p !== undefined || isOff, q !== undefined || isOff];
  const active: Read = (step) => (isInMw ? (p?.read(step) ?? pMw) * inValues : 1) * share(step);
  const reactive: Read = (step) => (isInMvar ? (q?.read(step) ?? qMvar) * inValues : 1) * share(step);
  const isConstant = !isInMvar && scaling === undefined;
  const key = [p?.key, q?.key, scaling?.key, scaling && given, isOff && [pMw, qMvar], inValues].join(" / ");
  const rule = { key, name: (p ?? scaling ?? q)!.name, active, isInMw, isInMvar };
  // Without a power of its own, only the scaling changes, and that keeps the ratio of the two.
  const profile = rules.add({ ...rule, reactive: isConstant ? undefined : isInMw || isInMvar ? reactive : active }, qMvar);
  return { profile, ...(isOff && { pMw: 0, qMvar: 0, ...(!isBattery && { scaling: 1 }) }) };
}

/** What the power of some equipment follows. */
interface Rule {
  /** The same for everything that follows the same values in the same way. */
  readonly key: string;
  readonly name: string;
  readonly active: Read;
  /** Whether it takes the place of p_mw, and does not multiply it. */
  readonly isInMw: boolean;
  /** The same as active if the ratio of the two stays the same. Without any, the reactive power is constant. */
  readonly reactive: Read | undefined;
  readonly isInMvar: boolean;
}

/** Collects rules, and gives their values names that equipment can refer to. */
class Rules {
  readonly #rules = new Map<string, { readonly rule: Rule; readonly name: string; hasReactivePower: boolean }>();
  readonly #names = new Set<string>();

  /** Returns the name. */
  add(rule: Rule, qMvar: number): string {
    let entry = this.#rules.get(rule.key);
    if (entry === undefined) {
      const own = clean(splitUnit(rule.name).name) || "values";
      let name = own;
      for (let number = 2; this.#names.has(name); number++) name = `${own} ${number}`;
      this.#names.add(name);
      entry = { rule, name, hasReactivePower: false };
      this.#rules.set(rule.key, entry);
    }
    if (qMvar !== 0) entry.hasReactivePower = true;
    return entry.name;
  }

  finish({ steps }: Frame): Profiles {
    const { lineOf, calendar, notes } = steps!;
    const valuesOf = (read: Read): Float64Array => Float64Array.from(lineOf, (_, step) => read(step));
    const constant = valuesOf(() => 1);
    const [values, reactive]: Array<Record<string, Float64Array>> = [{}, {}];
    for (const { rule, name, hasReactivePower } of this.#rules.values()) {
      values[rule.isInMw ? `${name} (MW)` : name] = valuesOf(rule.active);
      if (rule.reactive === rule.active) continue;
      if (rule.reactive !== undefined) reactive[rule.isInMvar ? `${name} (Mvar)` : name] = valuesOf(rule.reactive);
      else if (hasReactivePower) reactive[name] = constant;
    }
    const isConstant = Object.values(reactive).includes(constant);
    return { values, ...calendar, reactive, notes: isConstant ? [...notes, ONLY_ACTIVE] : notes };
  }
}

const ONLY_ACTIVE =
  "Where the file only has values for the active power, the reactive power stays the same all the time, as in pandapower.";

/** A table with values for each step. */
interface Frame {
  readonly number: number;
  /** Undefined if there is a problem. */
  readonly steps: Steps | undefined;
  readonly problem: string | undefined;
  /** The values in a column, or undefined if there is none of that name. */
  column(name: unknown): Read | undefined;
}

function frameIn(saved: Record<string, unknown>, number: number): Frame {
  const { columns, index, data } = contentOf(saved);
  const nothing = { number, steps: undefined, column: () => undefined };
  if (!Array.isArray(columns) || !Array.isArray(index) || !Array.isArray(data)) {
    return { ...nothing, problem: "Its values are in a layout that powerlib does not know." };
  }
  const time = columns.indexOf("time");
  try {
    const steps = stepsIn(time < 0 ? index : data.map((values) => values[time]));
    const column = (name: unknown): Read | undefined => {
      const place = columns.indexOf(name);
      const at = (line: number): number => (typeof data[line]?.[place] === "number" ? data[line][place] : NaN);
      return place < 0 ? undefined : (step) => at(steps.lineOf[step]);
    };
    return { number, steps, problem: undefined, column };
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    return { ...nothing, problem: error.message };
  }
}

/** The steps for the times in a table. pandas saves them in milliseconds since the start of 1970, or as text. */
function stepsIn(times: readonly unknown[]): Steps {
  if (times.every((time) => typeof time === "string")) return stepsFromText(times);
  // Without times, there are only the numbers of the steps.
  const isCounted = times.some((time) => typeof time !== "number" || time < 1e11);
  if (isCounted) return stepsFromCount(times.length, USUAL_STEP_MINUTES);
  return stepsFromTimes(times.map((time) => Math.floor(Number(time) / 60_000)));
}

const hasSameSteps = ({ steps: a }: Frame, { steps: b }: Frame): boolean =>
  a?.lineOf.length === b?.lineOf.length && JSON.stringify(a?.calendar) === JSON.stringify(b?.calendar);

/** Either one value for each piece of equipment, or the same one for all. */
function eachOf(saved: unknown): (i: number) => unknown {
  const content = plain(saved);
  // A Series of pandas also has the numbers of its rows.
  const values = isObject(content) ? content.data : content;
  return (i) => (Array.isArray(values) ? values[values.length === 1 ? 0 : i] : values);
}
