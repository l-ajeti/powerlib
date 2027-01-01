// Compares what batteries do in every quarter hour of a year with a separate calculation in Python, for 26 measured homes. Prints
// a table for docs/validation.md, as a part of npm run bench. tools/reference/batteries.py more writes the files for it.
import { readFileSync } from "node:fs";
import { type BatteryInput, Network, runTimeSeries } from "../src/index.ts";

const YEAR = 35_040;
type Battery = Omit<BatteryInput, "bus">;

const urlOf = (file: string): URL => new URL(`reference/more/batteries/${file}`, import.meta.url);
function numbersIn(file: string): Float64Array[] {
  const bytes = readFileSync(urlOf(file));
  const all = new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return Array.from({ length: all.length / YEAR }, (_, i) => all.subarray(i * YEAR, (i + 1) * YEAR));
}

interface Case {
  readonly home: number;
  readonly solarMw: number;
  readonly battery: Battery;
}

/** What all of these batteries draw at each step in kW. Every one has a home of its own. */
function charge(homes: readonly Float64Array[], south: Float64Array, cases: readonly Case[]): Float64Array[] {
  const network = new Network();
  network.addBus({ name: "Grid", vnKv: 0.4 });
  network.addExternalGrid({ bus: "Grid" });
  for (const { home, solarMw, battery } of cases) {
    const bus = network.addBus({ vnKv: 0.4 });
    network.addSwitch({ bus, toBus: "Grid" });
    network.addLoad({ bus, pMw: 0, profile: `home ${home}` });
    network.addStaticGenerator({ bus, pMw: solarMw, profile: "south" });
    network.addBattery({ bus, ...battery });
  }
  const values = { south, ...Object.fromEntries(homes.map((kw, i) => [`home ${i} [kW]`, kw])) };
  const powers = cases.map(() => new Float64Array(YEAR));
  const year = runTimeSeries(network, {
    profiles: { values, stepMinutes: 15 },
    onMoment({ step, result }) {
      if (!result.converged) throw new Error(result.reason);
      result.batteries!.forEach(({ pMw }, i) => (powers[i][step] = pMw * 1000));
    },
  });
  if (year.calculated !== YEAR) throw new Error(`Only ${year.calculated} steps have a result.`);
  return powers;
}

const { cases, better } = JSON.parse(readFileSync(urlOf("cases.json"), "utf8")) as { cases: Case[]; better: number[] };
const powers = charge(numbersIn("homes.f64"), numbersIn("south.f64")[0], cases);
const expected = numbersIn("powers.f64");

console.log("\n| Battery | Homes | Quarter hours | Largest difference (W) |");
console.log("|---|--:|--:|--:|");
const keys = [...new Set(cases.map(({ battery }) => JSON.stringify(battery)))];
for (const key of keys) {
  const mine = [...cases.keys()].filter((i) => JSON.stringify(cases[i].battery) === key);
  const { capacityMwh, snMva = capacityMwh / 2, efficiencyPercent = 90, charging = "own solar" } = JSON.parse(key) as Battery;
  const off = Math.max(...mine.map((i) => powers[i].reduce((most, kw, step) => Math.max(most, Math.abs(kw - expected[i][step])), 0)));
  const battery = `${capacityMwh * 1000} kWh, ${snMva * 1000} kW, ${efficiencyPercent}%, ${charging}`;
  console.log(`| ${[battery, mine.length, (mine.length * YEAR).toLocaleString("en"), (off * 1000).toExponential(0)].join(" | ")} |`);
}
const [days, lower] = [(better.length * YEAR) / 96, Math.max(...better) * 1000];
console.log(`\nOn ${days.toLocaleString("en")} days with solar peak, no way to charge lowers the highest power into the grid by another ${lower.toExponential(0)} W.`);
