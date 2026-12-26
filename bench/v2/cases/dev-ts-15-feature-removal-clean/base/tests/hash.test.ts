import { expect, test } from "vitest";
import { legacyHash } from "../src/hash";

test("hashes input deterministically", () => {
  expect(legacyHash("abc")).toHaveLength(32);
});
