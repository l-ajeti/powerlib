import { expect, test } from "vitest";
import type { GridInput, Profiles } from "powerlib";
import { GridStore } from "../src/grid-store.ts";

const grid = (vnKv: number): GridInput => ({ buses: [{ name: "A", vnKv }], externalGrids: [{ bus: "A" }] });

test("the store forgets the grid that was used least recently", () => {
  const store = new GridStore();
  const ids = Array.from({ length: 200 }, (_, i) => store.keep(grid(i + 1)));
  expect(new Set(ids).size).toBe(200);
  expect(store.keep(grid(1))).toBe(ids[0]);
  store.keep(grid(1000));
  expect(store.get(ids[0])).toEqual({ grid: grid(1), profiles: [] });
  expect(() => store.get(ids[1])).toThrow(`There is no "${ids[1]}".`);
});

test("values over time belong to the grid", () => {
  const store = new GridStore();
  const source = (value: number, more = {}): Profiles => ({ values: { a: [value, 1] }, stepMinutes: 720, ...more });
  const profiles = [source(0)];
  const id = store.keep(grid(1), profiles);
  expect(store.get(id)).toEqual({ grid: grid(1), profiles });
  const others = [[], [source(0.5)], [source(0, { stepMinutes: 60 })], [source(0, { reactive: { a: [0, 1] } })], [source(0), source(0)]];
  const ids = [id, ...others.map((sources) => store.keep(grid(1), sources))];
  expect(new Set(ids).size).toBe(6);
  // The same content has the same id, in whichever form the values are.
  expect(store.keep(grid(1), [{ values: { a: Float64Array.of(0, 1) }, stepMinutes: 720 }])).toBe(id);
});

test("values that would fill up the memory are forgotten first", () => {
  const store = new GridStore();
  const large = (value: number): Profiles[] => [{ values: { a: { length: 20e6, 0: value } }, stepMinutes: 15 }];
  const [first, second] = [large(1), large(2)].map((profiles) => store.keep(grid(1), profiles));
  // A variant with the same values does not need more room.
  const values = store.get(second).profiles;
  const variant = store.keep(grid(2), values);
  expect(store.get(first)).toBeDefined();
  const third = store.keep(grid(1), large(3));
  expect(() => store.get(first)).toThrow(`There is no "${first}".`);
  for (const id of [second, variant, third]) expect(store.get(id)).toBeDefined();
});
