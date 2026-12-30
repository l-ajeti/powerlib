import { allLoads } from "../model/loads.ts";
import { isConnected, type Supply } from "../model/supply.ts";
import { firstPairOf, PAIRS, windingLags } from "../model/three-windings.ts";
import { ratedVoltages } from "../model/transformer.ts";
import { describe } from "../network/describe.ts";
import type { BusId, Line, ThreeWindingTransformer, Transformer } from "../network/equipment.ts";
import type { Network } from "../network/network.ts";
import { type Findings, short, shortList } from "./findings.ts";

export const NO_SUPPLY = "no voltage, because this is cut off from every external grid";

/** Warns about buses that will have no voltage. */
export function checkSupply(network: Network, { nodeOfBus }: Supply, warnings: Findings): void {
  const isCutOff = (bus: BusId): boolean => network.buses.get(bus).inService && nodeOfBus[bus] < 0;
  const cutOff = [...network.buses].filter(({ id }) => isCutOff(id));
  if (cutOff.length === 0) return;
  const loads = allLoads(network).filter((load) => load.inService && isCutOff(load.bus));
  const loadMw = loads.reduce((sum, { pMw, scaling }) => sum + pMw * scaling, 0);
  const lost = loadMw > 0 ? ` ${short(loadMw)} MW of load there gets no power.` : "";
  const hasGenerator = [...network.generators].some((generator) => generator.inService && isCutOff(generator.bus));
  const island = " To calculate that part as an island, give it an externalGrid in place of its main generator.";
  const which = shortList(cutOff.map((bus) => describe(network, "Bus", bus)));
  warnings.add("supply", which, `${NO_SUPPLY}.${lost}${hasGenerator ? island : ""}`);
}

/** Phase shifters turn the voltage by up to about 20 degrees, and vector groups differ by at least 30. */
const LARGEST_WANTED_SHIFT = 25;

/** Warns about phase shifts that do not add up around a loop. */
export function checkLoops(
  network: Network, supply: Supply, lines: readonly Line[], transformers: readonly Transformer[],
  threeWindings: readonly ThreeWindingTransformer[], warnings: Findings,
): void {
  const { from, to, vaUnloaded } = supply;
  /** How far apart the angles at both ends are, beyond the shift between them, in degrees. */
  const leftOver = (branch: number, lag: number): number => {
    if (!isConnected(supply, branch)) return 0;
    const turns = (vaUnloaded[from[branch]] - lag - vaUnloaded[to[branch]]) / (2 * Math.PI);
    return Math.abs(turns - Math.round(turns)) * 360;
  };
  const closesBadLoop = (label: string, degrees: number, field = "shiftDegree"): void => {
    const problem = `the phase shifts do not add up in the loop it closes, ${short(degrees)} degrees are left over`;
    const hint = `Transformers in a loop need the same ${field}, and vaDegree of external grids includes the shift between them.`;
    warnings.add("loop", label, `${problem}. That would drive a huge current. ${hint}`);
  };
  for (const line of lines) {
    const degrees = leftOver(line.id, 0);
    if (degrees > LARGEST_WANTED_SHIFT) closesBadLoop(describe(network, "Line", line), degrees);
  }
  const branchOf = ({ id }: Transformer): number => network.lines.size + id;
  for (const transformer of transformers) {
    const { shiftDegree } = transformer;
    const branch = branchOf(transformer);
    const degrees = leftOver(branch, ratedVoltages(transformer).lag);
    if (degrees <= LARGEST_WANTED_SHIFT) continue;
    const label = describe(network, "Transformer", transformer);
    const twin = transformers.find((other) => {
      const isParallel = from[branchOf(other)] === from[branch] && to[branchOf(other)] === to[branch];
      return isParallel && other.shiftDegree !== shiftDegree;
    });
    if (twin === undefined) {
      closesBadLoop(label, degrees);
      continue;
    }
    const other = `${describe(network, "Transformer", twin)} next to it has ${twin.shiftDegree}`;
    const hint = "That would drive a huge current. Transformers in parallel need the same shiftDegree.";
    warnings.add("parallel", label, `shiftDegree is ${shiftDegree}, but ${other}. ${hint}`);
  }
  for (const transformer of threeWindings) {
    const lags = windingLags(transformer);
    const first = firstPairOf(network, transformer);
    const degrees = Math.max(...PAIRS.map(([a, b], k) => leftOver(first + k, lags[b] - lags[a])));
    if (degrees <= LARGEST_WANTED_SHIFT) continue;
    const label = describe(network, "Three-winding transformer", transformer);
    closesBadLoop(label, degrees, "phase shift (here shiftMvDegree and shiftLvDegree)");
  }
}
