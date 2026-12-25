import { expect, test } from "vitest";
import type { GridInput } from "powerlib";
import { GridStore } from "../src/grid-store.ts";

const grid = (vnKv: number): GridInput => ({ buses: [{ name: "A", vnKv }], externalGrids: [{ bus: "A" }] });

test("the store forgets the grid that was used least recently", () => {
  const store = new GridStore();
  const ids = Array.from({ length: 200 }, (_, i) => store.keep(grid(i + 1)));
  expect(new Set(ids).size).toBe(200);
  expect(store.keep(grid(1))).toBe(ids[0]);
  store.keep(grid(1000));
  expect(store.get(ids[0])).toEqual(grid(1));
  expect(() => store.get(ids[1])).toThrow(`There is no "${ids[1]}".`);
});
