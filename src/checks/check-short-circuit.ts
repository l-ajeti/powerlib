import { type ShortCircuitCase, USUAL } from "../model/short-circuit-case.ts";
import { describe } from "../network/describe.ts";
import { NetworkError } from "../network/errors.ts";
import { hasLimit } from "../network/has-limit.ts";
import type { Network } from "../network/network.ts";
import type { ShortCircuitResult } from "../results/result-types.ts";
import { checkEquipment } from "./check-grid.ts";
import { checkSources, type ShortCircuitNotes } from "./check-sources.ts";
import { Findings, shortList } from "./findings.ts";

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
  const [problems, unlikely] = [new Findings(), new Findings()];
  const assumed = new Map<string, string[]>();
  const assume = (value: string, label: string): void => {
    const labels = assumed.get(value);
    if (labels === undefined) assumed.set(value, [label]);
    else labels.push(label);
  };
  const notes: ShortCircuitNotes = { problems, unlikely, assume };
  checkSources(network, which, notes);
  if (which.extreme === "min") checkTemperatures(network, notes);
  else checkRatings(network, notes);

  const messages = [...wrong.messages, ...problems.messages];
  if (messages.length > 0) throw new NetworkError(messages);
  return {
    assumptions: [...assumed].map(([value, labels]) => `${value} for ${shortList(labels)}.`),
    warnings: checks ? [...unlikely.messages, ...(isConverted ? [] : values.messages)] : [],
  };
}

function checkTemperatures(network: Network, { unlikely, assume }: ShortCircuitNotes): void {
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

/** The highest currents take a correction of each transformer, which depends on its rating. */
function checkRatings(network: Network, { assume }: ShortCircuitNotes): void {
  const value = "1 as the correction factor K_T, because the rated power is unknown,";
  // Those that belong to a generator have another correction.
  const ofGenerators = new Set(Array.from(network.generators, (item) => (item.inService ? item.powerStationTrafo : undefined)));
  for (const item of network.transformers) {
    if (item.inService && !hasLimit(item) && !ofGenerators.has(item.id)) assume(value, describe(network, "Transformer", item));
  }
  for (const item of network.threeWindingTransformers) {
    if (item.inService && !hasLimit(item)) assume(value, describe(network, "Three-winding transformer", item));
  }
}
