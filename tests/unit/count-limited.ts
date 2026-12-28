import { expect } from "vitest";
import type { ConvergedPowerFlow, Network } from "../../src/index.ts";

/** Generators hold their voltage, or are at a limit that explains why not. Returns how many are at a limit. */
export function countLimited(network: Network, result: ConvergedPowerFlow): number {
  for (const { id, qMvar, limitedBy } of result.generators) {
    const { bus, vmPu, inService, minQMvar = -Infinity, maxQMvar = Infinity } = network.generators.get(id);
    const { vmPu: actual, energised } = result.buses[bus];
    if (!inService || !energised) {
      expect([qMvar, limitedBy]).toEqual([0, undefined]);
    } else if (limitedBy === "maxQMvar") {
      expect([qMvar, actual < vmPu]).toEqual([maxQMvar, true]);
    } else if (limitedBy === "minQMvar") {
      expect([qMvar, actual > vmPu]).toEqual([minQMvar, true]);
    } else {
      expect(actual).toBeCloseTo(vmPu, 9);
      expect(qMvar).toBeGreaterThan(minQMvar - 1e-6);
      expect(qMvar).toBeLessThan(maxQMvar + 1e-6);
    }
  }
  return result.generators.filter(({ limitedBy }) => limitedBy !== undefined).length;
}
