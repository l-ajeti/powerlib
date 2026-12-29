import { lineTypes, threeWindingTransformerTypes, transformerTypes } from "powerlib";
import { type Tool, ToolError } from "./tool.ts";

const KINDS = ["cable", "overhead line", "transformer"] as const;

export const findStandardTypes: Tool = {
  name: "find_standard_types",
  title: "Find standard types",
  description:
    "Lists standard cables, overhead lines or transformers with their data. " +
    "Use a name from the list as stdType in run_power_flow.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: KINDS },
      vnKv: {
        type: "number",
        description: "Voltage of the grid in kV, to list only what fits. For transformers, either side.",
      },
    },
    required: ["kind"],
    additionalProperties: false,
  },
  run: ({ kind, vnKv }) => {
    if (!KINDS.includes(kind as never)) {
      throw new ToolError(`kind must be ${KINDS.map((name) => `"${name}"`).join(" or ")}.`);
    }
    const kv = (vnKv ?? undefined) === undefined ? undefined : Number(vnKv);
    if (kv !== undefined && !(kv > 0)) throw new ToolError("vnKv must be a voltage in kV.");
    return kind === "transformer" ? transformers(kv) : lines(kind === "cable" ? "cable" : "overhead", kv);
  },
};

function lines(kind: "cable" | "overhead", kv: number | undefined): string {
  const all = Object.entries(lineTypes).filter(([, type]) => type.kind === kind);
  const voltages = [...new Set(all.map(([, type]) => type.vnKv))].sort((a, b) => a - b);
  // A type for 20 kV is also used at 22 kV, and one for 1 kV at 0.4 kV.
  const fitting = kv === undefined ? undefined : voltages.find((voltage) => kv <= 1.25 * voltage);
  const what = kind === "cable" ? "cables" : "overhead lines";
  if (kv !== undefined && fitting === undefined) {
    return `There are no standard ${what} for ${kv} kV, only for ${voltages.join(", ")} kV.`;
  }
  const found = all
    .filter(([, type]) => fitting === undefined || type.vnKv === fitting)
    .sort(([, a], [, b]) => a.vnKv - b.vnKv || a.maxIKa - b.maxIKa);
  const hasBundle = found.some(([name]) => name.includes("bundle"));
  return [
    `Standard ${what}${fitting === undefined ? "" : ` for ${fitting} kV`} at 50 Hz, smallest first:`,
    "stdType | made for kV | maxIKa | rOhmPerKm | xOhmPerKm | cNfPerKm",
    ...found.map(([name, { vnKv, maxIKa, rOhmPerKm, xOhmPerKm, cNfPerKm }]) =>
      [name, vnKv, maxIKa, rOhmPerKm, xOhmPerKm, cNfPerKm].join(" | "),
    ),
    ...(hasBundle ? ["The data of a bundle are those of all its conductors together."] : []),
  ].join("\n");
}

function transformers(kv: number | undefined): string {
  const near = (rated: number): boolean => kv === undefined || Math.abs(rated / kv - 1) < 0.15;
  const two = Object.entries(transformerTypes).filter(([, type]) => near(type.vnHvKv) || near(type.vnLvKv));
  const three = Object.entries(threeWindingTransformerTypes).filter(([, type]) => {
    return near(type.vnHvKv) || near(type.vnMvKv) || near(type.vnLvKv);
  });
  if (two.length + three.length === 0) {
    const pairs = new Set(Object.values(transformerTypes).map((type) => `${type.vnHvKv}/${type.vnLvKv}`));
    return `There are no standard transformers for ${kv} kV, only for ${[...pairs].join(", ")} kV.`;
  }
  const forKv = kv === undefined ? "" : ` for ${kv} kV`;
  const tables = [];
  if (two.length > 0) {
    tables.push([
      `Standard transformers${forKv}:`,
      "stdType | snMva | vkPercent | vkrPercent | pfeKw | i0Percent | vectorGroup | shiftDegree | tap changer",
      ...two.map(([name, type]) => {
        const { snMva, vkPercent, vkrPercent, pfeKw, i0Percent, shiftDegree } = type;
        const values = [snMva, vkPercent, vkrPercent, pfeKw, i0Percent, groupOf(type), shiftDegree, tapsOf(type)];
        return [name, ...values].join(" | ");
      }),
    ]);
  }
  if (three.length > 0) {
    tables.push([
      `Standard transformers with three windings${forKv}, for the list threeWindingTransformers:`,
      "stdType | MVA of each winding | vkHvPercent, vkMvPercent, vkLvPercent | vkrHvPercent, vkrMvPercent, vkrLvPercent | " +
        "pfeKw | i0Percent | vectorGroup | tap changer",
      ...three.map(([name, type]) => {
        const { snHvMva, snMvMva, snLvMva, vkHvPercent, vkMvPercent, vkLvPercent, pfeKw, i0Percent } = type;
        const { vkrHvPercent, vkrMvPercent, vkrLvPercent } = type;
        const each = [[snHvMva, snMvMva, snLvMva], [vkHvPercent, vkMvPercent, vkLvPercent], [vkrHvPercent, vkrMvPercent, vkrLvPercent]];
        return [name, ...each.map((values) => values.join(", ")), pfeKw, i0Percent, groupOf(type), tapsOf(type)].join(" | ");
      }),
    ]);
  }
  return tables.map((table) => table.join("\n")).join("\n\n");
}

/** Real ones of this size are connected in different ways. */
const groupOf = (type: object): string => ("vectorGroup" in type ? String(type.vectorGroup) : "unknown");

const tapsOf = (type: { tapSide: string; tapMin: number; tapMax: number; tapStepPercent: number }): string =>
  `${type.tapSide}, ${type.tapMin} to ${type.tapMax}, ${type.tapStepPercent}% per step`;
