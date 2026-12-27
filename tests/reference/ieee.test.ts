import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type ConvergedPowerFlow, Network, runPowerFlow } from "../../src/index.ts";

/** What the files say about a bus. */
interface Bus {
  name: string;
  /** The published solution. */
  vmPu: number;
  vaDegree: number;
  /** The voltage that a generator should hold here. */
  wantedPu: number | undefined;
}

const BASE_MVA = 100;
/** Any voltage will do, because everything is in per unit. With this one, 1 pu is 100 ohm. */
const KV = 100;
const OHM = KV ** 2 / BASE_MVA;

/** Builds one of the grids straight from its file in the IEEE Common Data Format. */
function readIeee(count: number): { network: Network; buses: Bus[] } {
  const text = readFileSync(new URL(`./ieee/ieee${count}cdf.txt`, import.meta.url), "utf8").split("\n");
  /** The rows of a section, each as a function that returns the number in the given columns. */
  const section = (title: string) => {
    const rows = text.slice(text.findIndex((row) => row.startsWith(title)) + 1);
    const end = rows.findIndex((row) => row.startsWith("-999"));
    return rows.slice(0, end).map((row) => (first: number, last: number) => Number(row.slice(first - 1, last)));
  };

  const network = new Network({ frequencyHz: 60, baseMva: BASE_MVA });
  const buses = section("BUS DATA").map((column): Bus => {
    const bus = String(column(1, 4));
    const type = column(25, 26);
    const [vmPu, vaDegree, wantedPu] = [column(28, 33), column(34, 40), column(85, 90)];
    const pMw = column(60, 67);
    network.addBus({ name: bus, vnKv: KV });
    network.addLoad({ bus, pMw: column(41, 49), qMvar: column(50, 59) });
    network.addShunt({ bus, pMw: column(107, 114) * BASE_MVA, qMvar: -column(115, 122) * BASE_MVA });
    if (type === 3) network.addExternalGrid({ bus, vmPu: wantedPu, vaDegree });
    if (type === 2) {
      const [maxQMvar, minQMvar] = [column(91, 98), column(99, 106)];
      network.addGenerator({ name: bus, bus, pMw, vmPu: wantedPu, minQMvar, maxQMvar });
    }
    return { name: bus, vmPu, vaDegree, wantedPu: type === 2 ? wantedPu : undefined };
  });
  for (const column of section("BRANCH DATA")) {
    const [first, second] = [String(column(1, 4)), String(column(6, 9))];
    const [r, x, b, ratio] = [column(20, 29), column(30, 40), column(41, 50), column(77, 82)];
    if (ratio === 0) {
      const cNfPerKm = (b / OHM / (2 * Math.PI * network.frequencyHz)) * 1e9;
      network.addLine({ fromBus: first, toBus: second, lengthKm: 1, rOhmPerKm: r * OHM, xOhmPerKm: x * OHM, cNfPerKm });
    } else {
      network.addTransformer({
        hvBus: first, lvBus: second, snMva: BASE_MVA, vnHvKv: KV * ratio, vnLvKv: KV,
        vkPercent: 100 * Math.hypot(r, x), vkrPercent: 100 * r, i0Percent: -100 * b,
      });
    }
  }
  return { network, buses };
}

function solve(network: Network): ConvergedPowerFlow {
  const result = runPowerFlow(network, { enforceReactiveLimits: true });
  if (!result.converged) throw new Error(result.reason);
  return result;
}

/**
 * Two published voltages cannot be right. These values follow from the published voltages of the neighbouring buses,
 * since neither bus has a load.
 */
const MISPRINTS: Record<string, { vmPu: number; vaDegree: number }> = {
  "57 buses, bus 46": { vmPu: 1.0596, vaDegree: -11.1 },
  "118 buses, bus 30": { vmPu: 0.9855, vaDegree: 18.79 },
};

test.each([
  [14, 0.0014, 0.02],
  [30, 0.0007, 0.44],
  [57, 0.001, 0.06],
  [118, 0.0011, 0.32],
])("the IEEE grid with %d buses matches its published solution", (count, mostPu, mostDegrees) => {
  const { network, buses } = readIeee(count);
  const result = solve(network);
  expect(buses.length).toBe(count);
  const errors = buses.map((bus) => {
    const { vmPu, vaDegree } = MISPRINTS[`${count} buses, bus ${bus.name}`] ?? bus;
    const found = result.bus(bus.name);
    return [Math.abs(found.vmPu - vmPu), Math.abs(found.vaDegree - vaDegree)];
  });
  expect(Math.max(...errors.map(([pu]) => pu))).toBeLessThan(mostPu);
  expect(Math.max(...errors.map(([, degrees]) => degrees))).toBeLessThan(mostDegrees);
});

test.each([
  [30, ["2"]],
  [118, ["19", "32", "34", "92", "103"]],
])("in the IEEE grid with %d buses, the same generators cannot hold their voltage", (count, expected) => {
  const { network, buses } = readIeee(count);
  const missed = buses.filter(({ vmPu, wantedPu = vmPu }) => vmPu !== wantedPu).map(({ name }) => name);
  expect(missed).toEqual(expected);
  const limited = solve(network).generators.filter(({ limitedBy }) => limitedBy !== undefined).map(({ name }) => name);
  expect(limited).toEqual(expect.arrayContaining(expected));
});
