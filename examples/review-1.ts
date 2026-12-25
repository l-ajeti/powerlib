// Review 1: try the API. Run it with
//   node examples/review-1.ts
import { Network, runPowerFlow } from "../src/index.ts";

// A 20 kV feeder with a village and a solar park.
const net = new Network();
const substation = net.addBus({ name: "Substation", vnKv: 20 });
const village = net.addBus({ name: "Village", vnKv: 20 });
const solarPark = net.addBus({ name: "Solar park", vnKv: 20 });

// NA2XS2Y 1x150 mm2, a common 20 kV cable.
const cable = { rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 };
net.addLine({ name: "Main cable", fromBus: substation, toBus: village, lengthKm: 6, ...cable });
net.addLine({ name: "Solar cable", fromBus: village, toBus: solarPark, lengthKm: 4, ...cable });

net.addExternalGrid({ bus: substation, vmPu: 1.02 });
net.addStaticGenerator({ bus: solarPark, pMw: 3 });
const demand = net.addLoad({ bus: village, pMw: 4, qMvar: 1.2 });

// 1. Solve and read the results.
const result = runPowerFlow(net);
if (!result.converged) throw new Error(result.reason);
for (const bus of result.buses) console.log(`${bus.name}: ${bus.vmPu.toFixed(4)} pu, ${bus.vaDegree.toFixed(3)} degrees`);
for (const line of result.lines) console.log(`${line.name}: ${line.loadingPercent?.toFixed(1)}% loaded, losing ${(line.plMw * 1000).toFixed(1)} kW`);

// 2. Change something and solve again.
console.log("\nVillage voltage as demand grows:");
for (const pMw of [2, 6, 10]) {
  net.loads.update(demand, { pMw });
  const next = runPowerFlow(net);
  if (next.converged) console.log(`${pMw} MW: ${next.bus(village).vmPu.toFixed(4)} pu`);
}

// 3. A mistake in the input names the equipment and the field.
try {
  net.addLine({ name: "Spare cable", fromBus: substation, toBus: village, lengthKm: -2, ...cable });
} catch (error) {
  console.log(`\n${(error as Error).message}`);
}

// 4. A demand the grid cannot carry is a result, not a crash.
net.loads.update(demand, { pMw: 500 });
const overloaded = runPowerFlow(net);
if (!overloaded.converged) console.log(overloaded.reason);
