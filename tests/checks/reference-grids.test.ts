import { expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildNetwork, readGrid } from "../reference/grid-file.ts";
import { READY } from "../reference/ready.ts";

/** Generators that would need more reactive power than they have, because pandapower does not enforce the limits. */
const beyond = (field: "minQMvar" | "maxQMvar", ...ids: number[]): RegExp => {
  const others = ids.slice(1).map((id) => `.*Generator ${id} `).join("");
  return new RegExp(`^Generator ${ids[0]} .*: holding .* pu takes .* Mvar, but ${field} is .*${others}`);
};

/** Grids whose data really is odd, and what the checks say about them. */
const TRUE_FINDINGS: Record<string, RegExp[]> = {
  case4gs: [beyond("maxQMvar", 0)],
  case5: [beyond("maxQMvar", 0)],
  case_ieee30: [beyond("maxQMvar", 0, 2, 3, 4)],
  case39: [beyond("minQMvar", 6)],
  case118: [beyond("minQMvar", 8, 14, 15, 41, 46), beyond("maxQMvar", 44)],
  case300: [beyond("maxQMvar", 0, 1, 2, 3, 4, 21), beyond("minQMvar", 55), beyond("minQMvar", 58)],
  case1354pegase: [beyond("maxQMvar", 15, 25, 41, 45, 57, 97)],
  example_simple: [beyond("maxQMvar", 0)],
  // pandapower has all 17 tap changers of this grid on the wrong side. On the other side, the lowest voltage is
  // 0.936 pu at this same bus, as IEEE published it.
  case57: [/^Bus 30: 0\.72 pu is far below what a real grid runs at\./],
  // Every cable has a limit of 1 kA, which is only a stand-in.
  small_joined_buses: [/^Bus 9: no voltage, .* 3 MW of load there gets no power\.$/],
  small_open_lines: [/^Bus 4: no voltage, .* 0\.5 MW of load there gets no power\.$/],
  small_open_transformers_t: [/^Bus 4: no voltage, .* 0\.1 MW of load there gets no power\.$/],
  small_open_transformers_pi: [/^Bus 4: no voltage, .* 0\.1 MW of load there gets no power\.$/],
  small_open_three_windings_t: [/^Bus 7: no voltage, .* 5 MW of load there gets no power\.$/],
  small_open_three_windings_pi: [/^Bus 7: no voltage, .* 5 MW of load there gets no power\.$/],
  small_sections_without_supply: [
    /^Bus 2, .* and Bus 7: no voltage, .* 0\.4 MW of load .* give it an externalGrid in place of its main generator\.$/,
  ],
  cigre_lv: [/^Line 0 .*: maxIKa 1 does not fit rOhmPerKm 0\.162: .* The same goes for .* Others have the same problem with other values: .* more\.$/],
};

test.each(READY)("%s raises no false alarm", (name) => {
  const { network, options } = buildNetwork(readGrid(name));
  const { warnings } = runPowerFlow(network, options);
  const expected = TRUE_FINDINGS[name] ?? [];
  expect(warnings).toEqual(expected.map((message) => expect.stringMatching(message)));
});

test("the odd voltage in case57 comes from its tap changers", () => {
  const { network, options } = buildNetwork(readGrid("case57"));
  for (const { id, tapSide } of network.transformers) {
    network.transformers.update(id, { tapSide: tapSide === "hv" ? "lv" : "hv" });
  }
  const result = runPowerFlow(network, options);
  if (!result.converged) throw new Error(result.reason);
  const lowest = [...result.buses].sort((a, b) => a.vmPu - b.vmPu)[0];
  expect([lowest.id, lowest.vmPu.toFixed(3)]).toEqual([30, "0.936"]);
  expect(result.warnings).toEqual([]);
});
