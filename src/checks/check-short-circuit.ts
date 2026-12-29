import { type ShortCircuitCase, USUAL } from "../model/short-circuit-case.ts";
import { describe } from "../network/describe.ts";
import { NetworkError } from "../network/errors.ts";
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
