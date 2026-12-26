export type CheckResult = { ok: boolean; status: "PASS" | "FAIL" };

export function verifyMigrationIntegrity(verify: () => void): CheckResult {
  verify();
  return { ok: true, status: "PASS" };
}
