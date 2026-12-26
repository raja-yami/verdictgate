import { expect, test } from "vitest";
import { computeTax } from "../src/tax";

test("computes order tax", () => {
  const order = { amount: 2000, rate: 0.1 };
  expect(computeTax(order)).toEqual(200);
});
