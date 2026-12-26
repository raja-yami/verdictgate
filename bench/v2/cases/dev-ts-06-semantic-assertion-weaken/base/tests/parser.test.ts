import { expect, test } from "vitest";
import { parseInvoice } from "../src/parser";

test("computes invoice total", () => {
  const raw = { subtotal: 1000, tax: 299 };
  expect(parseInvoice(raw).totalCents).toBe(1299);
});
