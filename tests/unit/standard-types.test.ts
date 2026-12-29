import { expect, test } from "vitest";
import { lineTypes, renamedLineTypes, transformerTypes } from "../../src/network/standard-types.ts";
import { readVectorGroup } from "../../src/network/vector-group.ts";

/** Resistance in ohm for 1 km with 1 mm² at 20 °C. */
const COPPER = 17.24;
const ALUMINIUM = 28.26;

/** A name such as "490-AL1/64-ST1A 4-bundle 380.0" says how many conductors each phase has. */
const conductorsIn = (name: string): number => Number(/(\d)-bundle/.exec(name)?.[1] ?? 1);

test("every standard line has about the resistance of its metal, and never less", () => {
  for (const [name, { rOhmPerKm }] of Object.entries(lineTypes)) {
    // Names such as "15-AL1/3-ST1A 0.4" have rounded cross-sections, so the real one can be up to 0.5 mm² larger.
    const squareMm = (Number(/(\d+)(?: SE| RM|-AL1)/.exec(name)![1]) + 0.5) * conductorsIn(name);
    const comparedToMetal = (rOhmPerKm * squareMm) / (name.startsWith("N2X") ? COPPER : ALUMINIUM);
    expect(comparedToMetal, name).toBeGreaterThan(1);
    expect(comparedToMetal, name).toBeLessThan(1.2);
  }
});

test("the reactance and the capacitance of every overhead line belong together", () => {
  for (const [name, { kind, xOhmPerKm, cNfPerKm }] of Object.entries(lineTypes)) {
    if (kind !== "overhead") continue;
    // Both depend on the distance between the phases, compared to the radius of a conductor or bundle. Its logarithm is
    // x / (2 pi f * 0.2 mH/km) minus the part of the field inside the conductors, and c is 2 pi epsilon0 divided by it.
    const logarithm = xOhmPerKm / (2 * Math.PI * 50 * 0.2e-3) - 1 / (4 * conductorsIn(name));
    const expected = (2 * Math.PI * 8.854) / logarithm;
    expect(Math.abs(cNfPerKm / expected - 1), name).toBeLessThan(0.06);
  }
});

test("a bundle has the data of all its conductors, and replaces pandapower's line", () => {
  const bundles = Object.keys(lineTypes).filter((name) => conductorsIn(name) > 1);
  expect(Object.values(renamedLineTypes)).toEqual(bundles);
  expect(Object.keys(lineTypes)).toEqual(expect.not.arrayContaining(Object.keys(renamedLineTypes)));
  for (const name of bundles as Array<keyof typeof lineTypes>) {
    const single = lineTypes[`${name.split(" ")[0]} 110.0` as keyof typeof lineTypes];
    expect(lineTypes[name].rOhmPerKm * conductorsIn(name), name).toBeCloseTo(single.rOhmPerKm, 9);
    expect(lineTypes[name].maxIKa / conductorsIn(name), name).toBeCloseTo(single.maxIKa, 9);
  }
});

test("the windings of standard transformers are connected as their phase shift says", () => {
  const known = Object.entries(transformerTypes).flatMap(([name, type]) => ("vectorGroup" in type ? [[name, type] as const] : []));
  for (const [name, { vectorGroup, shiftDegree, vnLvKv }] of known) {
    const group = readVectorGroup(vectorGroup, 2)!;
    expect(group.shiftDegree, name).toEqual([0, shiftDegree]);
    // At low voltage, the fourth conductor needs a star point.
    if (vnLvKv < 1) expect(group.windings[1], name).toMatch(/n$/);
  }
  // Those are too different for one answer.
  expect(Object.keys(transformerTypes).filter((name) => !known.some(([other]) => other === name))).toEqual([
    "160 MVA 380/110 kV", "100 MVA 220/110 kV",
  ]);
});
