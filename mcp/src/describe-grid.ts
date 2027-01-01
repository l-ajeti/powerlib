import { gridSchema } from "powerlib";

type Lists = (typeof gridSchema)["properties"];
type FieldOf<List extends keyof Lists> =
  Lists[List] extends { readonly items: { readonly properties: infer Fields } } ? Extract<keyof Fields, string> : never;
type ItemSchema = {
  readonly properties: Readonly<Record<string, { readonly type?: string; readonly description?: string }>>;
  readonly required: readonly string[];
};

/** Few grids have these, so their fields are only named here. In full, they would take up a quarter of all descriptions. */
const IN_WORDS: { readonly [List in keyof Lists]?: object } = {
  threeWindingTransformers: {
    type: "array",
    items: { type: "object", required: ["name", "hvBus", "mvBus", "lvBus"] },
    description:
      "With three windings. Either stdType or snHvMva, snMvMva, snLvMva, vnHvKv, vnMvKv, vnLvKv, vkHvPercent (high to " +
      "medium voltage), vkMvPercent (medium to low), vkLvPercent (high to low), each on the smaller rating of the two, and " +
      'vkrHvPercent, vkrMvPercent, vkrLvPercent. Optional: shiftMvDegree, shiftLvDegree, tapSide "hv", "mv" or "lv", ' +
      "tapAtStarPoint, and as in transformers inService, pfeKw, i0Percent, controlSide, vmLowerPu, vmUpperPu and all " +
      "fields that start with tap.",
  },
  shunts: {
    type: "array",
    items: { type: "object", required: ["name", "bus", "qMvar"] },
    description:
      "Capacitor banks and reactors: bus, qMvar (drawn at rated voltage, per step, negative for capacitors), pMw (the " +
      "same), vnKv (default: that of the bus), step (steps switched in, default 1).",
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

/** Few loads have these, so the description of the list names them. */
const OF_FEW_LOADS: ReadonlyArray<FieldOf<"loads">> = ["constZPPercent", "constIPPercent", "constZQPercent", "constIQPercent"];
const LOADS =
  "Power drawn from the grid, the same at any voltage. Otherwise, constZPPercent is the share of pMw with a constant " +
  "impedance (100 for a heater), constIPPercent with a constant current, and constZQPercent and constIQPercent are for qMvar.";

/** These have a text that says all about their form, which would be long as a schema. */
const IN_ITS_TEXT: readonly string[] = ["qCurve", "phase"];

/** Less than powerlib itself says. Without any text, the name says enough, or another field explains it. */
const SHORTER: { readonly [List in keyof Lists]?: { readonly [Field in FieldOf<List>]?: string } } = {
  externalGrids: { vaDegree: "" },
  lines: {
    stdType: 'Such as "NA2XS2Y 1x150 RM/25 12/20 kV". It fills in the values below.',
    xOhmPerKm: "",
    gUsPerKm: "",
    maxIKa: "Highest current of one circuit, so 0.319 for 319 A. Needed for the loading.",
    df: "Derating factor for maxIKa.",
    parallel: "Identical circuits. Default 1.",
    neutralPercent: "Cross-section of the neutral in percent of a phase, so 53 for 3x95/50. Default 100.",
  },
  transformers: {
    stdType: 'Such as "0.4 MVA 20/0.4 kV". It fills in the nameplate values below.',
    vnHvKv: "Rated voltage, often a little off that of the bus.",
    vnLvKv: "",
    vkrPercent: "Its resistive part.",
    i0Percent: "No-load current in percent. Default 0.",
    shiftDegree: "Lag of the low-voltage side, such as 150 for Dyn5. Default 0.",
    tapNeutral: "Tap at which the rated voltages apply. Default 0.",
    tapStepPercent: "",
    tapStepDegree: "",
    tapSide: "",
    tapChangerType: '"Ideal" only shifts the phase, by tapStepDegree per tap.',
    controlSide:
      'The taps keep the voltage on this side between vmLowerPu and vmUpperPu. Usually "lv", even with taps on the other side.',
    df: "",
    parallel: "Default 1.",
  },
  loads: {
    phase:
      '"L1", "L2" or "L3" if it is on a single phase, as chargers up to 4.6 kW are. "unknown" if nobody knows which: then ' +
      "it is drawn by chance many times, and also taken in turn. Default: a third on each.",
    profile: "",
    mwhPerYear: "",
  },
  staticGenerators: {
    qCurve:
      'Lets an inverter set its reactive power by itself: "Q(V)" by the voltage, "cosPhi(P)" by its power, as usual in ' +
      "Germany, or points [vmPu, share of snMva fed in] such as [[0.93, 0.44], [0.97, 0], [1.03, 0], [1.07, -0.44]].",
    scaling: "",
    phase: "As in loads. Solar up to 4.6 kW often has one too.",
    profile: "",
    mwhPerYear: "",
    snMva: "Default: pMw.",
  },
  generators: { vmPu: "", maxQMvar: "", scaling: "", profile: "" },
  switches: {
    toBus: "",
    line: "Name of a line that ends at bus. Open, it still has voltage from its other end.",
    transformer: "",
    threeWindingTransformer: "",
  },
};

/** What a whole list is, if that is not what powerlib itself says. */
const WHAT_THEY_ARE: { readonly [List in keyof Lists]?: string } = {
  buses: "Where equipment connects, such as a busbar or a house.",
  externalGrids: "The wider grid. It holds the voltage and supplies what is missing. Every grid needs one.",
  lines: "An overhead line or cable. Needs a stdType, or rOhmPerKm, xOhmPerKm and cNfPerKm.",
  transformers: "With two windings. Needs a stdType, or snMva, vnHvKv, vnLvKv, vkPercent and vkrPercent.",
  loads: LOADS,
  generators: "Holds the voltage at its bus with its reactive power.",
};

/** Names are optional in powerlib itself. Here every item needs one, because changes refer to equipment by name. */
function describeList(list: keyof Lists, { items, description }: { items: ItemSchema; description?: string }): object {
  const hasMore = list === "loads";
  const leftOut: readonly string[] = [...(FOR_SHORT_CIRCUITS[list] ?? []), ...(hasMore ? OF_FEW_LOADS : [])];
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
      ...(hasMore ? {} : { additionalProperties: false }),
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
