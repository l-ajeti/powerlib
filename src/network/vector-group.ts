/** How a winding is connected: as a star (y), a delta (d) or a zigzag (z). With an n, its star point is earthed. */
export type Winding = "y" | "yn" | "d" | "z" | "zn";

export interface VectorGroup {
  /** From high to low voltage. */
  readonly windings: readonly Winding[];
  /** How far each winding lags behind the first one, in degrees. Undefined where the name has no number. */
  readonly shiftDegree: ReadonlyArray<number | undefined>;
  /** Whether there is a delta winding besides those with a bus. It helps the core with currents to earth. */
  readonly hasInnerDelta: boolean;
}

/**
 * Reads the name of a connection, such as "Dyn5" for two windings or "YNyn0d5" for three. Each number stands for 30 degrees.
 * An autotransformer such as "YNa0" lets currents to earth through like YNyn. With two windings on buses, there can be a
 * delta winding inside, as in "YNyn0d5" or "YNyn0+d". Undefined if the name makes no sense, or if it can mean two things.
 */
export function readVectorGroup(name: string, count: 2 | 3): VectorGroup | undefined {
  // Some people write the 0 of the first winding as well, as in "YN0yn0d5". "Y0" is not clear, because it was once used for YN.
  const text = name.toLowerCase().replace(/[\s,/+()-]/g, "").replace(/^(yn|zn|d)0/, "$1");
  const next = String.raw`(yn|zn|y|z|d|a)(\d{1,2})?`.repeat(count - 1);
  const [, first, ...others] = new RegExp(`^(yn|zn|y|z|d)${next}${count === 2 ? String.raw`(d\d{0,2})?` : ""}$`).exec(text) ?? [];
  if (first === undefined) return undefined;
  const inner = count === 2 ? others.pop() : undefined;
  const windings = [first, ...others.filter((_, i) => i % 2 === 0)];
  const numbers = others.filter((_, i) => i % 2 === 1).map((digits) => (digits === undefined ? undefined : Number(digits)));
  if (numbers.some((number) => number !== undefined && number > 12)) return undefined;
  if (windings.includes("a") && first !== "yn") return undefined;
  return {
    windings: windings.map((winding) => (winding === "a" ? "yn" : winding) as Winding),
    shiftDegree: [0, ...numbers.map((number) => (number === undefined ? undefined : 30 * (number % 12)))],
    hasInnerDelta: inner !== undefined,
  };
}

export const isEarthed = (winding: Winding): boolean => winding.endsWith("n");
