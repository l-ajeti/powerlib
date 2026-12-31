/** What values over time are, as the end of their name says. */
export interface Unit {
  readonly kind: "power" | "energy" | "share";
  readonly isReactive: boolean;
  /** How much one of it is in MW or Mvar, in MWh or Mvarh, or as a share. */
  readonly size: number;
}

export interface NameAndUnit {
  /** The name without the unit. */
  readonly name: string;
  readonly unit: Unit | undefined;
}

export const KILOWATT: Unit = { kind: "power", isReactive: false, size: 1e-3 };
const SIZES: Record<string, number> = { "": 1e-6, k: 1e-3, m: 1, g: 1e3 };

// In brackets, more can follow: "Netzlast [MWh] Originalauflösungen".
const IN_BRACKETS = /^(.*?)[\s_]*[[(]\s*(?:in\s+)?([kmg]?)(wh?|varh?|%)\s*[\])]/i;
// A single W at the end can also mean west.
const AT_THE_END = /^(?:(.*?)[\s_/,:-]+(?:in\s+)?)??(?:([kmg])(wh?|varh?)|()(wh))$/i;
const AFTER_IN = /^(.*?)[\s_/,:-]+in\s+()(w|var|%)$/i;

/** Reads "House 1 [kWh]", "House 1 (kW)", "house_1_kw" and "House 1 in kW". */
export function splitUnit(text: string): NameAndUnit {
  const trimmed = text.trim();
  const found = IN_BRACKETS.exec(trimmed) ?? AT_THE_END.exec(trimmed) ?? AFTER_IN.exec(trimmed);
  if (found === null) return { name: trimmed, unit: undefined };
  const [name, prefix, word] = [found[1] ?? "", ...found.slice(2).filter((part) => part !== undefined)];
  const kind = word === "%" ? "share" : /h$/i.test(word) ? "energy" : "power";
  const size = kind === "share" ? 0.01 : SIZES[prefix.toLowerCase()];
  return { name: name.trim() || trimmed, unit: { kind, isReactive: /^var/i.test(word), size } };
}

/** How much 1 in the values is in MW or Mvar. Undefined for factors. */
export function powerOf(unit: Unit | undefined, stepMinutes: number): number | undefined {
  if (unit === undefined || unit.kind === "share") return undefined;
  return unit.kind === "power" ? unit.size : (unit.size * 60) / stepMinutes;
}
