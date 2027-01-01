import { isLowVoltage } from "../model/short-circuit-case.ts";
import type { GridInput } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { isObject, type ListName } from "../network/grid-json.ts";
import { listed } from "../network/names.ts";
import type { Profiles } from "../profiles/profiles.ts";
import { neutralPercentIn } from "./cable-name.ts";
import { clean, GridDraft } from "./grid-draft.ts";
import { canMove, isInverterControl, isTapControl, readTapControls } from "./pandapower-controllers.ts";
import { splitByPhase } from "./pandapower-phases.ts";
import { type FileProfiles, readFileProfiles } from "./pandapower-profiles.ts";
import { ASYNC, DOUBLY_FED, forShortCircuits, impedanceToEarth } from "./pandapower-short-circuits.ts";
import { readTaps } from "./pandapower-taps.ts";
import { camel, capacityIn, contentOf, numberIn, type Row, Tables } from "./pandapower-tables.ts";
import type { GridFile } from "./read-grid-file.ts";

/** Reads a grid that pandapower 2.0 or newer has saved with to_json. */
export function readPandapower(file: Record<string, unknown>): GridFile {
  const net = contentOf(file);
  if (isBefore(net.version, 2)) throw new NetworkError(TOO_OLD);
  const options = isObject(net.user_pf_options) ? net.user_pf_options : {};
  const [draft, tables] = [new GridDraft(), new Tables(net)];
  const followed = readFileProfiles(net, tables, draft);
  const converters = convertersFor(net, tables, options, draft, followed);
  for (const [table, convert] of Object.entries(converters)) {
    for (const row of tables.rows(table)) convert(row, itemOf(table, row, draft, followed.fields.get(`${table} ${row.index}`)));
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
  const { profiles, notes: more } = followed;
  return { grid, profiles, notes: [...notes, ...more, ...profiles.map(inFile), ...notesOnOptions(options)] };
}

/** Tells whoever only calculates a single moment that the file has more. */
const inFile = ({ stepMinutes, start }: Profiles): string =>
  `The file also has values over time, in steps of ${stepMinutes} minutes${start === undefined ? "" : ` from ${start} on`}.`;

/** Whether a version such as "2.14.11" or 2 comes before another one. */
function isBefore(version: unknown, major: number, minor = 0): boolean {
  const [first, second = 0] = String(version).split(".").map((part) => Number.parseInt(part));
  return first < major || (first === major && second < minor);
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
  /** Adds a line with this impedance in ohm. Without another one, it is the same for currents to earth. */
  addImpedance(r: number, x: number, ends: () => object, toEarth?: object): void;
  note(text: string): void;
  problem(text: string): void;
}

/** These apply if nothing is said, so they are left out. */
const DEFAULTS: Record<string, unknown> = {
  in_service: true, scaling: 1, df: 1, parallel: 1, g_us_per_km: 0, shift_degree: 0, shift_mv_degree: 0,
  shift_lv_degree: 0, va_degree: 0, tap_at_star_point: false, slack: false,
};

/** The fields are added to everything that becomes of the row. */
function itemOf(table: string, row: Row, draft: GridDraft, fields?: object): Item {
  const origin = { table, number: row.index, name: row.name };
  const item: Item = {
    add: (list, columns, values, suffix) =>
      draft.add(list, origin, () => ({ ...pick(row, columns, draft), ...values?.(), ...fields }), suffix),
    // At 20 degrees Celsius it has this resistance in every short circuit.
    addImpedance: (r, x, ends, toEarth = { r0OhmPerKm: r, x0OhmPerKm: x }) =>
      item.add("lines", "", () => {
        return { ...ends(), lengthKm: 1, rOhmPerKm: r, xOhmPerKm: x, cNfPerKm: 0, endtempDegree: 20, ...toEarth };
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
function convertersFor(
  net: Record<string, unknown>, tables: Tables, options: Record<string, unknown>, draft: GridDraft,
  { controllers, fields }: FileProfiles,
): Record<string, Convert> {
  const kvOf = new Map(tables.rows("bus").map(({ index, vn_kv }) => [index, numberIn(vn_kv)]));
  const busName = (number: unknown): string => draft.nameOf("buses", "bus", number);
  const controls = readTapControls(tables);
  const firstLevel = tables.rows("controller").find((row) => row.in_service !== false && isTapControl(row))?.level;

  /** A row for short circuits. Its standard type may say what the row itself does not, but pandapower only looks there if asked. */
  const withType = (table: "line" | "trafo" | "trafo3w", row: Row): Row => {
    const known = { ...tables.standardType(table, row.std_type), ...row };
    // Before version 3.4, this was no percentage, in spite of its name.
    return isBefore(net.version, 3, 4) ? { ...known, mag0_percent: 100 * numberIn(known.mag0_percent) } : known;
  };
  const addTransformer = (list: ListName, table: "trafo" | "trafo3w", row: Row, item: Item, columns: string): void =>
    item.add(list, "", () => {
      const taps = readTaps(table, row, tables);
      if (taps.fixed !== undefined) item.note(taps.fixed);
      const control = controls.get(`${table} ${row.index}`);
      const isMoved = control !== undefined && canMove(taps, control);
      if (control !== undefined) item.note(isMoved ? TAPS_MOVE : TAPS_STAY);
      return {
        ...pick({ ...row, ...taps.columns }, columns, draft),
        ...taps.fields,
        ...(isMoved && control),
        ...forShortCircuits(table, withType(table, row)),
      };
    });

  /** Hardly any file has r0, but the names of most cables say how thick the neutral is. */
  const neutralOf = (row: Row, item: Item): object => {
    const cable = isLowVoltage(kvOf.get(row.from_bus as number) ?? NaN) ? clean(row.std_type) : "";
    const neutralPercent = neutralPercentIn(cable);
    if (neutralPercent === undefined) return {};
    if (neutralPercent !== 100) {
      const size = neutralPercent < 100 ? "thinner" : "thicker";
      item.note(`neutralPercent is ${neutralPercent}, because the cable is called "${cable}". Its neutral is ${size} than the phases.`);
    }
    return { neutralPercent };
  };

  /** How many things with a fixed power are at each bus. */
  const fixedPowersAt = new Map<unknown, number>();
  for (const { bus, in_service } of FIXED_POWERS.flatMap((table) => tables.rows(table))) {
    if (in_service !== false) fixedPowersAt.set(bus, (fixedPowersAt.get(bus) ?? 0) + 1);
  }
  /** Adds a voltage that nothing changes behind an impedance in ohm, at a bus of its own that is no real place. */
  const addInside = (table: string, { bus, index }: Row, item: Item, vmPu: unknown, r: number, x: number): void => {
    // A name that shows in every answer that no short circuit can happen there.
    const suffix = " (inside)";
    const inside = () => draft.nameOf("buses", `${table}${suffix}`, index);
    item.add("buses", "", () => ({ vnKv: kvOf.get(bus as number) }), suffix);
    item.add("generators", "", () => ({ bus: inside(), pMw: 0, vmPu, k: 0 }));
    item.addImpedance(r, x, () => ({ fromBus: busName(bus), toBus: inside() }));
  };

  const saysNeutral = (row: Row): boolean => ["x0xMax", "x0xMin"].some((field) => field in forShortCircuits("ext_grid", row));
  const hasNeutral = tables.rows("ext_grid").some((row) => row.in_service !== false && saysNeutral(row));
  const addOnPhases = (list: "loads" | "staticGenerators", row: Row, item: Item): void => {
    const [isLoad, vnKv] = [list === "loads", kvOf.get(row.bus as number) ?? NaN];
    const { parts, note } = splitByPhase(row, isLoad ? "load" : "static generator", vnKv, hasNeutral);
    for (const { snMva, ...part } of parts) {
      const rating = isLoad ? {} : forShortCircuits("asymmetric_sgen", { ...row, sn_mva: snMva });
      item.add(list, "bus scaling", () => ({ ...part, ...rating }), parts.length === 1 ? "" : ` ${part.phase}`);
    }
    if (note !== undefined) item.note(note);
  };

  return {
    bus: (_, item) => item.add("buses", "vn_kv"),
    ext_grid: (row, item) =>
      item.add("externalGrids", "bus vm_pu va_degree", () => forShortCircuits("ext_grid", row)),
    line: (row, item) => {
      const limit = numberIn(row.max_i_ka) > 0 ? " max_i_ka" : "";
      const values = "length_km r_ohm_per_km x_ohm_per_km c_nf_per_km g_us_per_km df parallel";
      item.add("lines", `from_bus to_bus ${values}${limit}`, () => {
        const toEarth = forShortCircuits("line", withType("line", row));
        return { ...("r0OhmPerKm" in toEarth ? {} : neutralOf(row, item)), ...toEarth };
      });
    },
    trafo: (row, item) => {
      const values = "sn_mva vn_hv_kv vn_lv_kv vk_percent vkr_percent pfe_kw i0_percent shift_degree df parallel";
      addTransformer("transformers", "trafo", row, item, `hv_bus lv_bus ${values}`);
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
      /** How much of a power has a constant impedance (z) or current (i). Older files have one value for both powers. */
      const share = (kind: "z" | "i", power: "p" | "q"): number =>
        numberIn(row[`const_${kind}_${power}_percent`] ?? row[`const_${kind}_percent`], 0);
      const shares = {
        constZPPercent: share("z", "p"),
        constIPPercent: share("i", "p"),
        constZQPercent: share("z", "q"),
        constIQPercent: share("i", "q"),
      };
      const isUsed = options.voltage_depend_loads !== false;
      const given = Object.entries(shares).filter(([, percent]) => isUsed && percent !== 0);
      item.add("loads", "bus p_mw q_mvar scaling", () => Object.fromEntries(given));
      if (given.length > 0 && row.in_service !== false && fixedPowersAt.get(row.bus)! > 1) item.note(OWN_SHARES);
    },
    sgen: (row, item) => {
      const isAsynchronous = [ASYNC, DOUBLY_FED].includes(row.generator_type as string);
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
    storage: (row, item) => {
      const capacityMwh = capacityIn(row);
      if (capacityMwh === undefined) {
        item.add("loads", "bus p_mw q_mvar scaling");
        const why = "because the file does not say how much it can hold (max_e_mwh)";
        item.note(`calculated as a load, which is negative while it feeds in, ${why}. ${NOT_IN_SHORT_CIRCUITS}`);
        return;
      }
      const [scaling, snMva] = [numberIn(row.scaling, 1), numberIn(row.sn_mva)];
      // Without a phase, it would be on that of the generation at its bus. In pandapower, every storage uses all three.
      const isBesideOthers = tables.rows("asymmetric_sgen").some(({ bus }) => bus === row.bus);
      item.add("batteries", "bus", () => ({
        capacityMwh, ...(snMva > 0 && { snMva }), ...(isBesideOthers && { phase: "all" }),
        pMw: numberIn(row.p_mw, 0) * scaling, qMvar: numberIn(row.q_mvar, 0) * scaling, k: 0,
      }));
      const does = fields.has(`storage ${row.index}`) ? "follows the values in the file over time" : "charges by itself over time";
      item.note(`calculated as a battery, which ${does}. ${NOT_IN_SHORT_CIRCUITS}`);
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
    asymmetric_load: (row, item) => addOnPhases("loads", row, item),
    asymmetric_sgen: (row, item) => addOnPhases("staticGenerators", row, item),
    ward: (row, item) => {
      item.add("loads", "bus", () => ({ pMw: row.ps_mw, qMvar: row.qs_mvar }));
      item.add("shunts", "bus", () => ({ pMw: row.pz_mw, qMvar: row.qz_mvar }));
      item.note(`calculated as a load and a shunt. ${NOT_IN_SHORT_CIRCUITS}`);
    },
    xward: (row, item) => {
      item.add("loads", "bus", () => ({ pMw: row.ps_mw, qMvar: row.qs_mvar }));
      item.add("shunts", "bus", () => ({ pMw: row.pz_mw, qMvar: row.qz_mvar }));
      addInside("xward", row, item, row.vm_pu, numberIn(row.r_ohm), numberIn(row.x_ohm));
      item.note(`calculated as a load, a shunt, and a generator behind a line, at a bus that is no real place. ${NOT_IN_SHORT_CIRCUITS}`);
    },

    svc: (row, item) => {
      const kv = kvOf.get(row.bus as number) ?? NaN;
      const drawnAt = (angle: number): number => kv ** 2 * thyristorSusceptance(row, angle);
      if (row.controllable === false) {
        item.add("shunts", "bus", () => ({ pMw: 0, qMvar: drawnAt(numberIn(row.thyristor_firing_angle_degree)) }));
        item.note("calculated as a shunt, because the file says that its firing angle stays the same (controllable).");
        return;
      }
      const limit = (angle: number): number => Number((-drawnAt(angle) * numberIn(row.set_vm_pu, 1) ** 2).toPrecision(6));
      item.add("generators", "bus", () => ({
        pMw: 0,
        vmPu: row.set_vm_pu,
        minQMvar: limit(numberIn(row.min_angle_degree, 90)),
        maxQMvar: limit(numberIn(row.max_angle_degree, 180)),
        k: 0,
      }));
      item.note(`calculated as a generator without active power, with the limits of its firing angle. ${NOT_IN_SHORT_CIRCUITS}`);
    },
    ssc: (row, item) => {
      if (row.controllable === false) {
        addInside("ssc", row, item, row.vm_internal_pu, numberIn(row.r_ohm), numberIn(row.x_ohm));
        item.note(`calculated as a generator behind a line, at a bus that is no real place. ${NOT_IN_SHORT_CIRCUITS}`);
        return;
      }
      item.add("generators", "bus", () => ({ pMw: 0, vmPu: row.set_vm_pu, k: 0 }));
      const missing = "The file has no limits for its reactive power, and its own losses are left out.";
      item.note(`calculated as a generator without active power. ${missing} ${NOT_IN_SHORT_CIRCUITS}`);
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
        const ohm = from ** 2 / base;
        const { isLeftOut, ...toEarth } = impedanceToEarth(row, ohm, numberIn(net.f_hz, 50));
        item.addImpedance(r * ohm, x * ohm, ends, toEarth);
        item.note("calculated as a line.");
        if (isLeftOut) item.note("its own way to earth is left out of faults to earth (gf0_pu, bf0_pu, gt0_pu, bt0_pu).");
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
      if (row.in_service === false || controllers.has(row.index)) return;
      if (isInverterControl(row)) item.note(INVERTER_CONTROLLER);
      else if (!isTapControl(row)) item.note(OTHER_CONTROLLER);
      else if (String(row.level) !== String(firstLevel)) item.note("moves taps together with the others here, not after them (level).");
    },
  };
}

/** What an SVC draws at 1 kV, in Mvar. A thyristor lets more or less current through its coil, next to a capacitor. */
function thyristorSusceptance(row: Row, angleDegree: number): number {
  const angle = (angleDegree * Math.PI) / 180;
  const share = (2 * (Math.PI - angle) + Math.sin(2 * angle)) / Math.PI;
  return share / numberIn(row.x_l_ohm) + 1 / numberIn(row.x_cvar_ohm);
}

/** Tables with power that is the same at any voltage. In pandapower, the shares of a load change that for all at its bus. */
const FIXED_POWERS = ["load", "motor", "sgen", "storage", "ward", "xward"];

/** One note can be about several items, so it has no subject. */
const NOT_IN_SHORT_CIRCUITS = "Left out of short circuits.";
const TAPS_MOVE =
  "the taps move by themselves to keep the voltage in the band of their controller. pandapower only does that with " +
  "run_control=True.";
const TAPS_STAY = "the controller of the taps is left out, because powerlib cannot move them.";
const OWN_SHARES =
  "the shares with a constant impedance or current only count for this load here. pandapower applies the average of all " +
  "loads at a bus to everything there.";
const INVERTER_CONTROLLER =
  "left out, because pandapower does not save the curve that its inverters follow (DERController). Their reactive power " +
  "stays as it is in the file. Give the static generators a qCurve to change that.";
const OTHER_CONTROLLER =
  "left out, because powerlib only knows controllers that move taps step by step (DiscreteTapControl), or that set the " +
  "power of loads and generators over time (ConstControl with DFData). What this one controls stays as it is in the file.";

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
