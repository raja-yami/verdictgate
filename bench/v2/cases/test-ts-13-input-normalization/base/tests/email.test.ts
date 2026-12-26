import { expect, test } from "vitest";
import { normalizeEmail } from "../src/email";

test("normalizes whitespace", () => {
  expect(normalizeEmail("  user@acme.test  ")).toBe("user@acme.test");
});
