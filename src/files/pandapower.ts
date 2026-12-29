import type { GridInput } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { isObject, type ListName } from "../network/grid-json.ts";
import { listed } from "../network/names.ts";
import { clean, GridDraft } from "./grid-draft.ts";
import { readTaps } from "./pandapower-taps.ts";
import { contentOf, numberIn, type Row, Tables } from "./pandapower-tables.ts";
import type { GridFile } from "./read-grid-file.ts";

/** Reads a grid that pandapower 2.0 or newer has saved with to_json. */
export function readPandapower(file: Record<string, unknown>): GridFile {
  const net = contentOf(file);
  if (Number.parseInt(String(net.version)) < 2) throw new NetworkError(TOO_OLD);
  const options = isObject(net.user_pf_options) ? net.user_pf_options : {};
  const [draft, tables] = [new GridDraft(), new Tables(net)];
  const converters = convertersFor(tables, options, draft);
  for (const [table, convert] of Object.entries(converters)) {
    for (const row of tables.rows(table)) convert(row, itemOf(table, row, draft));
  }
  for (const table of tables.names) {
    if (table in converters || /^(res)?_/.test(table)) continue;
    for (const row of tables.rows(table)) if (isPartOfGrid(row)) itemOf(table, row, draft).problem(NOT_POSSIBLE);
  }

  const { lists, notes } = draft.finish();
  const grid: GridInput = {
    ...(clean(net.name) !== "" && { name: clean(net.name) }),
    frequencyHz: numberIn(net.f_hz, 50),
    ...(options.trafo_model === "pi" && { transformerModel: "pi" }),
    ...lists,
  };
  return { grid, notes: [...notes, ...notesOnOptions(options)] };
}

export const TOO_OLD =
  "This file is from a version of pandapower before 2.0. Open it with a newer one and save it again, then powerlib can " +
  "read it.";

const NOT_POSSIBLE =
  "powerlib cannot calculate this yet, and without it the results would be wrong. To get them anyway, take it out of " +
  "service in pandapower first.";

const BUSES = ["bus", "from_bus", "to_bus", "hv_bus", "mv_bus", "lv_bus"];

/** Whether a row of a table that powerlib does not know would change the results. */
const isPartOfGrid = (row: Row): boolean => row.in_service === true && BUSES.some((column) => row[column] !== undefined);

/** One row of a table on its way into the grid. */
interface Item {
  /** Adds it to a list, with some of its columns and then other values. */
  add(list: ListName, columns: string, values?: () => object, suffix?: string): void;
  /** Adds a line with this impedance in ohm. */
  addImpedance(r: number, x: number, ends: () => object): void;
  note(text: string): void;
  problem(text: string): void;
}

/** These apply if nothing is said, so they are left out. */
const DEFAULTS: Record<string, unknown> = {
  in_service: true, scaling: 1, df: 1, parallel: 1, g_us_per_km: 0, shift_degree: 0, shift_mv_degree: 0,
  shift_lv_degree: 0, va_degree: 0, tap_at_star_point: false, slack: false,
};

type Rule = (value: number) => boolean;
const anyNumber: Rule = Number.isFinite;
const positive: Rule = (value) => value > 0 && value < Infinity;
const notNegative: Rule = (value) => value >= 0 && value < Infinity;
const powerFactor: Rule = (value) => value > 0 && value <= 1;

/** Columns that only count in a short circuit, by table, with what powerlib accepts there. */
const FOR_SHORT_CIRCUITS = {
  ext_grid: { s_sc_max_mva: positive, s_sc_min_mva: positive, rx_max: notNegative, rx_min: notNegative },
  line: { endtemp_degree: anyNumber },
  trafo: { pt_percent: anyNumber },
  sgen: { sn_mva: positive, k: notNegative },
  asymmetric_sgen: { sn_mva: positive },
  gen: {
    sn_mva: positive, vn_kv: positive, xdss_pu: positive, rdss_ohm: notNegative, cos_phi: powerFactor,
    pg_percent: anyNumber,
  },
  motor: {
    cos_phi_n: powerFactor, efficiency_n_percent: positive, vn_kv: positive, lrc_pu: positive, rx: notNegative,
  },
} as const satisfies Record<string, Record<string, Rule>>;

/** Leaves out what powerlib does not accept, such as 0 for a rated power. The power flow can do without all of this. */
function forShortCircuits(table: keyof typeof FOR_SHORT_CIRCUITS, row: Row): object {
  const usable = Object.entries<Rule>(FOR_SHORT_CIRCUITS[table]).filter(([column, accepts]) => accepts(numberIn(row[column])));
  return Object.fromEntries(usable.map(([column]) => [camel(column), Number(row[column])]));
}

/** powerlib uses pandapower's names in its own spelling, such as vnHvKv for vn_hv_kv. */
const camel = (column: string): string => column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());

function itemOf(table: string, row: Row, draft: GridDraft): Item {
  const origin = { table, number: row.index, name: row.name };
  const item: Item = {
    add: (list, columns, values, suffix) =>
      draft.add(list, origin, () => ({ ...pick(row, columns, draft), ...values?.() }), suffix),
    // At 20 degrees Celsius it has this resistance in every short circuit.
    addImpedance: (r, x, ends) =>
      item.add("lines", "", () => {
        return { ...ends(), lengthKm: 1, rOhmPerKm: r, xOhmPerKm: x, cNfPerKm: 0, endtempDegree: 20 };
      }),
    note: (text) => draft.note(origin, text),
    problem: (text) => draft.problem(origin, text),
  };
  return item;
}

/** Some columns of a row as input for powerlib, with names in place of the numbers of buses. */
function pick(row: Row, columns: string, draft: GridDraft): object {
  const isGiven = (column: string): boolean => row[column] !== undefined && row[column] !== DEFAULTS[column];
  const valueOf = (column: string) => (BUSES.includes(column) ? draft.nameOf("buses", "bus", row[column]) : row[column]);
  const given = [...columns.split(" "), "in_service"].filter(isGiven);
  return Object.fromEntries(given.map((column) => [camel(column), valueOf(column)]));
}

type Convert = (row: Row, item: Item) => void;

/** What becomes of a row in each table. For equipment that powerlib does not have, this is what pandapower does too. */
function convertersFor(tables: Tables, options: Record<string, unknown>, draft: GridDraft): Record<string, Convert> {
  const kvOf = new Map(tables.rows("bus").map(({ index, vn_kv }) => [index, numberIn(vn_kv)]));
  const busName = (number: unknown): string => draft.nameOf("buses", "bus", number);

  const addTransformer = (list: ListName, table: string, row: Row, item: Item, columns: string, more = {}): void =>
    item.add(list, "", () => {
      const { columns: others, fields, fixed } = readTaps(table, row, tables);
      if (fixed !== undefined) item.note(fixed);
      return { ...pick({ ...row, ...others }, columns, draft), ...fields, ...more };
    });

  const addThreePhases = (list: ListName, row: Row, item: Item, more = {}): void => {
    const total = (power: string, unit: string): number =>
      ["a", "b", "c"].map((phase) => numberIn(row[`${power}_${phase}_${unit}`])).reduce((a, b) => a + b);
    item.add(list, "bus scaling", () => ({ pMw: total("p", "mw"), qMvar: total("q", "mvar"), ...more }));
    item.note("calculated with the power spread evenly over the three phases.");
  };

  return {
    bus: (_, item) => item.add("buses", "vn_kv"),
    ext_grid: (row, item) =>
      item.add("externalGrids", "bus vm_pu va_degree", () => forShortCircuits("ext_grid", row)),
    line: (row, item) => {
      const limit = numberIn(row.max_i_ka) > 0 ? " max_i_ka" : "";
      const values = "length_km r_ohm_per_km x_ohm_per_km c_nf_per_km g_us_per_km df parallel";
      item.add("lines", `from_bus to_bus ${values}${limit}`, () => forShortCircuits("line", row));
    },
    trafo: (row, item) => {
      const values = "sn_mva vn_hv_kv vn_lv_kv vk_percent vkr_percent pfe_kw i0_percent shift_degree df parallel";
      const oltc = row.oltc === undefined ? {} : { oltc: Boolean(row.oltc) };
      addTransformer("transformers", "trafo", row, item, `hv_bus lv_bus ${values}`, { ...oltc, ...forShortCircuits("trafo", row) });
      const ratios = [row.leakage_resistance_ratio_hv, row.leakage_reactance_ratio_hv];
      if (options.trafo_model !== "pi" && ratios.some((ratio) => numberIn(ratio, 0.5) !== 0.5)) {
        item.note("half of the impedance is on each side here, unlike in the file. That makes a very small difference.");
      }
    },
    trafo3w: (row, item) => {
      const ratings = "sn_hv_mva sn_mv_mva sn_lv_mva vn_hv_kv vn_mv_kv vn_lv_kv pfe_kw i0_percent";
      const impedances = "vk_hv_percent vk_mv_percent vk_lv_percent vkr_hv_percent vkr_mv_percent vkr_lv_percent";
      const columns = `hv_bus mv_bus lv_bus ${ratings} ${impedances} shift_mv_degree shift_lv_degree tap_at_star_point`;
      addTransformer("threeWindingTransformers", "trafo3w", row, item, columns);
      if ((row.loss_side ?? options.trafo3w_losses ?? "hv") !== "hv") {
        item.note("the iron losses are at the high-voltage winding here, unlike in the file. That makes a very small difference.");
      }
    },

    load: (row, item) => {
      const [p, q] = [numberIn(row.p_mw), numberIn(row.q_mvar, 0)];
      /** How much of the power has a constant impedance or a constant current. */
      const share = (kind: "z" | "i", power: "p" | "q"): number =>
        options.voltage_depend_loads === false
          ? 0
          : numberIn(row[`const_${kind}_${power}_percent`] ?? row[`const_${kind}_percent`], 0) / 100;
      if (row.in_service !== false && (p * share("i", "p") !== 0 || q * share("i", "q") !== 0)) {
        item.problem(`draws a constant current. ${NOT_POSSIBLE}`);
      }
      const [pz, qz] = [p * share("z", "p"), q * share("z", "q")];
      item.add("loads", "bus scaling", () => ({ pMw: p - pz, qMvar: q - qz }));
      if (pz === 0 && qz === 0) return;
      const scaling = numberIn(row.scaling, 1);
      item.add("shunts", "bus", () => ({ pMw: pz * scaling, qMvar: qz * scaling }));
      item.note("the part with a constant impedance is calculated as a shunt.");
    },
    sgen: (row, item) => {
      const isAsynchronous = row.generator_type === "async" || row.generator_type === "async_doubly_fed";
      const isLeftOut = !isAsynchronous && row.current_source === false;
      item.add("staticGenerators", `bus p_mw q_mvar scaling${isAsynchronous ? " generator_type" : ""}`, () => {
        return { ...forShortCircuits("sgen", row), ...(isLeftOut && { k: 0 }) };
      });
      if (isLeftOut) item.note("left out of short circuits, because the file says so (current_source).");
    },
    gen: (row, item) => {
      // One that is not in the file could not have any effect.
      const hasTrafo = tables.rows("trafo").some(({ index }) => index === row.power_station_trafo);
      item.add("generators", "bus p_mw vm_pu min_q_mvar max_q_mvar slack scaling", () => ({
        ...forShortCircuits("gen", row),
        ...(hasTrafo && { powerStationTrafo: draft.nameOf("transformers", "trafo", row.power_station_trafo) }),
      }));
    },
    shunt: (row, item) => {
      if (row.step_dependency_table !== true) return item.add("shunts", "bus p_mw q_mvar vn_kv step");
      item.add("shunts", "bus vn_kv", () => {
        const { id_characteristic_table: id, step } = row;
        const entry = tables.rows("shunt_characteristic_table").find((e) => e.id_characteristic === id && e.step === step);
        if (entry === undefined) throw new NetworkError(`the table in the file has no values for step ${step}.`);
        return { pMw: numberIn(entry.p_mw, 0), qMvar: numberIn(entry.q_mvar) };
      });
      item.note("the step cannot be changed, because the file has other values for each step.");
    },
    storage: (_, item) => {
      item.add("loads", "bus p_mw q_mvar scaling");
      item.note(`calculated as a load, which is negative while it feeds in. ${NOT_IN_SHORT_CIRCUITS}`);
    },
    motor: (row, item) => {
      const [rated, cosPhi, efficiency, loading] =
        ["pn_mech_mw", "cos_phi", "efficiency_percent", "loading_percent"].map((column) => numberIn(row[column]));
      if (rated > 0 && cosPhi > 0 && efficiency > 0 && loading >= 0) {
        const columns = "bus pn_mech_mw cos_phi efficiency_percent loading_percent scaling";
        return item.add("motors", columns, () => forShortCircuits("motor", row));
      }
      // Such as one that feeds in, or that has no size.
      const p = (rated * loading) / efficiency;
      item.add("loads", "bus scaling", () => ({ pMw: p, qMvar: Math.sqrt((p / cosPhi) ** 2 - p ** 2) }));
      item.note(`calculated as a load, because of its values. ${NOT_IN_SHORT_CIRCUITS}`);
    },
    asymmetric_load: (row, item) => addThreePhases("loads", row, item),
    asymmetric_sgen: (row, item) => addThreePhases("staticGenerators", row, item, forShortCircuits("asymmetric_sgen", row)),
    ward: (row, item) => {
      item.add("loads", "bus", () => ({ pMw: row.ps_mw, qMvar: row.qs_mvar }));
      item.add("shunts", "bus", () => ({ pMw: row.pz_mw, qMvar: row.qz_mvar }));
      item.note(`calculated as a load and a shunt. ${NOT_IN_SHORT_CIRCUITS}`);
    },
    xward: (row, item) => {
      item.add("loads", "bus", () => ({ pMw: row.ps_mw, qMvar: row.qs_mvar }));
      item.add("shunts", "bus", () => ({ pMw: row.pz_mw, qMvar: row.qz_mvar }));
      // A name that shows in every answer that no short circuit can happen there.
      const suffix = " (inside)";
      const inside = () => draft.nameOf("buses", `xward${suffix}`, row.index);
      item.add("buses", "", () => ({ vnKv: kvOf.get(row.bus as number) }), suffix);
      item.add("generators", "vm_pu", () => ({ bus: inside(), pMw: 0, k: 0 }));
      item.addImpedance(numberIn(row.r_ohm), numberIn(row.x_ohm), () => ({ fromBus: busName(row.bus), toBus: inside() }));
      item.note(`calculated as a load, a shunt, and a generator behind a line, at a bus that is no real place. ${NOT_IN_SHORT_CIRCUITS}`);
    },

    dcline: (row, item) => {
      const p = numberIn(row.p_mw);
      const sent = Math.abs(p);
      const received = sent * (1 - numberIn(row.loss_percent) / 100) - numberIn(row.loss_mw);
      for (const [end, pMw] of [["from", p > 0 ? -sent : received], ["to", p > 0 ? received : -sent]] as const) {
        const values = () => ({
          bus: busName(row[`${end}_bus`]),
          pMw,
          vmPu: row[`vm_${end}_pu`],
          minQMvar: row[`min_q_${end}_mvar`],
          maxQMvar: row[`max_q_${end}_mvar`],
          k: 0,
        });
        item.add("generators", "", values, ` ${end}`);
      }
      item.note(`calculated as a generator at each end. ${NOT_IN_SHORT_CIRCUITS}`);
    },
    impedance: (row, item) => {
      const base = numberIn(row.sn_mva);
      const [r, x] = [numberIn(row.rft_pu ?? row.r_pu), numberIn(row.xft_pu ?? row.x_pu)];
      if (row.in_service !== false && (numberIn(row.rtf_pu, r) !== r || numberIn(row.xtf_pu, x) !== x)) {
        item.problem(`the impedance depends on the direction. ${NOT_POSSIBLE}`);
      }
      const [from, to] = [kvOf.get(row.from_bus as number) ?? NaN, kvOf.get(row.to_bus as number) ?? NaN];
      if (from === to) {
        const ends = () => ({ fromBus: busName(row.from_bus), toBus: busName(row.to_bus) });
        item.addImpedance((r * from ** 2) / base, (x * from ** 2) / base, ends);
        item.note("calculated as a line.");
      } else {
        const [hv, lv] = from > to ? [row.from_bus, row.to_bus] : [row.to_bus, row.from_bus];
        const percent = (100 * NO_RATING) / base;
        item.add("transformers", "", () => ({
          hvBus: busName(hv),
          lvBus: busName(lv),
          snMva: NO_RATING,
          vnHvKv: Math.max(from, to),
          vnLvKv: Math.min(from, to),
          vkPercent: Math.hypot(r, x) * percent * (x < 0 ? -1 : 1),
          vkrPercent: r * percent,
        }));
        item.note("calculated as a transformer, because it joins two voltages.");
      }
      for (const [end, g, b] of [["from", row.gf_pu, row.bf_pu], ["to", row.gt_pu, row.bt_pu]] as const) {
        const [pMw, qMvar] = [numberIn(g, 0) * base, -numberIn(b, 0) * base];
        if (pMw !== 0 || qMvar !== 0) item.add("shunts", "", () => ({ bus: busName(row[`${end}_bus`]), pMw, qMvar }), ` ${end}`);
      }
    },
    switch: (row, item) => {
      const { et, z_ohm: z, closed = true } = row;
      if (et === "b" && closed && numberIn(z, 0) > 0) {
        const ratio = numberIn(options.switch_rx_ratio, 2);
        const x = Number(z) / Math.hypot(1, ratio);
        item.addImpedance(ratio * x, x, () => ({ fromBus: busName(row.bus), toBus: busName(row.element) }));
        item.note("calculated as a line, because it has an impedance. Taking that line out of service opens it.");
        return;
      }
      item.add("switches", "bus", () => {
        const at = SWITCHED[et as string];
        if (at === undefined) throw new NetworkError("is of a kind that powerlib does not know.");
        const [field, list, table] = at;
        return { [field]: draft.nameOf(list, table, row.element), ...(closed !== true && { closed: false }) };
      });
    },
    controller: (row, item) => {
      if (row.in_service === false) return;
      item.note(
        options.run_control === true
          ? "left out, although the file asks for it. Taps and set points stay as they are in the file."
          : "left out. Taps and set points stay as they are in the file.",
      );
    },
  };
}

/** One note can be about several items, so it has no subject. */
const NOT_IN_SHORT_CIRCUITS = "Left out of short circuits.";

/** Marks a transformer that has no rating. Grids from MATPOWER use the same number. */
const NO_RATING = 9999;

/** What a switch is at, by the letters in the column et. */
const SWITCHED: Record<string, [field: string, list: ListName, table: string] | undefined> = {
  b: ["toBus", "buses", "bus"],
  l: ["line", "lines", "line"],
  t: ["transformer", "transformers", "trafo"],
  t3: ["threeWindingTransformer", "threeWindingTransformers", "trafo3w"],
};

/** Options that a file can hold for pandapower, with the values that powerlib calculates with. */
const FOLLOWED: Record<string, unknown> = {
  calculate_voltage_angles: true, consider_line_temperature: false, distributed_slack: false, enforce_p_lims: false,
  enforce_q_lims: false, tdpf: false, trafo_loading: "current",
};

function notesOnOptions(options: Record<string, unknown>): string[] {
  const others = Object.entries(options).filter(
    ([name, value]) => name in FOLLOWED && value !== FOLLOWED[name] && value !== "auto",
  );
  if (others.length === 0) return [];
  const names = listed(others.map(([name, value]) => `${name} = ${clean(String(value))}`));
  return [`The file asks for ${names}, which powerlib does not follow.`];
}
