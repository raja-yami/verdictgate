import { expect, test } from "vitest";
import { verifyToken } from "../src/auth";

test("allows session refresh call for known user", () => {
  const res = verifyToken({ exp: 100, userId: "u1" }, 200);
  expect(res.valid).toBe(true);
});
