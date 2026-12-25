// A village and a solar park on a 20 kV feeder, supplied by the 110 kV grid. Run it with
//   node examples/village.ts
import { Network, runPowerFlow } from "../src/index.ts";

const net = new Network();
net.addBus({ name: "110 kV grid", vnKv: 110 });
net.addBus({ name: "Substation", vnKv: 20 });
net.addBus({ name: "Village", vnKv: 20 });
net.addBus({ name: "Solar park", vnKv: 20 });

net.addExternalGrid({ bus: "110 kV grid" });
net.addTransformer({
  name: "Main transformer", hvBus: "110 kV grid", lvBus: "Substation",
  snMva: 25, vnHvKv: 110, vnLvKv: 20, vkPercent: 12, vkrPercent: 0.41, pfeKw: 14, i0Percent: 0.07, shiftDegree: 150,
  tapSide: "hv", tapPos: -2, tapMin: -9, tapMax: 9, tapStepPercent: 1.5,
});

// NA2XS2Y 1x150 mm2, a common 20 kV cable.
const cable = { rOhmPerKm: 0.206, xOhmPerKm: 0.116, cNfPerKm: 250, maxIKa: 0.319 };
net.addLine({ name: "Main cable", fromBus: "Substation", toBus: "Village", lengthKm: 6, ...cable });
net.addLine({ name: "Solar cable", fromBus: "Village", toBus: "Solar park", lengthKm: 4, ...cable });

net.addStaticGenerator({ bus: "Solar park", pMw: 3 });
net.addLoad({ name: "Village demand", bus: "Village", pMw: 4, qMvar: 1.2 });

// 1. Solve and read the results.
const result = runPowerFlow(net);
if (!result.converged) throw new Error(result.reason);
for (const bus of result.buses) console.log(`${bus.name}: ${bus.vmPu.toFixed(4)} pu, ${bus.vaDegree.toFixed(3)} degrees`);
for (const item of [...result.transformers, ...result.lines]) {
  console.log(`${item.name}: ${item.loadingPercent?.toFixed(1)}% loaded, losing ${(item.plMw * 1000).toFixed(1)} kW`);
}

// 2. Change something and solve again.
console.log("\nVillage voltage as demand grows:");
for (const pMw of [2, 6, 10]) {
  net.loads.update("Village demand", { pMw });
  const next = runPowerFlow(net);
  if (next.converged) console.log(`${pMw} MW: ${next.bus("Village").vmPu.toFixed(4)} pu`);
}

// 3. A mistake in the input names the equipment and the field.
try {
  net.addLoad({ bus: "Vilage", pMw: 1 });
} catch (error) {
  console.log(`\n${(error as Error).message}`);
}

// 4. A demand the grid cannot carry is a result, not a crash.
net.loads.update("Village demand", { pMw: 500 });
const overloaded = runPowerFlow(net);
if (!overloaded.converged) console.log(overloaded.reason);
