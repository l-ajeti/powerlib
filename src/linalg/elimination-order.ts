/**
 * The order in which to eliminate the nodes of a grid, so that few zeros in its matrices turn into other numbers.
 *
 * Eliminating a node connects all its neighbours with each other, so the one with the fewest neighbours always goes
 * next. The neighbours of node i are in column, from start[i] to start[i + 1]. They have to be mutual.
 */
export function eliminationOrder(start: Int32Array, column: Int32Array): Int32Array {
  const size = start.length - 1;
  const neighbours = Array.from({ length: size }, (_, i) => new Set(column.subarray(start[i], start[i + 1])));
  neighbours.forEach((set, i) => set.delete(i));

  // Nodes by their number of neighbours. When the number changes, the node goes on another list and its old place stays.
  const waiting: number[][] = [];
  const wait = (i: number): void => {
    (waiting[neighbours[i].size] ??= []).push(i);
  };
  for (let i = 0; i < size; i++) wait(i);

  const order = new Int32Array(size);
  const isDone = new Uint8Array(size);
  for (let done = 0, fewest = 0; done < size; ) {
    const node = waiting[fewest]?.pop();
    if (node === undefined) {
      fewest++;
      continue;
    }
    if (isDone[node] || neighbours[node].size !== fewest) continue;
    isDone[node] = 1;
    order[done++] = node;
    const around = [...neighbours[node]];
    for (const one of around) {
      neighbours[one].delete(node);
      for (const other of around) if (other !== one) neighbours[one].add(other);
      wait(one);
    }
    // Each of them has lost one neighbour at most.
    fewest = Math.max(0, fewest - 1);
  }
  return order;
}
