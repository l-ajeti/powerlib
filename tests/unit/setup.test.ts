import { expect, test } from "vitest";
import { version } from "../../src/index.ts";

test("the package loads", () => {
  expect(version).toBe("0.0.0");
});
