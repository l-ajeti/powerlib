import { busName, describe } from "../network/describe.ts";
import type { BusId, Line, Transformer } from "../network/equipment.ts";
import type { Named } from "../network/names.ts";
import type { Network } from "../network/network.ts";
import { checkFactor, isLimitInAmps, isPercentage } from "./check-line.ts";
import { isRatingInKva } from "./check-transformer.ts";
import { converted, type Findings, short } from "./findings.ts";

/** Warns about loads and generation that do not fit what they are connected to, which is usually kW given as MW. */
export function checkPower(
  network: Network, lines: readonly Line[], transformers: readonly Transformer[], warnings: Findings,
): void {
  const capacityMva = capacityAtBuses(network, lines, transformers);
  const check = (kind: string, item: Power, highestKa: number): void => {
    const { pMw, qMvar = 0, scaling = 1, step = 1 } = item;
    const label = describe(network, kind, item);
    checkFactor("scaling", scaling, (rule, text) => warnings.add(`${kind} ${rule}`, label, text));

    // With a wrong factor every power would look wrong.
    const times = step * (isPercentage(scaling) ? 1 : scaling);
    const mva = Math.hypot(pMw, qMvar) * times;
    const kv = network.buses.get(item.bus).vnKv;
    const capacity = capacityMva[item.bus];
    const isKnown = capacity > 0 && capacity < Infinity;
    if (mva <= (isKnown ? 3 * capacity : Math.sqrt(3) * kv * highestKa)) return;

    const problem = isKnown
      ? `${short(mva / capacity)} times what the lines and transformers at ${busName(network, item.bus)} can carry`
      : `a current of ${short(mva / (Math.sqrt(3) * kv))} kA at ${kv} kV`;
    const mostlyP = Math.abs(pMw) >= Math.abs(qMvar);
    const [field, value, unit, smallUnit] = mostlyP ? ["pMw", pMw, "MW", "kW"] : ["qMvar", qMvar, "Mvar", "kvar"];
    const [factor, perStep] = item.step === undefined ? ["scaling", ""] : ["step", " per step"];
    const given = `${field} is ${value}${times === 1 ? "" : ` and ${factor} ${times}`}`;
    const size = Math.abs(value);
    const hint = `${field} is in ${unit}${perStep}, so ${size} ${smallUnit} is ${converted(size, 0.001)}.`;
    warnings.add(`${kind} size`, label, `${given}, ${problem}. ${hint}`);
  };

  for (const load of network.loads) if (load.inService) check("Load", load, highestLoadKa(network, load.bus));
  for (const generator of network.staticGenerators) {
    if (!generator.inService) continue;
    check("Static generator", generator, highestLoadKa(network, generator.bus));
    if (generator.pMw * generator.scaling < 0) {
      const text = `pMw is ${generator.pMw}, so it draws power. Power fed in is positive.`;
      warnings.add("negative generation", describe(network, "Static generator", generator), text);
    }
  }
  for (const generator of network.generators) if (generator.inService) check("Generator", generator, 60);
  for (const shunt of network.shunts) if (shunt.inService) check("Shunt", shunt, 6);
}

type Power = Named & { bus: BusId; pMw: number; qMvar?: number; scaling?: number; step?: number };

/** The highest current that a single load could draw at the voltage of its bus. */
function highestLoadKa(network: Network, bus: BusId): number {
  const { vnKv } = network.buses.get(bus);
  return vnKv <= 1 ? 3.6 : vnKv <= 60 ? 5 : 6;
}

/**
 * What everything connected to a bus can carry together. Infinity when that is unknown, or at an external grid.
 *
 * A limit in the wrong unit counts as unknown. Otherwise it would hide a load in the wrong unit.
 */
function capacityAtBuses(network: Network, lines: readonly Line[], transformers: readonly Transformer[]): Float64Array {
  const capacity = new Float64Array(network.buses.size);
  for (const line of lines) {
    const kv = network.buses.get(line.fromBus).vnKv;
    const isWrong = isLimitInAmps(line, kv) || isPercentage(line.df);
    const mva = isWrong ? Infinity : Math.sqrt(3) * kv * (line.maxIKa ?? Infinity) * line.df * line.parallel;
    capacity[line.fromBus] += mva;
    capacity[line.toBus] += mva;
  }
  for (const transformer of transformers) {
    const isWrong = isRatingInKva(transformer) || isPercentage(transformer.df);
    const mva = isWrong ? Infinity : transformer.snMva * transformer.df * transformer.parallel;
    capacity[transformer.hvBus] += mva;
    capacity[transformer.lvBus] += mva;
  }
  for (const grid of network.externalGrids) if (grid.inService) capacity[grid.bus] = Infinity;
  return capacity;
}
