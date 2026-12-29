import { describe } from "../network/describe.ts";
import { KIND_OF } from "../network/grid-json.ts";
import type { Network } from "../network/network.ts";
import type { EngineResult } from "../results/result-types.ts";
import { directionOf, findTapChangers, outsideBand } from "../tap-changers.ts";
import { Findings } from "./findings.ts";

type Solved = Extract<EngineResult, { converged: true }>;

/** Warns about bands for the voltage that have no effect. That way, taps stop moving if only their controlSide is taken away. */
export function checkUnusedBands(network: Network, warnings: Findings): void {
  for (const item of [...network.transformers, ...network.threeWindingTransformers]) {
    if (!item.inService || item.controlSide !== undefined || (item.vmLowerPu ?? item.vmUpperPu) === undefined) continue;
    const label = describe(network, "mvBus" in item ? "Three-winding transformer" : "Transformer", item);
    warnings.add("unused band", label, `the taps stay at ${item.tapPos}, because vmLowerPu and vmUpperPu do nothing without controlSide.`);
  }
}

const WRONG_SIDE = 'controlSide is the side whose voltage the taps should keep, usually "lv".';

/** Warns about taps that could not bring the voltage into its band. The network has the positions that they ended at. */
export function checkTapChangers(network: Network, result: Solved): string[] {
  const findings = new Findings();
  for (const { list, item, bus, isConnected, fixedBy, generators } of findTapChangers(network)) {
    const { vmPu } = result.buses[bus];
    const voltage = `${vmPu.toFixed(4)} pu`;
    const outside = outsideBand(item, vmPu);
    if (!isConnected || outside === 0) continue;
    const warn = (rule: string, text: string): void => {
      findings.add(rule, describe(network, KIND_OF[list], item), item.controlSide === "hv" ? `${text} ${WRONG_SIDE}` : text);
    };
    const { tapPos, tapMin, tapMax, tapStepPercent, vmLowerPu, vmUpperPu } = item;
    const where = `at ${describe(network, "bus", network.buses.get(bus))}`;
    if (fixedBy !== undefined) {
      warn("fixed", `its taps cannot change the voltage ${where}, because ${fixedBy} holds ${voltage} there.`);
      continue;
    }
    const wanted = -Math.sign(outside) * directionOf(item);
    if (wanted > 0 ? tapPos >= tapMax! : tapPos <= tapMin!) {
      const limit = outside < 0 ? `below vmLowerPu ${vmLowerPu}` : `above vmUpperPu ${vmUpperPu}`;
      const holder = generators.find(({ id }) => result.generators[id].limitedBy === undefined);
      const why = holder === undefined ? "" : ` ${describe(network, "Generator", holder)} holds it there.`;
      const end = `${wanted > 0 ? "tapMax" : "tapMin"} ${tapPos}`;
      warn("end", `the voltage ${where} is ${voltage}, ${limit}, although the taps are at ${end}.${why}`);
      continue;
    }
    const band = `vmLowerPu ${vmLowerPu} and vmUpperPu ${vmUpperPu}`;
    const hint = `One step is ${Math.abs(tapStepPercent)}%, so the two have to be further apart.`;
    warn("band", `no tap keeps the voltage ${where} between ${band}. At tap ${tapPos}, it is ${voltage}. ${hint}`);
  }
  return findings.messages;
}
