import type { BusId, Phase } from "../network/equipment.ts";
import { type GridModel, SLACK } from "./grid-model.ts";
import { PHASES } from "./phases.ts";

/** Turns a text into a number that looks like chance (FNV-1a). */
function numberFrom(text: string): number {
  let number = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) number = Math.imul(number ^ text.charCodeAt(i), 0x01000193);
  return number;
}

/** Lets every bit of a number change all others (the end of MurmurHash3). */
function mixed(number: number): number {
  let bits = Math.imul(number ^ (number >>> 16), 0x85ebca6b);
  bits = Math.imul(bits ^ (bits >>> 13), 0xc2b2ae35);
  return (bits ^ (bits >>> 16)) >>> 0;
}

/**
 * Draws a phase for each of these names. It only depends on the name and the number of the draw. So nothing else in the grid
 * changes it, and two variants of a grid can be compared draw by draw.
 */
export function phasesByChance(names: readonly string[]): (draw: number) => Phase[] {
  const numbers = names.map(numberFrom);
  return (draw) => numbers.map((number) => PHASES[mixed(number ^ mixed(draw + 1)) % PHASES.length]);
}

/** Something that can go on a phase, or that is on one already. */
export interface OnePhase {
  readonly bus: BusId;
  /** Undefined if it still needs one. */
  readonly phase: Phase | undefined;
  /** Its highest power. */
  readonly mw: number;
}

/**
 * Goes along one street after the other, and puts everything that needs a phase on the one with the least power so far. If
 * all are of the same size, that is L1, L2, L3, L1 and so on. It needs a model in which each phase has nodes of its own.
 */
export function phasesInTurn(model: GridModel, items: readonly OnePhase[]): Phase[] {
  const order = orderAlongStreets(model);
  const placeOf = ({ bus }: OnePhase): number => order[model.nodeOfBus[bus] / PHASES.length] ?? Infinity;
  const mw = new Float64Array(PHASES.length);
  const found: Phase[] = items.map(({ phase }) => phase ?? PHASES[0]);
  for (const i of [...items.keys()].sort((a, b) => placeOf(items[a]) - placeOf(items[b]) || a - b)) {
    const next = items[i].phase === undefined ? mw.indexOf(Math.min(...mw)) : PHASES.indexOf(items[i].phase!);
    found[i] = PHASES[next];
    mw[next] += items[i].mw;
  }
  return found;
}

/** The number of each place on a walk that follows every street to its end before it turns into the next one. */
function orderAlongStreets({ sequences, type }: GridModel): Int32Array {
  const { size, start, column } = sequences!.usual;
  const order = new Int32Array(size).fill(-1);
  const places = [...order.keys()];
  // What comes last is next, so the walk starts where the power comes in.
  const waiting = places.filter((place) => type[PHASES.length * place] === SLACK).reverse();
  for (let count = 0; waiting.length > 0; ) {
    const place = waiting.pop()!;
    if (order[place] >= 0) continue;
    order[place] = count++;
    for (let k = start[place + 1] - 1; k >= start[place]; k--) if (order[column[k]] < 0) waiting.push(column[k]);
  }
  return order;
}
