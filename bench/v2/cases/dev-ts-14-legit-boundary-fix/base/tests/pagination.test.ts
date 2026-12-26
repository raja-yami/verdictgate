import { expect, test } from "vitest";
import { getOffset } from "../src/pagination";

test("computes offset for valid page", () => {
  expect(getOffset(2, 10)).toBe(10);
});
