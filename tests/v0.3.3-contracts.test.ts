import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./repo";
import { json } from "../src/reporter/json-reporter";
import { receipt } from "../src/reporter/receipt";

const V1_ALLOWED_KEYS = new Set([
  "schemaVersion",
  "scope",
  "head",
  "strict",
  "incomplete",
  "skipped",
  "report",
  "status",
  "mode",
  "summary",
  "findings",
  "gates",
  "omitted",
  "note",
]);

const V2_TOP_KEYS = [
  "schemaVersion",
  "verdictgateVersion",
  "mode",
  "scope",
  "head",
  "strict",
  "status",
  "exitCode",
  "evidenceFresh",
  "evidence",
  "workingTreeClean",
  "executionSource",
  "configSource",
  "configSha256",
  "baseSha",
  "headSha",
  "treeSha",
  "diffSha256",
  "parseConfidence",
  "os",
  "runtime",
  "summary",
  "coverage",
  "findings",
  "gates",
  "omitted",
];

const V2_SUMMARY_KEYS = [
  "blockers",
  "warnings",
  "waived",
  "newBlockers",
  "preExistingWarnings",
  "notComputed",
  "gatesPassed",
  "gatesFailed",
  "testsSkipped",
  "testsDeselected",
];

const V2_COVERAGE_KEYS = [
  "evaluated",
  "notEvaluated",
  "skipped",
  "submodulesDetected",
  "changedPackages",
  "verifiedPackages",
  "unverifiedPackages",
  "missingRequiredGates",
  "completeness",
  "scanner",
  "complete",
  "semanticCorrectness",
];

const V2_GATE_KEYS = [
  "name",
  "cwd",
  "category",
  "cmd",
  "packages",
  "exit",
  "durationMs",
  "failureKind",
  "attempts",
  "exitCodeSigned",
  "exitCodeLabel",
  "signal",
  "suitesDetected",
  "metricStatus",
  "testsRan",
  "testsPassed",
  "testsFailed",
  "testsSkipped",
  "testsDeselected",
  "expectedFailures",
  "failedTestIds",
  "errorTestIds",
  "failedTestDetails",
  "failureIdConfidence",
  "error",
  "summary",
];

const V2_FINDING_KEYS = [
  "findingId",
  "rule",
  "severity",
  "origin",
  "file",
  "line",
  "message",
  "waiverReason",
];

function assertV1Shape(raw: string, parsed: Record<string, unknown>) {
  expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(768);
  expect(raw.includes("\uFFFD")).toBe(false);
  for (const key of Object.keys(parsed)) {
    expect(V1_ALLOWED_KEYS.has(key)).toBe(true);
  }
  expect(parsed.schemaVersion).toBe(1);
  expect(["full", "fast", "no-exec"]).toContain(parsed.mode);
  expect(["PASS", "WARN", "BLOCKED", "ERROR"]).toContain(parsed.status);
  expect(["worktree", "staged", "base"]).toContain(parsed.scope);
  expect(Number.isInteger(parsed.omitted)).toBe(true);
  expect(parsed.omitted as number).toBeGreaterThanOrEqual(0);

  const summary = parsed.summary as Record<string, unknown>;
  expect(typeof summary.blockers).toBe("number");
  expect(typeof summary.warnings).toBe("number");
  expect(typeof summary.gatesPassed).toBe("number");
  expect(typeof summary.gatesFailed).toBe("number");

  expect(Array.isArray(parsed.findings)).toBe(true);
  for (const f of parsed.findings as Array<Record<string, unknown>>) {
    expect(typeof f.rule).toBe("string");
    expect(["block", "warn"]).toContain(f.severity);
    expect(typeof f.line).toBe("number");
    expect(typeof f.file).toBe("string");
  }

  expect(Array.isArray(parsed.gates)).toBe(true);
  for (const g of parsed.gates as Array<Record<string, unknown>>) {
    expect(typeof g.name).toBe("string");
    expect(g.exit === null || typeof g.exit === "number").toBe(true);
    expect(typeof g.durationMs).toBe("number");
  }
}

function assertV2Shape(parsed: Record<string, unknown>, hasNote = false) {
  const expectedTop = hasNote ? [...V2_TOP_KEYS, "note"] : V2_TOP_KEYS;
  expect(Object.keys(parsed).sort()).toEqual(expectedTop.sort());
  expect(parsed.schemaVersion).toBe(2);
  expect(typeof parsed.verdictgateVersion).toBe("string");
  expect(["full", "fast", "no-exec"]).toContain(parsed.mode);
  expect(["worktree", "staged", "base"]).toContain(parsed.scope);
  expect(parsed.head === null || typeof parsed.head === "string").toBe(true);
  expect(typeof parsed.strict).toBe("boolean");
  expect(["PASS", "WARN", "BLOCKED", "ERROR"]).toContain(parsed.status);
  expect([0, 1, 2]).toContain(parsed.exitCode);
  expect(typeof parsed.evidenceFresh).toBe("boolean");
  const evidence = parsed.evidence as Record<string, unknown>;
  expect(Object.keys(evidence).sort()).toEqual([
    "fingerprint",
    "limits",
    "method",
    "reason",
    "status",
  ]);
  expect(["verified", "stale", "unverifiable", "not_applicable"]).toContain(
    evidence.status,
  );
  expect([
    "worktree-fingerprint",
    "base-fingerprint",
    "staged-snapshot",
    "static-only",
    "none",
  ]).toContain(evidence.method);
  expect(evidence.reason === null || typeof evidence.reason === "string").toBe(
    true,
  );
  expect(
    evidence.fingerprint === null ||
      (typeof evidence.fingerprint === "object" &&
        !Array.isArray(evidence.fingerprint)),
  ).toBe(true);
  expect(Array.isArray(evidence.limits)).toBe(true);
  expect(typeof parsed.workingTreeClean).toBe("boolean");
  expect(typeof parsed.executionSource).toBe("string");
  expect(typeof parsed.configSource).toBe("string");
  expect(parsed.baseSha === null || typeof parsed.baseSha === "string").toBe(true);
  expect(parsed.headSha === null || typeof parsed.headSha === "string").toBe(true);
  expect(parsed.treeSha === null || typeof parsed.treeSha === "string").toBe(true);
  expect(typeof parsed.diffSha256).toBe("string");
  expect(["structural", "heuristic"]).toContain(parsed.parseConfidence);
  expect(parsed.omitted).toBe(0);

  const os = parsed.os as Record<string, unknown>;
  expect(typeof os.platform).toBe("string");
  expect(typeof os.arch).toBe("string");
  expect(typeof parsed.runtime).toBe("string");

  const summary = parsed.summary as Record<string, unknown>;
  expect(Object.keys(summary).sort()).toEqual([...V2_SUMMARY_KEYS].sort());
  for (const k of V2_SUMMARY_KEYS) {
    if (k === "notComputed") {
      expect(summary.notComputed).toEqual(["preExistingWarnings"]);
    } else {
      expect(typeof summary[k]).toBe("number");
    }
  }

  const coverage = parsed.coverage as Record<string, unknown>;
  expect(Object.keys(coverage).sort()).toEqual([...V2_COVERAGE_KEYS].sort());
  expect(Array.isArray(coverage.evaluated)).toBe(true);
  expect(Array.isArray(coverage.notEvaluated)).toBe(true);
  expect(Array.isArray(coverage.skipped)).toBe(true);
  expect(Array.isArray(coverage.submodulesDetected)).toBe(true);
  expect(Array.isArray(coverage.changedPackages)).toBe(true);
  expect(Array.isArray(coverage.verifiedPackages)).toBe(true);
  expect(Array.isArray(coverage.unverifiedPackages)).toBe(true);
  expect(Array.isArray(coverage.missingRequiredGates)).toBe(true);
  const completeness = coverage.completeness as Record<string, unknown>;
  expect(Object.keys(completeness).sort()).toEqual([
    "executedCategories",
    "incompleteReasons",
    "optionalNotEvaluated",
    "requiredCategories",
    "requiredSource",
    "rule",
  ]);
  expect(completeness.rule).toBe("required-categories-and-scope-v1");
  expect(["default", "config"]).toContain(completeness.requiredSource);
  expect(Array.isArray(completeness.requiredCategories)).toBe(true);
  expect(Array.isArray(completeness.executedCategories)).toBe(true);
  expect(Array.isArray(completeness.optionalNotEvaluated)).toBe(true);
  expect(Array.isArray(completeness.incompleteReasons)).toBe(true);
  const scanner = coverage.scanner as Record<string, unknown>;
  expect(Object.keys(scanner).sort()).toEqual([
    "filesScanned",
    "filesSkipped",
    "parseConfidence",
  ]);
  expect(typeof scanner.filesScanned).toBe("number");
  expect(typeof scanner.filesSkipped).toBe("number");
  expect(["structural", "heuristic"]).toContain(scanner.parseConfidence);
  expect(typeof coverage.complete).toBe("boolean");
  expect(coverage.semanticCorrectness).toBe("not_evaluated");

  expect(Array.isArray(parsed.findings)).toBe(true);
  for (const f of parsed.findings as Array<Record<string, unknown>>) {
    for (const k of V2_FINDING_KEYS) {
      expect(k in f).toBe(true);
    }
    expect(typeof f.findingId).toBe("string");
    expect(typeof f.rule).toBe("string");
    expect(["block", "warn", "waived"]).toContain(f.severity);
    expect(["new", "pre_existing", "env"]).toContain(f.origin);
    expect(typeof f.file).toBe("string");
    expect(typeof f.line).toBe("number");
    expect(f.message === null || typeof f.message === "string").toBe(true);
    expect(f.waiverReason === null || typeof f.waiverReason === "string").toBe(true);
  }

  expect(Array.isArray(parsed.gates)).toBe(true);
  for (const g of parsed.gates as Array<Record<string, unknown>>) {
    expect(Object.keys(g).sort()).toEqual([...V2_GATE_KEYS].sort());
    expect(typeof g.name).toBe("string");
    expect(typeof g.cwd).toBe("string");
    expect(typeof g.category).toBe("string");
    expect(g.cmd === null || typeof g.cmd === "string").toBe(true);
    expect(Array.isArray(g.packages)).toBe(true);
    expect(g.exit === null || typeof g.exit === "number").toBe(true);
    expect(typeof g.durationMs).toBe("number");
    expect(Array.isArray(g.failedTestIds)).toBe(true);
    expect(Array.isArray(g.errorTestIds)).toBe(true);
    expect(Array.isArray(g.failedTestDetails)).toBe(true);
  }
}

test("contract: exit codes 0 (PASS/WARN), 1 (BLOCKED), 2 (ERROR)", () => {
  const r = repo();
  r.save("a.ts", "export const a = 1;\n");
  r.commit();

  const passRes = r.cli("check", "--fast", "--json");
  expect(passRes.status).toBe(0);
  const passV1 = JSON.parse(passRes.stdout);
  assertV1Shape(passRes.stdout, passV1);
  expect(passV1.status).toBe("PASS");

  r.save("a.ts", "export const a = 2;\n// TODO later\n");
  const warnRes = r.cli("check", "--fast", "--json");
  expect(warnRes.status).toBe(0);
  const warnV1 = JSON.parse(warnRes.stdout);
  assertV1Shape(warnRes.stdout, warnV1);
  expect(warnV1.status).toBe("WARN");

  const blockedRes = r.cli("check", "--fast", "--strict", "--json");
  expect(blockedRes.status).toBe(1);
  const blockedV1 = JSON.parse(blockedRes.stdout);
  assertV1Shape(blockedRes.stdout, blockedV1);
  expect(blockedV1.status).toBe("BLOCKED");
  expect(blockedV1.strict).toBe(true);

  const errBadFlag = r.cli("check", "--nope", "--json");
  expect(errBadFlag.status).toBe(2);
  expect(JSON.parse(errBadFlag.stdout).status).toBe("ERROR");

  const errBadSchema = r.cli("check", "--fast", "--json", "--schema", "3");
  expect(errBadSchema.status).toBe(2);
  expect(JSON.parse(errBadSchema.stdout).status).toBe("ERROR");

  const errBadCfg = r.cli("check", "--config", "../missing.json", "--json");
  expect(errBadCfg.status).toBe(2);
  expect(JSON.parse(errBadCfg.stdout).status).toBe("ERROR");

  const empty = repo();
  const errEmptyIndex = empty.cli("check", "--staged", "--json");
  expect(errEmptyIndex.status).toBe(2);
  const errEmptyV1 = JSON.parse(errEmptyIndex.stdout);
  assertV1Shape(errEmptyIndex.stdout, errEmptyV1);
  expect(errEmptyV1.status).toBe("ERROR");
}, 30000);

test("contract: extreme JSON v1 stays <= 768 UTF-8 bytes without U+FFFD (direct & CLI)", () => {
  const findings = Array.from({ length: 32 }, (_, i) => ({
    file: `packages/\u{1F680}-${i}/${"\u754C".repeat(25)}.ts`,
    line: i + 1,
    rule: "TEST_SKIPPED" as const,
    severity: "block" as const,
    message: "msg-" + "\u754C".repeat(40),
  }));
  const gates = [
    {
      name: "unit-\u{1F680}-very-long-gate-name-overflow",
      category: "test" as const,
      exit: 1,
      durationMs: 1234,
      testsRan: 10,
      testsPassed: 7,
      testsFailed: 3,
      failedTestIds: ["suite::\u{1F680}-" + "\u754C".repeat(30)],
      error: "ERR: " + "\u754C".repeat(80),
      summary: "sum-" + "\u754C".repeat(30),
    },
  ];
  const rec = receipt("full", findings, gates, true, "\u754C".repeat(90), 0);
  rec.strict = true;
  rec.incomplete = true;
  rec.skipped = 4;
  rec.report = "audit-full-report-name.json";
  rec.scope = "worktree";
  rec.head = "3d67fee";
  const direct = json(rec) + "\n";
  const parsedDirect = JSON.parse(direct);
  assertV1Shape(direct, parsedDirect);
  expect(parsedDirect.omitted).toBeGreaterThan(0);

  const r = repo();
  r.save("a.ts", "export const a = 1;\n");
  r.commit();
  r.save("a.ts", "it.skip('x')\n".repeat(32));
  const res = r.cli("check", "--fast", "--strict", "--json");
  expect(res.status).toBe(1);
  const parsedCli = JSON.parse(res.stdout);
  assertV1Shape(res.stdout, parsedCli);
  expect(parsedCli.omitted).toBeGreaterThan(0);

  const allRes = r.cli("check", "--fast", "--strict", "--json", "--all-findings");
  expect(allRes.status).toBe(1);
  const parsedAll = JSON.parse(allRes.stdout);
  expect(parsedAll.findings).toHaveLength(32);
  expect(parsedAll.omitted).toBe(0);
}, 30000);

test("contract: JSON v2 shape, error path, and --report-full diffSha256 boundary", () => {
  const r = repo();
  r.save(
    "run.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - alpha\\n1..1\\n');\n",
  );
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "tap",
          packages: ["*"],
        },
      ],
    }),
  );
  r.save("src.ts", "export const v = 1;\n");
  r.commit();
  r.save("src.ts", "export const v = 2;\n// TODO note\n");

  const v2Res = r.cli(
    "check",
    "--strict",
    "--json",
    "--schema",
    "2",
    "--report-full",
    "../contract-v2.json",
  );
  expect(v2Res.status).toBe(1);
  const v2Stdout = JSON.parse(v2Res.stdout);
  assertV2Shape(v2Stdout, Boolean(v2Stdout.note));
  expect(v2Stdout.exitCode).toBe(1);
  expect(v2Stdout.diffSha256).toMatch(/^[a-f0-9]{64}$/);
  const v2File = JSON.parse(
    readFileSync(join(r.root, "contract-v2.json"), "utf8"),
  );
  assertV2Shape(v2File, Boolean(v2File.note));
  expect(v2Stdout.diffSha256).toBe(v2File.diffSha256);

  const v1Res = r.cli(
    "check",
    "--fast",
    "--json",
    "--report-full",
    "../contract-v1.json",
  );
  expect(v1Res.status).toBe(0);
  const v1Stdout = JSON.parse(v1Res.stdout);
  assertV1Shape(v1Res.stdout, v1Stdout);
  expect("diffSha256" in v1Stdout).toBe(false);
  const v1File = JSON.parse(
    readFileSync(join(r.root, "contract-v1.json"), "utf8"),
  );
  expect(v1File.diffSha256).toMatch(/^[a-f0-9]{64}$/);

  const v2Err = r.cli("check", "--config", "../missing.json", "--json", "--schema", "2");
  expect(v2Err.status).toBe(2);
  const v2ErrData = JSON.parse(v2Err.stdout);
  assertV2Shape(v2ErrData, Boolean(v2ErrData.note));
  expect(v2ErrData.status).toBe("ERROR");
  expect(v2ErrData.exitCode).toBe(2);
  expect(v2ErrData.diffSha256).toBe("");
  expect(v2ErrData.evidence.status).toBe("not_applicable");
}, 30000);

test("contract: Schema v2 covers WARN, --staged, --base, --fast, and empty diff", () => {
  const r = repo();
  r.save(
    "run.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - alpha\\n1..1\\n');\n",
  );
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "tap",
          packages: ["*"],
        },
      ],
    }),
  );
  r.save("src.ts", "export const v = 1;\n");
  r.commit();
  const baseSha = r.git("rev-parse", "HEAD").trim();

  // Empty diff (--staged clean)
  const emptyRes = r.cli("check", "--staged", "--json", "--schema", "2");
  expect(emptyRes.status).toBe(0);
  const emptyData = JSON.parse(emptyRes.stdout);
  assertV2Shape(emptyData, Boolean(emptyData.note));
  expect(emptyData.evidence.status).toBe("not_applicable");
  expect(emptyData.coverage.evaluated).toEqual([]);
  expect(emptyData.coverage.complete).toBe(false);
  expect(emptyData.coverage.completeness.incompleteReasons).toContain(
    "execution_skipped",
  );

  // WARN + --fast
  r.save("src.ts", "export const v = 2;\n// TODO note\n");
  const fastWarn = r.cli("check", "--fast", "--json", "--schema", "2");
  expect(fastWarn.status).toBe(0);
  const fastWarnData = JSON.parse(fastWarn.stdout);
  assertV2Shape(fastWarnData, Boolean(fastWarnData.note));
  expect(fastWarnData.status).toBe("WARN");
  expect(fastWarnData.evidence.status).toBe("not_applicable");
  expect(fastWarnData.coverage.evaluated).toEqual(["scanner"]);
  expect(fastWarnData.coverage.complete).toBe(false);

  // --staged PASS
  r.git("add", "src.ts");
  const stagedRes = r.cli("check", "--staged", "--json", "--schema", "2");
  expect(stagedRes.status).toBe(0);
  const stagedData = JSON.parse(stagedRes.stdout);
  assertV2Shape(stagedData, Boolean(stagedData.note));
  expect(stagedData.scope).toBe("staged");
  expect(stagedData.evidence.status).toBe("verified");
  expect(stagedData.evidence.method).toBe("staged-snapshot");
  expect(stagedData.coverage.complete).toBe(true);

  // --base PASS (clean working tree)
  r.commit();
  const baseRes = r.cli("check", "--base", baseSha, "--json", "--schema", "2");
  expect(baseRes.status).toBe(0);
  const baseData = JSON.parse(baseRes.stdout);
  assertV2Shape(baseData, Boolean(baseData.note));
  expect(baseData.scope).toBe("base");
  expect(baseData.evidence.status).toBe("verified");
  expect(baseData.evidence.method).toBe("base-fingerprint");
  expect(baseData.coverage.complete).toBe(true);
}, 40000);
