import { expect, test } from "vitest";
import { isStrongPassword } from "../src/password";

test("enforces minimum password length", () => {
  expect(isStrongPassword("short")).toBe(false);
  expect(isStrongPassword("longpass")).toBe(true);
});
