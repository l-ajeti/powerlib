import { expect, test } from "vitest";
import { runPowerFlow } from "../../src/index.ts";
import { buildNetwork, readGrid } from "../reference/grid-file.ts";
import { READY } from "../reference/ready.ts";

/** Grids whose data really is odd, and what the checks say about them. */
const TRUE_FINDINGS: Record<string, RegExp[]> = {
  // pandapower has all 17 tap changers of this grid on the wrong side. On the other side, the lowest voltage is
  // 0.936 pu at this same bus, as IEEE published it.
  case57: [/^Bus 30: 0\.72 pu is far below what a real grid runs at\./],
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
