/** Always the same numbers from 0 to 1, so that a failure can be repeated. */
export function randomNumbers(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}
