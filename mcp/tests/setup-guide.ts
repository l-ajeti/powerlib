import { readFileSync } from "node:fs";

export const GUIDE = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/** The question that the setup guide ends with, as an AI would put it to the server. */
export const QUESTION = {
  grid: {
    buses: [{ name: "Grid", vnKv: 20 }, { name: "Village", vnKv: 20 }],
    externalGrids: [{ name: "Supply", bus: "Grid" }],
    lines: [{ name: "Cable", fromBus: "Grid", toBus: "Village", lengthKm: 10, stdType: "NA2XS2Y 1x150 RM/25 12/20 kV" }],
    loads: [{ name: "Homes", bus: "Village", pMw: 6, qMvar: 2 }],
  },
};

/** What the guide should call the right answer, going by what the server says. */
export function rightAnswer(text: string): string {
  const found = /from ([\d.]+) pu \(([\d.]+) kV\) at Village.*Line "Cable" ([\d.]+)%.*Losses: ([\d.]+) MW/s.exec(text);
  const [, voltage, inKv, loading, losses] = (found ?? [0, 0, 0, 0, 0]).map(Number);
  return `The right answer is ${voltage} pu or ${inKv} kV, ${loading}%, and ${losses.toFixed(2)} MW.`;
}
