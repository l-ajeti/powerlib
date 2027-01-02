// Compares what roofs with a limit feed in in every quarter hour of a year with a separate calculation in Python, for 26 measured
// homes. Prints a table for docs/validation.md, as a part of npm run bench. tools/reference/feed_in.py more writes the files for it.
import { readFileSync } from "node:fs";
import { type BatteryInput, Network, runTimeSeries } from "../src/index.ts";

const YEAR = 35_040;
interface Case {
  readonly home: number;
  readonly solarMw: number;
  readonly percent: number;
  readonly batteries: ReadonlyArray<Omit<BatteryInput, "bus">>;
}

const urlOf = (file: string): URL => new URL(`reference/more/feed-in/${file}`, import.meta.url);
function numbersIn(file: string): Float64Array[] {
  const bytes = readFileSync(urlOf(file));
  const all = new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return Array.from({ length: all.length / YEAR }, (_, i) => all.subarray(i * YEAR, (i + 1) * YEAR));
}
const cases = JSON.parse(readFileSync(urlOf("cases.json"), "utf8")) as Case[];
const expected = numbersIn("powers.f64");
const [south] = numbersIn("south.f64");

const network = new Network();
network.addBus({ name: "Grid", vnKv: 0.4 });
network.addExternalGrid({ bus: "Grid" });
for (const { home, solarMw, percent, batteries } of cases) {
  const bus = network.addBus({ vnKv: 0.4 });
  network.addSwitch({ bus, toBus: "Grid" });
  network.addLoad({ bus, pMw: 0, profile: `home ${home}` });
  network.addStaticGenerator({ bus, pMw: solarMw, profile: "south", maxFeedInPercent: percent });
  for (const battery of batteries) network.addBattery({ bus, ...battery });
}
const homes = Object.fromEntries(numbersIn("homes.f64").map((kw, i) => [`home ${i} [kW]`, kw]));
const off = new Float64Array(cases.length);
const year = runTimeSeries(network, {
  profiles: { values: { south, ...homes }, stepMinutes: 15 },
  onMoment({ step, result }) {
    if (!result.converged) throw new Error(result.reason);
    result.staticGenerators.forEach(({ pMw }, i) => (off[i] = Math.max(off[i], Math.abs(pMw * 1e6 - expected[i][step] * 1000))));
  },
});
if (year.calculated !== YEAR) throw new Error(`Only ${year.calculated} steps have a result.`);

console.log("\n| Limit | Battery | Homes | Quarter hours | Lost by each (kWh) | Largest difference of energy (Wh) | Of power (W) |");
console.log("|--:|---|--:|--:|--:|--:|--:|");
const keyOf = ({ percent, batteries }: Case): string => JSON.stringify({ percent, batteries });
for (const key of new Set(cases.map(keyOf))) {
  const mine = [...cases.keys()].filter((i) => keyOf(cases[i]) === key);
  const { percent, batteries: [battery] } = cases[mine[0]];
  const lost = mine.map((i) => year.heldBack![i].mwh * 1000);
  const wanted = mine.map((i) => south.reduce((sum, share, step) => sum + cases[i].solarMw * 1000 * share - expected[i][step], 0) / 4);
  const offWh = Math.max(...lost.map((kwh, k) => Math.abs(kwh - wanted[k]) * 1000));
  const range = [Math.min(...lost), Math.max(...lost)].map((kwh) => Math.round(kwh).toLocaleString("en")).join(" to ");
  const name = battery ? `${battery.capacityMwh! * 1000} kWh, ${battery.charging ?? "own solar"}` : "none";
  const worst = Math.max(...mine.map((i) => off[i]));
  console.log(`| ${[`${percent}%`, name, mine.length, (mine.length * YEAR).toLocaleString("en"), range, offWh.toExponential(0), worst.toExponential(0)].join(" | ")} |`);
}
