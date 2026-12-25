import { lineTypes, transformerTypes } from "powerlib";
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
  const found = Object.entries(transformerTypes).filter(([, type]) => near(type.vnHvKv) || near(type.vnLvKv));
  if (found.length === 0) {
    const pairs = new Set(Object.values(transformerTypes).map((type) => `${type.vnHvKv}/${type.vnLvKv}`));
    return `There are no standard transformers for ${kv} kV, only for ${[...pairs].join(", ")} kV.`;
  }
  return [
    `Standard transformers${kv === undefined ? "" : ` for ${kv} kV`}:`,
    "stdType | snMva | vkPercent | vkrPercent | pfeKw | i0Percent | shiftDegree | tap changer",
    ...found.map(([name, type]) => {
      const { snMva, vkPercent, vkrPercent, pfeKw, i0Percent, shiftDegree } = type;
      const taps = `${type.tapSide}, ${type.tapMin} to ${type.tapMax}, ${type.tapStepPercent}% per step`;
      return [name, snMva, vkPercent, vkrPercent, pfeKw, i0Percent, shiftDegree, taps].join(" | ");
    }),
  ].join("\n");
}
