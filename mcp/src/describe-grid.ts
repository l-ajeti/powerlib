import { gridSchema } from "powerlib";

type Lists = (typeof gridSchema)["properties"];
type FieldOf<List extends keyof Lists> =
  Lists[List] extends { readonly items: { readonly properties: infer Fields } } ? Extract<keyof Fields, string> : never;
type ItemSchema = {
  readonly properties: Readonly<Record<string, { readonly type?: string; readonly description?: string }>>;
  readonly required: readonly string[];
};

/** Few questions are about these, so their fields are only named here. In full, they would take up a quarter of all descriptions. */
const IN_WORDS: { readonly [List in keyof Lists]?: object } = {
  threeWindingTransformers: {
    type: "array",
    items: { type: "object", required: ["name", "hvBus", "mvBus", "lvBus"] },
    description:
      "With three windings. Either stdType or, for each of Hv, Mv and Lv, snHvMva, vnHvKv, vkHvPercent and vkrHvPercent. In " +
      "the last two, Hv is from high to medium voltage, Mv medium to low and Lv high to low, on the smaller rating of the two. " +
      'Optional: shiftMvDegree, shiftLvDegree, tapSide "hv", "mv" or "lv", tapAtStarPoint, and as in transformers inService, ' +
      "pfeKw, i0Percent, controlSide, vmLowerPu, vmUpperPu and all fields that start with tap.",
  },
  shunts: {
    type: "array",
    items: { type: "object", required: ["name", "bus", "qMvar"] },
    description:
      "Capacitor banks and reactors: bus, qMvar (drawn at rated voltage, per step, negative for capacitors), pMw (the " +
      "same), vnKv (default: that of the bus), step (steps switched in, default 1).",
  },
  batteries: {
    type: "array",
    items: { type: "object", required: ["name", "bus", "capacityMwh"] },
    description:
      "Home batteries, such as capacityMwh 0.01 for 10 kWh. Over time, they cover what loads at their bus need. charging " +
      'says how they fill up: "own solar" (default), as soon as the solar there makes more than that, "solar peak", only with ' +
      "its highest part, which eases the grid and loses less to maxFeedInPercent, or from the grid at hours such as " +
      '"00:00-05:00". Optional: snMva (highest power, default capacityMwh / 2), efficiencyPercent (default 90), and as in ' +
      'loads inService, profile (in place of charging), phase (or "all", default that of the solar), pMw and qMvar (for one ' +
      "moment, below 0 while feeding in).",
  },
  switches: {
    type: "array",
    items: { type: "object", required: ["name", "bus"] },
    description:
      "Between bus and one of these: toBus, line (one that ends there), transformer or threeWindingTransformer. closed: false " +
      "opens it. A line that is open at one end still has voltage from the other. Lines and transformers do not need one.",
  },
};

/** Fields that only count in a short circuit, by the list they are in. A model can also do without `slack`. */
const FOR_SHORT_CIRCUITS: { readonly [List in keyof Lists]?: ReadonlyArray<FieldOf<List>> } = {
  externalGrids: [
    "sScMaxMva", "sScMinMva", "rxMax", "rxMin", "x0xMax", "r0x0Max", "x0xMin", "r0x0Min", "ik1MaxKa", "ik1MinKa",
  ],
  lines: ["endtempDegree", "r0OhmPerKm", "x0OhmPerKm", "c0NfPerKm"],
  transformers: [
    "oltc", "ptPercent", "vectorGroup", "vk0Percent", "vkr0Percent", "mag0Percent", "mag0Rx", "si0HvPartial", "rnHvOhm",
    "xnHvOhm", "rnLvOhm", "xnLvOhm",
  ],
  staticGenerators: ["k", "generatorType", "lrcPu", "maxIkKa", "kappa", "rx"],
  generators: ["slack", "snMva", "vnKv", "xdssPu", "rdssOhm", "cosPhi", "pgPercent", "powerStationTrafo", "k"],
};

/** Few loads and transformers have these, so the description of the list names them. */
const OF_FEW: { readonly [List in keyof Lists]?: ReadonlyArray<FieldOf<List>> } = {
  loads: ["constZPPercent", "constIPPercent", "constZQPercent", "constIQPercent"],
  transformers: [
    "tapSide", "tapPos", "tapNeutral", "tapMin", "tapMax", "tapStepPercent", "tapStepDegree", "tapChangerType", "controlSide",
    "vmLowerPu", "vmUpperPu",
  ],
};
const LOADS =
  "Power drawn from the grid, the same at any voltage. Otherwise, constZPPercent is the share of pMw with a constant " +
  "impedance (100 for a heater), constIPPercent with a constant current, and constZQPercent and constIQPercent are for qMvar.";
const TRANSFORMERS =
  "With two windings. Needs a stdType, or snMva, vnHvKv, vnLvKv, vkPercent and vkrPercent. With taps, also tapSide \"hv\" or " +
  '"lv", tapPos, tapNeutral (where the rated voltages apply, default 0), tapMin, tapMax, tapStepPercent, tapStepDegree, and ' +
  'tapChangerType "Ideal" if they only shift the phase. With controlSide, usually "lv", they keep the voltage there between ' +
  "vmLowerPu and vmUpperPu, more than one step apart.";

/** These have a text that says all about their form, which would be long as a schema. */
const IN_ITS_TEXT: readonly string[] = ["qCurve", "phase"];

/** Less than powerlib itself says. Without any text, the name says enough, or another field explains it. */
const SHORTER: { readonly [List in keyof Lists]?: { readonly [Field in FieldOf<List>]?: string } } = {
  externalGrids: { vaDegree: "" },
  lines: {
    stdType: 'Such as "NA2XS2Y 1x150 RM/25 12/20 kV". It fills in the values below.',
    xOhmPerKm: "",
    cNfPerKm: "0 leaves it out.",
    gUsPerKm: "",
    maxIKa: "Highest current of one circuit, so 0.319 for 319 A. Needed for the loading.",
    df: "Derating factor for maxIKa.",
    parallel: "Identical circuits. Default 1.",
    neutralPercent: "Cross-section of the neutral in percent of a phase, so 53 for 3x95/50. Default 100.",
  },
  transformers: {
    stdType: 'Such as "0.4 MVA 20/0.4 kV". It fills in the nameplate values below.',
    snMva: "Rated power of one unit, so 0.4 for 400 kVA.",
    vnHvKv: "Rated voltage, often a little off that of the bus.",
    vnLvKv: "",
    vkPercent: "Short-circuit voltage, usually 4 to 20.",
    vkrPercent: "Its resistive part.",
    pfeKw: "Iron losses of one unit. Default 0.",
    i0Percent: "No-load current. Default 0.",
    shiftDegree: "Lag of the low-voltage side, such as 150 for Dyn5. Default 0.",
    df: "",
    parallel: "Default 1.",
  },
  loads: {
    phase:
      '"L1", "L2" or "L3" if it is on a single phase, as chargers up to 4.6 kW are, or "unknown": then it is drawn by chance ' +
      "many times, and also taken in turn. Default: a third on each.",
    profile: "",
    mwhPerYear: "",
  },
  staticGenerators: {
    pMw: "Active power fed in, as a positive number. Only optional with mwhPerYear.",
    maxFeedInPercent:
      "Export limit: the most that may reach the grid from its bus, in percent of pMw, such as 60. Loads and batteries there " +
      "come first. The rest is curtailed.",
    qCurve:
      'Reactive power that an inverter sets by itself: "Q(V)" by the voltage, "cosPhi(P)" by its power, as usual in ' +
      "Germany, or points [vmPu, share of snMva fed in] such as [[0.93, 0.44], [0.97, 0], [1.03, 0], [1.07, -0.44]].",
    scaling: "",
    phase: "As in loads. Solar up to 4.6 kW often has one too.",
    profile: "",
    mwhPerYear: "",
    snMva: "Default: pMw.",
  },
  generators: {
    pMw: "Active power fed in, as a positive number.",
    vmPu: "",
    minQMvar: "Lowest reactive power. Below 0 it draws some.",
    maxQMvar: "",
    scaling: "",
    profile: "",
  },
};

/** What a whole list is, if that is not what powerlib itself says. */
const WHAT_THEY_ARE: { readonly [List in keyof Lists]?: string } = {
  buses: "Where equipment connects, such as a busbar or a house.",
  externalGrids: "The wider grid. It holds the voltage and supplies what is missing. Every grid needs one.",
  lines: "An overhead line or cable. Needs a stdType, or rOhmPerKm, xOhmPerKm and cNfPerKm.",
  transformers: TRANSFORMERS,
  loads: LOADS,
  generators: "Holds the voltage at its bus with its reactive power.",
};

/** Names are optional in powerlib itself. Here every item needs one, because changes refer to equipment by name. */
function describeList(list: keyof Lists, { items, description }: { items: ItemSchema; description?: string }): object {
  const inText: readonly string[] = OF_FEW[list] ?? [];
  const leftOut: readonly string[] = [...(FOR_SHORT_CIRCUITS[list] ?? []), ...inText];
  const shorter: Readonly<Record<string, string>> = SHORTER[list] ?? {};
  const fields = Object.entries(items.properties).filter(([field]) => !leftOut.includes(field));
  const properties = fields.map(([field, { description: full, ...schema }]) => {
    // The grid says once what names are, which fields hold the name of a bus, and that everything is in service.
    const isKnown = field === "name" || field === "inService" || full === "Name of a bus.";
    const text = isKnown ? "" : (shorter[field] ?? full);
    if (IN_ITS_TEXT.includes(field)) return [field, { description: text }];
    return [field, text ? { ...schema, description: text } : schema];
  });
  return {
    type: "array",
    description: WHAT_THEY_ARE[list] ?? description,
    items: {
      type: "object",
      properties: Object.fromEntries(properties),
      required: ["name", ...items.required.filter((field) => field !== "name")],
      ...(inText.length > 0 ? {} : { additionalProperties: false }),
    },
  };
}

/**
 * What a model has to know. The circuit for transformers makes a tiny difference, so it is not worth a line here, although
 * files can set it. Without a short circuit, a motor is only another load, and an earthing transformer does nothing.
 */
const { transformerModel: _model, motors: _motors, earthingTransformers: _earthing, ...DESCRIBED } = gridSchema.properties;

/** The lists and other fields of a grid, for the description of a tool. */
export const GRID_FIELDS: Readonly<Record<string, object>> = Object.fromEntries(
  (Object.keys(DESCRIBED) as Array<keyof typeof DESCRIBED>).map((list) => {
    const schema = DESCRIBED[list];
    if (!("items" in schema)) return [list, schema];
    return [list, IN_WORDS[list] ?? describeList(list, schema)];
  }),
);
