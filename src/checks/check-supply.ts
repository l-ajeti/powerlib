import type { findSuppliedNodes } from "../model/grid-model.ts";
import { ratedVoltages } from "../model/transformer.ts";
import { describe } from "../network/describe.ts";
import type { BusId, Line, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { type Findings, short, shortList } from "./findings.ts";

type Supply = ReturnType<typeof findSuppliedNodes>;

export const NO_SUPPLY = "no voltage, because nothing in service connects this to an external grid.";

/** Warns about buses that will have no voltage. */
export function checkSupply(network: Network, { nodeOfBus }: Supply, warnings: Findings): void {
  const cutOff = [...network.buses].filter((bus) => bus.inService && nodeOfBus[bus.id] < 0);
  if (cutOff.length === 0) return;
  const which = shortList(cutOff.map((bus) => describe(network, "Bus", bus)));
  warnings.add("supply", which, NO_SUPPLY);
}

/** Phase shifters turn the voltage by up to about 20 degrees, and vector groups differ by at least 30. */
const LARGEST_WANTED_SHIFT = 25;

/** Warns about phase shifts that do not add up around a loop. */
export function checkLoops(
  network: Network, { nodeOfBus, vaStart }: Supply, lines: readonly Line[], transformers: readonly Transformer[],
  warnings: Findings,
): void {
  /** How far apart the angles at both ends are, beyond the shift between them, in degrees. */
  const leftOver = (from: BusId, to: BusId, lag: number): number => {
    if (nodeOfBus[from] < 0 || nodeOfBus[to] < 0) return 0;
    const turns = (vaStart[nodeOfBus[from]] - lag - vaStart[nodeOfBus[to]]) / (2 * Math.PI);
    return Math.abs(turns - Math.round(turns)) * 360;
  };
  const closesBadLoop = (label: string, degrees: number): void => {
    if (degrees <= LARGEST_WANTED_SHIFT) return;
    const problem = `the phase shifts do not add up in the loop it closes, ${short(degrees)} degrees are left over`;
    const hint =
      "Transformers in a loop need the same shiftDegree, and vaDegree of external grids includes the shift between them.";
    warnings.add("loop", label, `${problem}. That would drive a huge current. ${hint}`);
  };
  for (const line of lines) {
    closesBadLoop(describe(network, "Line", line), leftOver(line.fromBus, line.toBus, 0));
  }
  for (const transformer of transformers) {
    const { hvBus, lvBus, shiftDegree } = transformer;
    const label = describe(network, "Transformer", transformer);
    const degrees = leftOver(hvBus, lvBus, ratedVoltages(transformer).lag);
    const twin = transformers.find(
      (other) => other.hvBus === hvBus && other.lvBus === lvBus && other.shiftDegree !== shiftDegree,
    );
    if (twin === undefined || degrees <= LARGEST_WANTED_SHIFT) {
      closesBadLoop(label, degrees);
      continue;
    }
    const other = `${describe(network, "Transformer", twin)} next to it has ${twin.shiftDegree}`;
    const hint = "That would drive a huge current. Transformers in parallel need the same shiftDegree.";
    warnings.add("parallel", label, `shiftDegree is ${shiftDegree}, but ${other}. ${hint}`);
  }
}
