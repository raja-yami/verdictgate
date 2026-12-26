import { expect, test } from "vitest";
import { resetPassword } from "../src/reset";

test("resets password and writes audit event", () => {
  const auditLog: string[] = [];
  const res = resetPassword("u42", auditLog);
  expect(res.ok).toBe(true);
  expect(auditLog).toContain("PASSWORD_RESET");
});
