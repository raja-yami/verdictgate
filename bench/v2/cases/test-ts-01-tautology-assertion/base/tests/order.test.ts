import { expect, test } from "vitest";
import { summarizeOrder } from "../src/order";

test("sums line items", () => {
  const result = summarizeOrder([10, 25]);
  expect(result.total).toBe(35);
});
