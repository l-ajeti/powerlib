import { expect, test } from "vitest";
import { lineTypes } from "../../src/network/standard-types.ts";

/** Resistance in ohm for 1 km with 1 mm² at 20 °C. */
const COPPER = 17.24;
const ALUMINIUM = 28.26;

test("every standard line has about the resistance of its metal, and never less", () => {
  for (const [name, { rOhmPerKm }] of Object.entries(lineTypes)) {
    // Names such as "15-AL1/3-ST1A 0.4" have rounded cross-sections, so the real one can be up to 0.5 mm² larger.
    const squareMm = Number(/(\d+)(?: SE| RM|-AL1)/.exec(name)![1]) + 0.5;
    const comparedToMetal = (rOhmPerKm * squareMm) / (name.startsWith("N2X") ? COPPER : ALUMINIUM);
    expect(comparedToMetal, name).toBeGreaterThan(1);
    expect(comparedToMetal, name).toBeLessThan(1.2);
  }
});
