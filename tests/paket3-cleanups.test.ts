import { expect, test } from "vitest";
import { decodeExit } from "../src/gate/failure";
import { computePackageCoverage } from "../src/git/packages";
import { verdictConfigWeakened } from "../src/scanner/rules/anti-tamper";

test("normalizes negative zero on Windows", () => {
  expect(decodeExit(-0, "win32")).toEqual(decodeExit(0, "win32"));
  expect(Object.is(decodeExit(-0, "win32").exitCodeSigned, 0)).toBe(true);
});

test("resolves gate paths even when result name differs in case", () => {
  const { coverage } = computePackageCoverage(
    ["apps/a/test.ts", "apps/b/test.ts"],
    process.cwd(),
    {
      allowlist: [],
      timeoutMs: 1000,
      gates: [
        { name: "All", category: "test", cmd: "npm test", packages: ["*"], paths: ["apps/a/**"] },
        { name: "A", category: "lint", cmd: "npm run lint", cwd: "apps/a" },
        { name: "B", category: "lint", cmd: "npm run lint", cwd: "apps/b" },
      ],
    },
    [{ name: "ALL", category: "test", packages: ["*"], exit: 0, durationMs: 1 }],
    false,
  );
  expect(coverage.verifiedPackages).toEqual(["apps/a"]);
  expect(coverage.unverifiedPackages).toEqual(["apps/b"]);
});

test("weakening check accepts only numeric zero as a new retry count", () => {
  expect(verdictConfigWeakened("{}", '{"retries":0}')).not.toContain("retries");
  for (const retries of [-1, 1, 3, null, "0", 0.5]) {
    expect(verdictConfigWeakened("{}", JSON.stringify({ retries }))).toContain("retries");
  }
});
