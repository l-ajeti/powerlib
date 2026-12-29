import { type ShortCircuitCase, USUAL } from "../model/short-circuit-model.ts";
import { describe } from "../network/describe.ts";
import type { ExternalGrid } from "../network/equipment.ts";
import { NetworkError } from "../network/errors.ts";
import type { Network } from "../network/network.ts";
import type { ShortCircuitResult } from "../results/result-types.ts";
import { checkEquipment } from "./check-grid.ts";
import { converted, Findings, short, shortList } from "./findings.ts";

/**
 * Refuses a grid that cannot be right, or that does not say how strong its sources are. All currents depend on that, so
 * there is no usual value to assume. Also says what was assumed, and warns about unlikely values.
 */
export function checkShortCircuit(
  network: Network, which: ShortCircuitCase, checks: boolean,
): Pick<ShortCircuitResult, "assumptions" | "warnings"> {
  const { wrong, values, isConverted } = checks
    ? checkEquipment(network)
    : { wrong: new Findings(), values: new Findings(), isConverted: false };
  const [missing, unlikely] = [new Findings(), new Findings()];
  const assumed = new Map<string, string[]>();
  const assume = (value: string, label: string): void => {
    const labels = assumed.get(value);
    if (labels === undefined) assumed.set(value, [label]);
    else labels.push(label);
  };

  for (const grid of network.externalGrids) {
    if (!grid.inService || !network.buses.get(grid.bus).inService) continue;
    const label = describe(network, "External grid", grid);
    const [field, extreme] = which.extreme === "max" ? ["sScMaxMva", "highest"] as const : ["sScMinMva", "lowest"] as const;
    if (grid[field] === undefined) {
      const text = `${field} is missing, the ${extreme} short-circuit power of that grid in MVA. Its operator knows it.`;
      missing.add(field, label, text);
    }
    if (grid.rxMax === undefined && (which.extreme === "max" || grid.rxMin === undefined)) {
      assume(`${USUAL.rx} as rxMax, the resistance divided by the reactance,`, label);
    }
    checkStrength(network, grid, (rule, text) => unlikely.add(rule, label, text));
  }
  if (which.extreme === "min") {
    for (const line of network.lines) {
      if (!line.inService) continue;
      const { endtempDegree } = line;
      const label = describe(network, "Line", line);
      if (endtempDegree === undefined) {
        assume(`${USUAL.endtempDegree} as endtempDegree, the temperature of the conductor at the end of the fault,`, label);
      } else if (endtempDegree < 0 || endtempDegree > 300) {
        const text = `endtempDegree is ${endtempDegree}, where 80 to 250 is normal. It is in degrees Celsius.`;
        unlikely.add("endtempDegree", label, text);
      }
    }
  }

  const problems = [...wrong.messages, ...missing.messages];
  if (problems.length > 0) throw new NetworkError(problems);
  return {
    assumptions: [...assumed].map(([value, labels]) => `${value} for ${shortList(labels)}.`),
    warnings: checks ? [...unlikely.messages, ...(isConverted ? [] : values.messages)] : [],
  };
}

/** Warns about an external grid that is far weaker or stronger than any real one. */
function checkStrength(network: Network, grid: ExternalGrid, warn: (rule: string, text: string) => void): void {
  const { vnKv } = network.buses.get(grid.bus);
  const toKa = 1 / (Math.sqrt(3) * vnKv);
  for (const field of ["sScMaxMva", "sScMinMva"] as const) {
    const mva = grid[field];
    if (mva === undefined || (mva * toKa > 0.4 && mva * toKa < 200)) continue;
    const hint = mva * toKa < 1 ? `${mva} kA is ${short(mva / toKa)}` : `${mva} kVA is ${converted(mva, 0.001)}`;
    const problem = `which means ${short(mva * toKa)} kA at ${vnKv} kV, where 1 to 60 is normal`;
    warn(field, `${field} is ${mva}, ${problem}. It is in MVA, so ${hint}.`);
  }
  for (const field of ["rxMax", "rxMin"] as const) {
    const ratio = grid[field];
    if (ratio === undefined || ratio <= 5) continue;
    warn(field, `${field} is ${ratio}. It is a ratio, so ${ratio}% is ${converted(ratio, 0.01)}.`);
  }
}
