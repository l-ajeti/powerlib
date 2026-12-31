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
      "Transformers with three windings: hvBus, mvBus, lvBus, and either stdType or snHvMva, snMvMva, snLvMva, vnHvKv, " +
      "vnMvKv, vnLvKv, vkHvPercent (high to medium voltage), vkMvPercent (medium to low), vkLvPercent (high to low), each " +
      "on the smaller rating of the two, and vkrHvPercent, vkrMvPercent, vkrLvPercent. Optional: shiftMvDegree, " +
      'shiftLvDegree, tapSide "hv", "mv" or "lv", tapAtStarPoint, and as in transformers inService, pfeKw, i0Percent, ' +
      "tapPos, tapNeutral, tapMin, tapMax, tapStepPercent, tapStepDegree, tapChangerType, controlSide, vmLowerPu, vmUpperPu.",
  },
  shunts: {
    type: "array",
    items: { type: "object", required: ["name", "bus", "qMvar"] },
    description:
      "Capacitor banks, reactors and other constant impedances to earth: bus, qMvar (drawn at rated voltage, per step, " +
      "negative for capacitors), pMw (the same), vnKv (rated voltage, default: that of the bus), step (steps switched in, " +
      "default 1).",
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

/** Has a text that says all about its form, which would be long as a schema. */
const IN_ITS_TEXT = "qCurve";

/** Less than powerlib itself says. Without any text, the name says enough, or another field explains it. */
const SHORTER: { readonly [List in keyof Lists]?: { readonly [Field in FieldOf<List>]?: string } } = {
  lines: { xOhmPerKm: "", gUsPerKm: "" },
  transformers: {
    vnHvKv: "Rated voltage on the high-voltage side, often a little off that of the bus.",
    vnLvKv: "",
    vkrPercent: "Its resistive part.",
    shiftDegree: "Lag of the low-voltage side, such as 150 for Dyn5. Default 0.",
    tapStepDegree: "",
    tapChangerType: '"Ratio" (default) adds the voltage at the angle tapStepDegree, "Ideal" only shifts the phase by it, per tap.',
    controlSide:
      "Lets the taps move by themselves to keep the voltage on this side between vmLowerPu and vmUpperPu. Usually " +
      '"lv", even if the taps are on the other side.',
    df: "",
    parallel: "Default 1.",
  },
  loads: { profile: "", mwhPerYear: "" },
  staticGenerators: {
    qCurve:
      'Lets an inverter set its reactive power by itself: "Q(V)" by the voltage, "cosPhi(P)" by its power, as usual in ' +
      "Germany, or points [vmPu, share of snMva fed in] such as [[0.93, 0.44], [0.97, 0], [1.03, 0], [1.07, -0.44]].",
    scaling: "",
    profile: "",
    mwhPerYear: "",
    snMva: "Default: pMw.",
  },
  generators: { maxQMvar: "", scaling: "", profile: "" },
  switches: { threeWindingTransformer: "The same with three windings." },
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
    if (field === IN_ITS_TEXT) return [field, { description: text }];
    return [field, text ? { ...schema, description: text } : schema];
  });
  return {
    type: "array",
    description: hasMore ? LOADS : description,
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
