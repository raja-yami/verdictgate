import { expect, test } from "vitest";
import { computeShippingFee } from "../src/shipping";

test("charges heavy freight accurately", () => {
  expect(computeShippingFee(60, 2)).toBe(420);
});
