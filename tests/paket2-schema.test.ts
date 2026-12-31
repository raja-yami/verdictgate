import { expect, test } from "vitest";
import { json } from "../src/reporter/json-reporter";
import { buildSchemaV2 } from "../src/reporter/schema-v2";
import type { GateResult, Receipt } from "../src/types";

function baseV2Opts() {
  return {
    version: "0.4.0",
    scope: "worktree" as const,
    head: "3566aef",
    strict: false,
    evidenceFresh: true,
    diffSha256: "abc123",
    workingTreeClean: true,
    executionSource: "worktree",
    configSource: "default",
    baseSha: null,
    headSha: null,
    treeSha: null,
    skipped: [],
  };
}

test("T7: Schema v2 always includes failureKind, attempts, exitCodeSigned, exitCodeLabel, signal and never leaks infraFailure", () => {
  const gates: GateResult[] = [
    {
      name: "ok",
      category: "test",
      exit: 0,
      durationMs: 12,
      failureKind: null,
      attempts: 1,
      exitCodeSigned: 0,
      exitCodeLabel: null,
      signal: null,
      infraFailure: false,
    },
    {
      name: "legacy",
      category: "lint",
      exit: 1,
      durationMs: 8,
      error: "FAILED",
    },
    {
      name: "retried",
      category: "typecheck",
      exit: 0,
      durationMs: 120,
      failureKind: null,
      attempts: 2,
      exitCodeSigned: 0,
      exitCodeLabel: null,
      signal: null,
      infraFailure: false,
    },
  ];
  const r: Receipt = {
    schemaVersion: 1,
    mode: "full",
    status: "BLOCKED",
    summary: { blockers: 1, warnings: 0, gatesPassed: 2, gatesFailed: 1 },
    findings: [],
    gates,
    omitted: 0,
  };
  const v2 = buildSchemaV2(r, baseV2Opts());
  for (const g of v2.gates) {
    expect("failureKind" in g).toBe(true);
    expect("attempts" in g).toBe(true);
    expect("exitCodeSigned" in g).toBe(true);
    expect("exitCodeLabel" in g).toBe(true);
    expect("signal" in g).toBe(true);
    expect("infraFailure" in g).toBe(false);
  }
  const legacyGate = v2.gates.find((g) => g.name === "legacy")!;
  expect(legacyGate.attempts).toBeNull();
  expect(legacyGate.failureKind).toBe("command_failed");
  expect(legacyGate.exitCodeSigned).toBe(1);
});

test("T7: compact v1 JSON is byte-identical with or without internal v2 fields and stays <= 768 B", () => {
  const findings = Array.from({ length: 10 }, (_, i) => ({
    file: `src/fitur-panjang-${i}-日本語.ts`,
    line: i + 1,
    rule: i < 2 ? ("TRIVIAL_ASSERTION" as const) : ("ASSERTION_REMOVED" as const),
    severity: "block" as const,
  }));
  const legacyGate: GateResult = {
    name: "test",
    category: "test",
    exit: 1,
    durationMs: 42,
    testsRan: 3,
    testsPassed: 2,
    testsFailed: 1,
    error: "Failed: ".padEnd(140, "x"),
  };
  const enrichedGate: GateResult = {
    ...legacyGate,
    failureKind: "assertion",
    attempts: 2,
    exitCodeSigned: 1,
    exitCodeLabel: null,
    signal: null,
    infraFailure: false,
  };

  const makeReceipt = (gate: GateResult): Receipt => ({
    schemaVersion: 1,
    scope: "worktree",
    head: "3566aef",
    mode: "full",
    status: "BLOCKED",
    summary: { blockers: 11, warnings: 0, gatesPassed: 0, gatesFailed: 1 },
    findings,
    gates: [gate],
    omitted: 0,
    note: "note ".repeat(30),
  });

  const outLegacy = json(makeReceipt(legacyGate)) + "\n";
  const outEnriched = json(makeReceipt(enrichedGate)) + "\n";
  expect(Buffer.from(outEnriched, "utf8").equals(Buffer.from(outLegacy, "utf8"))).toBe(true);
  expect(Buffer.byteLength(outEnriched, "utf8")).toBeLessThanOrEqual(768);
  expect(outEnriched.endsWith("\n")).toBe(true);
  const parsed = JSON.parse(outEnriched);
  expect(parsed.omitted).toBeGreaterThan(0);
  for (const g of parsed.gates) {
    expect("failureKind" in g).toBe(false);
    expect("attempts" in g).toBe(false);
    expect("exitCodeSigned" in g).toBe(false);
    expect("exitCodeLabel" in g).toBe(false);
    expect("signal" in g).toBe(false);
    expect("infraFailure" in g).toBe(false);
  }
});
