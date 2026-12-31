import { shortList } from "../checks/findings.ts";
import type { GridInput } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import { clean, GridDraft } from "./grid-draft.ts";
import { MatlabFile } from "./matlab.ts";
import type { GridFile } from "./read-grid-file.ts";

/** What MATPOWER's functions idx_bus, idx_gen and idx_brch return in this order: the columns, counted from 1. */
const COLUMNS = {
  idx_bus: {
    PQ: 1, PV: 2, REF: 3, NONE: 4, BUS_I: 1, BUS_TYPE: 2, PD: 3, QD: 4, GS: 5, BS: 6, BUS_AREA: 7, VM: 8, VA: 9,
    BASE_KV: 10, ZONE: 11, VMAX: 12, VMIN: 13, LAM_P: 14, LAM_Q: 15, MU_VMAX: 16, MU_VMIN: 17,
  },
  idx_gen: {
    GEN_BUS: 1, PG: 2, QG: 3, QMAX: 4, QMIN: 5, VG: 6, MBASE: 7, GEN_STATUS: 8, PMAX: 9, PMIN: 10, MU_PMAX: 22,
    MU_PMIN: 23, MU_QMAX: 24, MU_QMIN: 25, PC1: 11, PC2: 12, QC1MIN: 13, QC1MAX: 14, QC2MIN: 15, QC2MAX: 16,
    RAMP_AGC: 17, RAMP_10: 18, RAMP_30: 19, RAMP_Q: 20, APF: 21,
  },
  idx_brch: {
    F_BUS: 1, T_BUS: 2, BR_R: 3, BR_X: 4, BR_B: 5, RATE_A: 6, RATE_B: 7, RATE_C: 8, TAP: 9, SHIFT: 10, BR_STATUS: 11,
    PF: 14, QF: 15, PT: 16, QT: 17, MU_SF: 18, MU_ST: 19, ANGMIN: 12, ANGMAX: 13, MU_ANGMIN: 20, MU_ANGMAX: 21,
  },
};

/** The types of buses: with a fixed power, with a fixed voltage, for whatever power is missing, and out of service. */
const [PQ, PV, REFERENCE, ISOLATED] = [1, 2, 3, 4];

/** Stands in where a file gives no voltage. High enough to make the currents of a transmission grid look normal. */
const STAND_IN_KV = 100;
/** What stands for no rating in grids from MATPOWER, in pandapower as well. */
const NO_RATING = 9999;
/** The file does not say it. It makes no difference, because the capacitance is calculated with the same one. */
const FREQUENCY_HZ = 50;

/** Tables that are read, and those without influence on a power flow, such as costs and limits for an optimisation. */
const KNOWN = new Set(
  ("bus gen branch bus_name dcline dclinecost areas gencost gentype genfuel genid branch_name reserves if iflims softlims " +
    "A l u N H Cw fparm z0 zl zu userdata version order").split(" "),
);

/** Whether a file in MATLAB's language has the tables of a grid in it. */
export const isMatpower = (text: string): boolean =>
  ["bus", "branch"].every((table) => new RegExp(`^[ \\t]*(\\w+\\.)?${table}[ \\t]*=[ \\t]*\\[`, "m").test(text));

/** Reads a case file of MATPOWER. */
export function readMatpower(text: string): GridFile {
  const file = new MatlabFile(text, COLUMNS);
  // Version 1 has a variable for each table, and version 2 one for all of them, which is usually called mpc.
  const prefix = file.tables.find((name) => /(^|\.)bus$/.test(name))?.slice(0, -3) ?? "";
  const baseMva = file.number(`${prefix}baseMVA`);
  if (baseMva === undefined) throw new NetworkError("baseMVA is missing in this file.");
  const table = (name: string, width: number): number[][] => {
    const rows = file.table(prefix + name) ?? [];
    const short = rows.findIndex((row) => row.length < width);
    if (short < 0) return rows;
    throw new NetworkError(`Row ${short + 1} of the table "${name}" has ${rows[short].length} columns instead of at least ${width}.`);
  };
  const [buses, generators, branches] = [table("bus", 10), table("gen", 8), table("branch", 11)];

  const draft = new GridDraft();
  const busName = (number: number): string => draft.nameOf("buses", "bus", number);
  const kvOf = new Map(buses.map((row) => [row[0], row[9] > 0 ? row[9] : STAND_IN_KV]));
  const typeOf = new Map(buses.map(([number, type]) => [number, type]));
  const angleOf = new Map(buses.map((row) => [row[0], row[8]]));
  if (kvOf.size < buses.length) {
    const twice = buses.map(([number]) => number).find((number, i, all) => all.indexOf(number) < i);
    throw new NetworkError(`The table "bus" has more than one row for bus ${twice}.`);
  }

  const names = file.texts(`${prefix}bus_name`);
  buses.forEach(([number, type, pMw, qMvar, gs, bs], i) => {
    const name = clean(names?.[i]);
    const origin = { table: "bus", number, name: `bus ${number}${name && ` (${name})`}` };
    const at = (what: string) => ({ table: "bus", number, name: `${what} at bus ${number}` });
    draft.add("buses", origin, () => ({ vnKv: kvOf.get(number), ...(type === ISOLATED && { inService: false }) }));
    if (pMw !== 0 || qMvar !== 0) draft.add("loads", at("load"), () => ({ bus: busName(number), pMw, qMvar }));
    if (gs !== 0 || bs !== 0) draft.add("shunts", at("shunt"), () => ({ bus: busName(number), pMw: gs, qMvar: -bs }));
  });

  const unique = numbering();
  // Of several generators at a bus, the last one says which voltage they hold.
  const voltageOf = new Map(generators.filter((row) => row[7] > 0).map((row) => [row[0], row[5]]));
  const withGenerator = (wanted: number) => buses.filter(([bus, type]) => type === wanted && voltageOf.has(bus)).map(([bus]) => bus);
  const references = new Set(withGenerator(REFERENCE));
  if (references.size === 0) withGenerator(PV).slice(0, 1).forEach((bus) => references.add(bus));
  generators.forEach(([bus, pMw, qMvar, maxQMvar, minQMvar, vg, , status], i) => {
    const origin = { table: "gen", number: i + 1, name: unique(`generator at bus ${bus}`) };
    const isOn = status > 0;
    const vmPu = voltageOf.get(bus) ?? (vg > 0 ? vg : 1);
    // The first generator at a reference bus covers the missing power, and any others there keep their own.
    if (isOn && references.delete(bus)) {
      draft.add("externalGrids", origin, () => ({ bus: busName(bus), vmPu, vaDegree: angleOf.get(bus) }));
      draft.note(origin, "calculated as an external grid, because it covers whatever power is missing (reference bus).");
      return;
    }
    const off = !isOn && { inService: false };
    if (typeOf.get(bus) === PQ) return draft.add("staticGenerators", origin, () => ({ bus: busName(bus), pMw, qMvar, ...off }));
    const limits = Object.entries({ minQMvar, maxQMvar }).filter(([, limit]) => Number.isFinite(limit));
    draft.add("generators", origin, () => ({ bus: busName(bus), pMw, vmPu, ...Object.fromEntries(limits), ...off }));
  });

  branches.forEach(([from, to, r, x, b, rating, , , ratio, shift, status], i) => {
    const [fromKv, toKv] = [kvOf.get(from)!, kvOf.get(to)!];
    // Without a ratio it is 1 in per unit, which takes a transformer between two voltages.
    const tap = ratio === 0 ? 1 : ratio;
    const isLine = tap === 1 && shift === 0 && fromKv === toKv;
    const origin = { table: "branch", number: i + 1, name: unique(`${isLine ? "line" : "transformer"} ${from}-${to}`) };
    const isOff = status <= 0 || typeOf.get(from) === ISOLATED || typeOf.get(to) === ISOLATED;
    const off = isOff && { inService: false };
    const hasRating = rating > 0 && rating < 1e10;
    if (isLine) {
      const ohm = fromKv ** 2 / baseMva;
      draft.add("lines", origin, () => ({
        fromBus: busName(from),
        toBus: busName(to),
        lengthKm: 1,
        rOhmPerKm: r * ohm,
        xOhmPerKm: x * ohm,
        cNfPerKm: (b / ohm / (2 * Math.PI * FREQUENCY_HZ)) * 1e9,
        ...(hasRating && { maxIKa: rating / (Math.sqrt(3) * fromKv) }),
        ...off,
      }));
      return;
    }
    // The tap changer is at the from end, even if that is the side with the lower voltage.
    const isStepUp = fromKv < toKv;
    const [hv, lv] = isStepUp ? [to, from] : [from, to];
    const snMva = hasRating ? rating : NO_RATING;
    const percent = (100 * snMva) / baseMva;
    draft.add("transformers", origin, () => ({
      hvBus: busName(hv),
      lvBus: busName(lv),
      snMva,
      vnHvKv: kvOf.get(hv),
      vnLvKv: kvOf.get(lv),
      vkPercent: Math.hypot(r, x) * percent * (x < 0 ? -1 : 1),
      vkrPercent: r * percent,
      ...(b !== 0 && { i0Percent: (-100 * b * baseMva) / snMva }),
      ...(shift !== 0 && { shiftDegree: isStepUp ? -shift : shift }),
      tapSide: isStepUp ? "lv" : "hv",
      tapStepPercent: 1,
      tapPos: Number(((tap - 1) * 100).toFixed(9)),
      ...off,
    }));
  });

  const { lists, notes } = draft.finish();
  const name = /^[ \t]*function\b[^=\n]*=[ \t]*(\w+)/m.exec(text)?.[1];
  const grid: GridInput = { ...(name !== undefined && { name }), frequencyHz: FREQUENCY_HZ, transformerModel: "pi", ...lists };
  return { grid, profiles: [], notes: [...notes, ...notesOnFile(file, prefix, buses, grid)] };
}

/** Gives the second and all further ones with the same name a number, as in "line 5-6 (2)". */
function numbering(): (name: string) => string {
  const counts = new Map<string, number>();
  return (name) => {
    const count = (counts.get(name) ?? 0) + 1;
    counts.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  };
}

/** What to know about the file as a whole before using the results. */
function notesOnFile(file: MatlabFile, prefix: string, buses: number[][], grid: GridInput): string[] {
  const { lines = [], transformers = [], loads = [] } = grid;
  const notes: string[] = [];
  const examples = [...lines.slice(0, 1), ...transformers.slice(0, 1), ...loads.slice(0, 1)].map(({ name }) => `"${name}"`);
  if (examples.length > 0) notes.push(`Equipment is called by the numbers of its buses, such as ${shortList(examples)}.`);
  const unknown = buses.filter((row) => !(row[9] > 0)).length;
  if (unknown > 0) {
    const where = unknown === buses.length ? "any bus" : `${unknown} of ${buses.length} buses`;
    notes.push(`The file gives no voltage in kV for ${where}. powerlib takes ${STAND_IN_KV} kV, so currents in kA mean nothing there.`);
  }
  if (lines.length > 0) notes.push("The file has no lengths. Each line counts as 1 km, with the values of the whole line.");
  if (transformers.some(({ tapPos }) => tapPos !== 0)) {
    notes.push("The ratios of transformers are given as tap positions in steps of 1%, so a ratio of 0.97 is tapPos -3.");
  }
  const dcLines = (file.table(`${prefix}dcline`) ?? []).filter(([, , status]) => status > 0);
  if (dcLines.length > 0) {
    const names = shortList(dcLines.map(([from, to]) => `${from}-${to}`));
    notes.push(`DC line ${names}: left out, as in MATPOWER unless toggle_dcline is on.`);
  }
  // A name such as if.map belongs to the table "if".
  const others = file.tables.filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length).split(".")[0]);
  const leftOut = [...new Set(others)].filter((name) => !KNOWN.has(name)).map((name) => `"${clean(name)}"`);
  if (leftOut.length > 0) notes.push(`Tables that powerlib does not know are left out: ${shortList(leftOut)}.`);
  return notes;
}
