import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { computePackageCoverage } from "../src/git/packages";
import { computeCompleteness } from "../src/reporter/schema-v2";
import type { Config, GateResult } from "../src/types";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vg-p2-cov-"));
  mkdirSync(join(root, "apps", "a"), { recursive: true });
  mkdirSync(join(root, "apps", "b"), { recursive: true });
  writeFileSync(join(root, "apps", "a", "package.json"), JSON.stringify({ scripts: { test: "echo ok" } }));
  writeFileSync(join(root, "apps", "b", "package.json"), JSON.stringify({ scripts: { test: "echo ok" } }));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function gate(overrides: Partial<GateResult> & { name: string }): GateResult {
  return {
    exit: 0,
    durationMs: 10,
    category: "test",
    ...overrides,
  };
}

test("T6: two packages A/B, lint passes both, test A timeout, test B passes", () => {
  const cfg: Config = {
    allowlist: [],
    timeoutMs: 5000,
    requiredGates: ["lint", "test"],
    gates: [
      { name: "lint:a", cmd: "lint", category: "lint", packages: ["apps/a"] },
      { name: "lint:b", cmd: "lint", category: "lint", packages: ["apps/b"] },
      { name: "test:a", cmd: "test", category: "test", packages: ["apps/a"] },
      { name: "test:b", cmd: "test", category: "test", packages: ["apps/b"] },
    ],
  };
  const gates: GateResult[] = [
    gate({ name: "lint:a", category: "lint", packages: ["apps/a"] }),
    gate({ name: "lint:b", category: "lint", packages: ["apps/b"] }),
    gate({
      name: "test:a",
      category: "test",
      packages: ["apps/a"],
      exit: null,
      error: "TIMEOUT",
      failureKind: "timeout",
      infraFailure: false,
    }),
    gate({ name: "test:b", category: "test", packages: ["apps/b"] }),
  ];

  const { coverage } = computePackageCoverage(
    ["apps/a/index.ts", "apps/b/index.ts"],
    root,
    cfg,
    gates,
    false,
  );
  expect(coverage.verifiedPackages).toEqual(["apps/b"]);
  expect(coverage.unverifiedPackages).toEqual(["apps/a"]);
  expect(coverage.packageReasons).toEqual(["package_unverified:timeout"]);

  const comp = computeCompleteness({
    mode: "full",
    executionSkipped: false,
    requiredGatesConfig: cfg.requiredGates,
    executedCategories: ["lint", "test"],
    missingRequiredGates: coverage.missingRequiredGates,
    unverifiedPackages: coverage.unverifiedPackages,
    packageReasons: coverage.packageReasons,
    filesSkipped: 0,
    submodulesDetected: [],
    parseConfidence: "structural",
    evidenceStatus: "verified",
  });
  expect(comp.completeness.incompleteReasons).toEqual([
    "package_unverified",
    "package_unverified:timeout",
  ]);
  expect(comp.complete).toBe(false);

  // Adding a passing test gate for A clears package reasons even though timeout gate remains failed.
  const covFixed = computePackageCoverage(
    ["apps/a/index.ts", "apps/b/index.ts"],
    root,
    cfg,
    [...gates, gate({ name: "test:a2", category: "test", packages: ["apps/a"] })],
    false,
  );
  expect(covFixed.coverage.unverifiedPackages).toEqual([]);
  expect(covFixed.coverage.packageReasons).toEqual([]);
  expect(covFixed.coverage.complete).toBe(true);
});

test("T6: missing category, not_covered with wildcard paths, order independence, fast/skipped", () => {
  const cfg: Config = {
    allowlist: [],
    timeoutMs: 5000,
    requiredGates: ["typecheck", "test"],
    gates: [
      {
        name: "test:all-a",
        cmd: "test",
        category: "test",
        packages: ["*"],
        paths: ["apps/a/**"],
      },
    ],
  };
  const gates: GateResult[] = [
    gate({ name: "test:all-a", category: "test", packages: ["*"] }),
    gate({
      name: "opt:lint",
      category: "lint",
      packages: ["apps/b"],
      exit: 1,
      error: "FAILED",
      failureKind: "assertion",
    }),
  ];

  const { coverage } = computePackageCoverage(
    ["apps/a/index.ts", "apps/b/index.ts"],
    root,
    cfg,
    gates,
    false,
  );
  expect(coverage.unverifiedPackages).toEqual(["apps/a", "apps/b"]);
  expect(coverage.packageReasons).toEqual([
    "package_unverified:gate_missing:typecheck",
    "package_unverified:not_covered:test",
  ]);

  // Reversing gate order yields identical sorted reasons.
  const rev = computePackageCoverage(
    ["apps/a/index.ts", "apps/b/index.ts"],
    root,
    cfg,
    [...gates].reverse(),
    false,
  );
  expect(rev.coverage.packageReasons).toEqual(coverage.packageReasons);

  // Fast / skipped mode never adds package reasons even when metadata exists.
  const fastComp = computeCompleteness({
    mode: "fast",
    executionSkipped: true,
    requiredGatesConfig: cfg.requiredGates,
    executedCategories: [],
    missingRequiredGates: coverage.missingRequiredGates,
    unverifiedPackages: coverage.unverifiedPackages,
    packageReasons: coverage.packageReasons,
    filesSkipped: 0,
    submodulesDetected: [],
    parseConfidence: "structural",
    evidenceStatus: "not_applicable",
  });
  expect(fastComp.completeness.incompleteReasons).toEqual(["execution_skipped"]);

  // Legacy input without packageReasons emits only generic package_unverified.
  const legacyComp = computeCompleteness({
    mode: "full",
    executionSkipped: false,
    requiredGatesConfig: ["test"],
    executedCategories: ["test"],
    missingRequiredGates: [],
    unverifiedPackages: ["apps/a"],
    filesSkipped: 0,
    submodulesDetected: [],
    parseConfidence: "structural",
    evidenceStatus: "verified",
  });
  expect(legacyComp.completeness.incompleteReasons).toEqual(["package_unverified"]);
});
