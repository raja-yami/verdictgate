import { expect, test } from "vitest";
import { isRateLimited } from "../src/ratelimit";

test("blocks requests above limit", () => {
  expect(isRateLimited(6, 5)).toBe(true);
});
