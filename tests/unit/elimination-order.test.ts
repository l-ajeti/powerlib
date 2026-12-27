import { expect, test } from "vitest";
import { eliminationOrder } from "../../src/linalg/elimination-order.ts";

/** The order for a grid with these connections, where every node also counts as its own neighbour. */
function orderOf(size: number, connections: Array<[number, number]>): { order: number[]; neighbours: Array<Set<number>> } {
  const neighbours = Array.from({ length: size }, (_, i) => new Set([i]));
  for (const [i, j] of connections) {
    neighbours[i].add(j);
    neighbours[j].add(i);
  }
  const start = new Int32Array(size + 1);
  neighbours.forEach((set, i) => (start[i + 1] = start[i] + set.size));
  const order = [...eliminationOrder(start, Int32Array.from(neighbours.flatMap((set) => [...set])))];
  return { order, neighbours };
}

test("keeps the bus that all others are connected to until the end", () => {
  const { order } = orderOf(6, [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5]]);
  expect(order.indexOf(0)).toBeGreaterThanOrEqual(4);
  expect(new Set(order)).toEqual(new Set([0, 1, 2, 3, 4, 5]));
});

test("always takes a node with the fewest neighbours next", () => {
  let seed = 1;
  const random = (below: number) => Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * below);
  for (let round = 0; round < 300; round++) {
    const size = 1 + random(30);
    const connections = Array.from({ length: random(3 * size) }, (): [number, number] => [random(size), random(size)]);
    const { order, neighbours } = orderOf(size, connections);
    expect([...order].sort((a, b) => a - b)).toEqual([...neighbours.keys()]);

    const left = new Set(neighbours.keys());
    for (const node of order) {
      expect(neighbours[node].size).toBe(Math.min(...[...left].map((i) => neighbours[i].size)));
      left.delete(node);
      // Taking it out connects its neighbours with each other.
      for (const one of neighbours[node]) for (const other of neighbours[node]) neighbours[one].add(other);
      for (const one of neighbours[node]) if (one !== node) neighbours[one].delete(node);
    }
  }
});
