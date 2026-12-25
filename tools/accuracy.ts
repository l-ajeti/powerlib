// Prints how closely powerlib matches pandapower on every supported grid. Run it with
//   node tools/accuracy.ts
import { runPowerFlow } from "../src/index.ts";
import { buildNetwork, readGrid, worstDeviations } from "../tests/reference/grid-file.ts";
import { READY } from "../tests/reference/ready.ts";

const rows = READY.map((name) => {
  const file = readGrid(name);
  const { network, options } = buildNetwork(file);
  const result = runPowerFlow(network, options);
  if (!result.converged) return { grid: name, result: result.reason };
  const worst = worstDeviations(file, result);
  const largest = (field: RegExp): string =>
    Math.max(0, ...worst.filter(({ quantity }) => field.test(quantity)).map(({ error }) => error)).toExponential(1);
  return {
    grid: name,
    buses: network.buses.size,
    iterations: result.iterations,
    "voltage (pu)": largest(/vmPu/),
    "angle (deg)": largest(/vaDegree/),
    "power (MW, Mvar)": largest(/Mw|Mvar/),
    "current (kA)": largest(/Ka/),
  };
});
console.table(rows);
