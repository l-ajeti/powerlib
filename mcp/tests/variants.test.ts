import type { GridChanges, GridInput } from "powerlib";
import { describe, expect, test } from "vitest";
import { GridStore } from "../src/grid-store.ts";
import { runPowerFlowTool } from "../src/run-power-flow.ts";

const tool = runPowerFlowTool(new GridStore());
const run = (args: Record<string, unknown>): string => tool.run(args);

const HOUSES = [1, 2, 3, 4];
const STREET: GridInput = {
  buses: [{ name: "Station", vnKv: 0.4 }, ...HOUSES.map((house) => ({ name: `House ${house}`, vnKv: 0.4 }))],
  externalGrids: [{ name: "Net", bus: "Station" }],
  lines: HOUSES.map((house) => ({
    name: `Cable ${house}`, fromBus: house === 1 ? "Station" : `House ${house - 1}`, toBus: `House ${house}`, lengthKm: 0.05, stdType: "NAYY 4x120 SE",
  })),
  loads: HOUSES.map((house) => ({ name: `Home ${house}`, bus: `House ${house}`, pMw: 0.006 })),
};
const DAY = { home: Array.from({ length: 24 }, (_, hour) => (hour > 16 && hour < 22 ? 1 : 0.2)) };
const SOLAR: GridChanges = { staticGenerators: [{ name: "Solar *", every: 1, pMw: 0.0046 }] };
const CABLE: GridChanges = { lines: [{ name: "*", parallel: 2 }] };
/** The names of the variants in the first table, in the order of their rows. */
const rowsIn = (text: string): string[] => {
  const table = text.split("\n\n").find((part) => part.startsWith("variant | what is different"))!;
  return table.split("\n").slice(1).map((row) => row.split(" | ")[0]);
};
const withoutId = (text: string): string => text.replace(/^gridId: .*\n/, "");

describe("a variant without changes", () => {
  test("is the grid that all others start from, so there is no second row for that", () => {
    for (const same of [{ name: "As it is" }, { name: "As it is", loads: [] }, { name: "As it is", loads: null }]) {
      const text = run({ grid: STREET, variants: [{ name: "Solar", ...SOLAR }, same, { name: "Cable", ...CABLE }] });
      expect(rowsIn(text)).toEqual(["As it is", "Solar", "Cable"]);
      // Apart from its name, it is the answer without it.
      const others = run({ grid: STREET, variants: [{ name: "Solar", ...SOLAR }, { name: "Cable", ...CABLE }] });
      expect(text.replaceAll("As it is |", "0 |")).toBe(others);
    }
    expect(rowsIn(run({ grid: STREET, variants: [{ name: "As it is" }] }))).toEqual(["As it is"]);
    expect(rowsIn(run({ grid: STREET, variants: [{}, { name: "Solar", ...SOLAR }] }))).toEqual(["1", "Solar"]);
  });

  test("still has its row if all others have mistakes", () => {
    const wrong = { name: "Wrong", loads: [{ name: "Hoem 1", pMw: 1 }] };
    const text = run({ grid: STREET, variants: [wrong, { name: "As it is" }] });
    expect(rowsIn(text)).toEqual(["As it is"]);
    expect(text).toContain("\n\nNot calculated, because of mistakes:\n- Wrong: There is no load named \"Hoem 1\".");
    expect(() => run({ grid: STREET, variants: [wrong] })).toThrow("Every variant has a mistake:\n- Wrong: ");
  });

  test("is no second one over time either", () => {
    const grid = { ...STREET, loads: STREET.loads!.map((load) => ({ ...load, profile: "home" })) };
    const overTime = { profiles: DAY };
    const variants = [{ name: "As it is" }, { name: "Solar", ...SOLAR }];
    const text = run({ grid, variants, overTime });
    expect(rowsIn(text)).toEqual(["As it is", "Solar"]);
    expect(text.replaceAll("As it is |", "0 |")).toBe(run({ grid, variants: variants.slice(1), overTime }));
    // Nothing follows any values there until a variant says so.
    const still = run({ grid: STREET, variants: [{ name: "As it is" }, { name: "Homes", loads: [{ name: "*", profile: "home" }] }], overTime });
    expect(still).toContain('"As it is" has no row, because no load or generator in it follows any values.');
    expect(rowsIn(still)).toEqual(["Homes"]);
    expect(() => run({ grid: STREET, variants: [{ name: "As it is" }], overTime })).toThrow(
      "Every variant has a mistake:\n- As it is: No load or generator follows any values.",
    );
  });
});

describe("variants that came out the same", () => {
  const why = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("Check the changes of "));

  test("are named, with what has changed nothing", () => {
    // This is what an AI model once sent for "homes at 20%".
    const variants = [{ name: "Sunny noon", ...SOLAR }, { name: "Homes at 20%", ...SOLAR, loads: [{ name: "*", scaling: 1 }] }];
    const message = 'Check the changes of "Homes at 20%", because it is the same grid as "Sunny noon". Every load (4): already like that.';
    const text = run({ grid: STREET, variants });
    expect(why(text)).toEqual([message]);
    expect(text.indexOf(message)).toBeLessThan(text.indexOf("variant | what is different"));
    expect(why(run({ grid: STREET, variants: variants.map((one) => ({ ...one, loads: [{ name: "*", profile: "home" }] })), overTime: { profiles: DAY } })))
      .toEqual(['Check the changes of "Homes at 20%", because it is the same grid as "Sunny noon".']);
  });

  test("but not if they differ in anything, or try out the value of today", () => {
    const homes = [0.2, 1, 1.5].map((scaling) => ({ name: `Homes at ${scaling}`, loads: [{ name: "*", scaling }] }));
    const text = run({ grid: STREET, variants: [...homes, { name: "Solar", ...SOLAR }, { name: "Both", ...SOLAR, ...CABLE }] });
    expect(why(text)).toEqual([]);
    expect(text).toContain("\nHomes at 1 | nothing | ");
    // Every second and every third home are both 2 of 4, but not the same two.
    const cars = [2, 3, 2].map((every) => ({ name: `One in ${every}`, loads: [{ name: "Car *", every, pMw: 0.0037 }] }));
    const added = run({ grid: STREET, variants: cars });
    expect(added.match(/Loads "Car \*" added at 2 of 4 buses/g)).toHaveLength(3);
    expect(why(added)).toEqual(['Check the changes of "One in 2 (3)", because it is the same grid as "One in 2".']);
    // Two outages can have the same words for what is out.
    expect(why(run({ grid: STREET, outages: ["lines"] }))).toEqual([]);
    expect(withoutId(run({ grid: STREET, outages: ["lines"] }))).toContain(" | line out | ");
  });
});
