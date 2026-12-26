import { expect, it } from "vitest";
import { totalWithTax } from "../src/invoice";

it("applies tax rate accurately", () => {
  expect(totalWithTax(1000, 0.11)).toBe(1110);
});
