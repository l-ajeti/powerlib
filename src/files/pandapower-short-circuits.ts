import { threeWindingTransformerTypes, transformerTypes } from "../network/standard-types.ts";
import { isEarthed, readVectorGroup } from "../network/vector-group.ts";
import { clean } from "./grid-draft.ts";
import { camel, numberIn, type Row } from "./pandapower-tables.ts";

/** Whether powerlib accepts a value. That can depend on the rest of its row. */
type Rule = (value: number, row: Row) => boolean;
const anyNumber: Rule = (value) => Number.isFinite(value);
const notZero: Rule = (value) => Number.isFinite(value) && value !== 0;
const positive: Rule = (value) => value > 0 && value < Infinity;
const notNegative: Rule = (value) => value >= 0 && value < Infinity;
const share: Rule = (value) => value >= 0 && value <= 1;
const powerFactor: Rule = (value) => value > 0 && value <= 1;
/** A resistive part is smaller than the whole. pandapower writes 0 if it is not known. */
const partOf = (whole: string): Rule => (value, row) => value > 0 && !(value > Math.abs(numberIn(row[whole])));
/** One of the two can be 0, but not both. */
const notBothZero = (other: string): Rule => (value, row) => Number.isFinite(value) && (value !== 0 || row[other] !== 0);

/** Generators that feed the grid without an inverter, and with one for a part of their power, in the column generator_type. */
export const [ASYNC, DOUBLY_FED] = ["async", "async_doubly_fed"];
/** For columns that only mean something with these types. pandapower has some of them for others too. */
const only =
  (types: readonly string[], accepts: Rule): Rule =>
  (value, row) =>
    types.includes(String(row.generator_type)) && accepts(value, row);

/** Columns that only count in a short circuit, by table, with what powerlib accepts there. */
const COLUMNS = {
  ext_grid: {
    s_sc_max_mva: positive, s_sc_min_mva: positive, rx_max: notNegative, rx_min: notNegative,
    x0x_max: positive, x0x_min: positive, r0x0_max: notNegative, r0x0_min: notNegative,
  },
  line: {
    endtemp_degree: anyNumber, r0_ohm_per_km: notBothZero("x0_ohm_per_km"), x0_ohm_per_km: notBothZero("r0_ohm_per_km"),
    c0_nf_per_km: anyNumber,
  },
  trafo: {
    pt_percent: anyNumber, vk0_percent: notZero, vkr0_percent: partOf("vk0_percent"), mag0_percent: positive,
    mag0_rx: notNegative, si0_hv_partial: share,
  },
  trafo3w: {
    vk0_hv_percent: positive, vk0_mv_percent: positive, vk0_lv_percent: positive,
    vkr0_hv_percent: partOf("vk0_hv_percent"), vkr0_mv_percent: partOf("vk0_mv_percent"),
    vkr0_lv_percent: partOf("vk0_lv_percent"),
  },
  sgen: {
    sn_mva: positive, k: notNegative, lrc_pu: only([ASYNC], positive), max_ik_ka: only([DOUBLY_FED], positive),
    kappa: only([DOUBLY_FED], (value) => value >= 1 && value <= 2), rx: only([ASYNC, DOUBLY_FED], notNegative),
  },
  asymmetric_sgen: { sn_mva: positive },
  gen: {
    sn_mva: positive, vn_kv: positive, xdss_pu: positive, rdss_ohm: notNegative, cos_phi: powerFactor,
    pg_percent: anyNumber,
  },
  motor: {
    cos_phi_n: powerFactor, efficiency_n_percent: positive, vn_kv: positive, lrc_pu: positive, rx: notNegative,
  },
} as const satisfies Record<string, Record<string, Rule>>;

/**
 * What a row says about its part in short circuits, as input for powerlib. Leaves out what powerlib does not accept, such
 * as 0 for a rated power, because the power flow can do without all of this.
 */
export function forShortCircuits(table: keyof typeof COLUMNS, row: Row): object {
  const usable = Object.entries<Rule>(COLUMNS[table]).filter(([column, accepts]) => accepts(numberIn(row[column]), row));
  const values = Object.fromEntries(usable.map(([column]) => [camel(column), Number(row[column])]));
  if (table === "trafo") {
    const oltc = row.oltc === undefined ? {} : { oltc: Boolean(row.oltc) };
    return { ...oltc, ...values, ...connectionOf(row, ["shift_degree"]), ...starPointOf(row) };
  }
  if (table === "trafo3w") return { ...values, ...connectionOf(row, ["shift_mv_degree", "shift_lv_degree"]) };
  return values;
}

/** How the windings of a transformer are connected, if powerlib understands it. */
function connectionOf(row: Row, shifts: readonly string[]): { vectorGroup?: string } {
  const name = clean(row.vector_group);
  const group = readVectorGroup(name, shifts.length === 1 ? 2 : 3);
  if (group === undefined || isDoubtful(row)) return {};
  // Only the letters count in pandapower. The number stays if it means the phase shift that the file has.
  const isSame = (column: string, i: number): boolean => {
    const inName = group.shiftDegree[i + 1];
    return inName === undefined || (inName - numberIn(row[column], 0)) % 360 === 0;
  };
  return { vectorGroup: shifts.every(isSame) ? name : name.replace(/\d/g, "") };
}

/**
 * Two connections come from pandapower's standard types, without anybody having looked at the real transformer. With one, no
 * current to earth gets through a transformer to 220 or 380 kV. The other has three windings and no delta among them.
 * powerlib's own types leave them out for the same reason. tools/reference/standard_types.py has the details.
 */
const isDoubtful = ({ vector_group: name, std_type: type }: Row): boolean =>
  (name === "Yy0" || name === "YN0yn0yn0") &&
  [transformerTypes, threeWindingTransformerTypes].some((types) => Object.hasOwn(types, String(type)));

/**
 * What is between the star point of a transformer and earth. In pandapower, transformers in parallel share it, and it is at
 * the high-voltage side if both sides are earthed. powerlib gives each transformer its own.
 */
function starPointOf(row: Row): object {
  const { windings = [] } = readVectorGroup(clean(row.vector_group), 2) ?? {};
  const side = windings.findIndex(isEarthed);
  if (side < 0) return {};
  const each = ["rn", "xn"].map((part) => [`${part}${side === 0 ? "Hv" : "Lv"}Ohm`, numberIn(row[`${part}_ohm`]) * numberIn(row.parallel, 1)]);
  // pandapower writes 0 if nobody has said anything, which powerlib assumes as well.
  return Object.fromEntries(each.filter(([, ohm]) => positive(ohm as number, row)));
}

interface ToEarth {
  readonly r0OhmPerKm?: number;
  readonly x0OhmPerKm?: number;
  readonly c0NfPerKm?: number;
  /** Whether the file has something that a line cannot stand for. */
  readonly isLeftOut: boolean;
}

/** What a current to earth meets in the table "impedance", for a line of 1 km. The factor turns per unit into ohm. */
export function impedanceToEarth(row: Row, ohm: number, frequencyHz: number): ToEarth {
  const [r0, x0] = [numberIn(row.rft0_pu), numberIn(row.xft0_pu)];
  // One that depends on the direction counts as unknown. So does 0, which nothing real has.
  const isKnown = numberIn(row.rtf0_pu, r0) === r0 && numberIn(row.xtf0_pu, x0) === x0 && (r0 !== 0 || x0 !== 0);
  const [bFrom, bTo] = [numberIn(row.bf0_pu, 0), numberIn(row.bt0_pu, 0)];
  const isLikeLine = numberIn(row.gf0_pu, 0) === 0 && numberIn(row.gt0_pu, 0) === 0 && bFrom === bTo;
  return {
    ...(isKnown && { r0OhmPerKm: r0 * ohm, x0OhmPerKm: x0 * ohm }),
    ...(isLikeLine && bFrom !== 0 && { c0NfPerKm: ((bFrom + bTo) / ohm / (2 * Math.PI * frequencyHz)) * 1e9 }),
    isLeftOut: !isLikeLine,
  };
}
