// A village and a solar park on a 20 kV feeder, supplied by the 110 kV grid. Run it with
//   node examples/village.ts
import { Network, runPowerFlow, summarize } from "../src/index.ts";

const net = new Network();
net.addBus({ name: "110 kV grid", vnKv: 110 });
net.addBus({ name: "Substation", vnKv: 20 });
net.addBus({ name: "Village", vnKv: 20 });
net.addBus({ name: "Solar park", vnKv: 20 });

net.addExternalGrid({ bus: "110 kV grid" });
net.addTransformer({
  name: "Main transformer", hvBus: "110 kV grid", lvBus: "Substation", stdType: "25 MVA 110/20 kV", tapPos: -2,
});
const stdType = "NA2XS2Y 1x150 RM/25 12/20 kV";
net.addLine({ name: "Main cable", fromBus: "Substation", toBus: "Village", lengthKm: 6, stdType });
net.addLine({ name: "Solar cable", fromBus: "Village", toBus: "Solar park", lengthKm: 4, stdType });

net.addStaticGenerator({ bus: "Solar park", pMw: 3 });
net.addLoad({ name: "Village demand", bus: "Village", pMw: 4, qMvar: 1.2 });

// 1. Solve, and read the results in words or by name.
const result = runPowerFlow(net);
console.log(summarize(net, result));
if (result.converged) console.log(`\nThe main cable loses ${(result.line("Main cable").plMw * 1000).toFixed(1)} kW.`);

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
