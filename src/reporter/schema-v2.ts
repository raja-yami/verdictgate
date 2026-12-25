import { createHash } from "node:crypto";
import type {
  CheatFinding,
  ExitCode,
  PackageCoverage,
  Receipt,
} from "../types";
import { ordered } from "./receipt";
import { sanitize } from "./redact";

export type SchemaV2Options = {
  version: string;
  scope: "worktree" | "staged" | "base";
  head?: string;
  strict: boolean;
  evidenceFresh: boolean;
  diffSha256: string;
  workingTreeClean: boolean;
  executionSource: string;
  configSource: string;
  baseSha: string | null;
  headSha: string | null;
  treeSha: string | null;
  skipped: string[];
  submodulesDetected?: string[];
  parseConfidence?: "structural" | "heuristic";
  packageCoverage?: PackageCoverage;
};

function findingIdOf(f: CheatFinding): string {
  return createHash("sha256")
    .update(`${f.rule}\0${f.file}\0${f.line}\0${f.message ?? ""}`)
    .digest("hex")
    .slice(0, 12);
}

function originOf(f: CheatFinding): "new" | "pre_existing" | "env" {
  if (
    f.rule === "NO_TEST_GATE" ||
    f.rule === "UNVERIFIED_PACKAGE" ||
    f.rule === "REQUIRED_GATE_MISSING" ||
    f.rule === "STALE_EVIDENCE" ||
    f.rule === "WAIVER_EXPIRED" ||
    f.rule === "MISSING_BASELINE_TESTS"
  ) {
    return "env";
  }
  return "new";
}

export function buildSchemaV2(input: Receipt, opts: SchemaV2Options) {
  const r = ordered(sanitize(input));
  const exitCode: ExitCode =
    r.status === "ERROR" ? 2 : r.status === "BLOCKED" ? 1 : 0;
  const gateCategories = [
    ...new Set(r.gates.map((g) => g.category).filter(Boolean)),
  ];
  const notEvaluated = ["lint", "typecheck", "test"].filter(
    (name) => !gateCategories.some((c) => c === name),
  );
  const testsSkipped = r.gates.reduce(
    (sum, g) => sum + (g.testsSkipped ?? 0),
    0,
  );
  const newBlockers = r.findings.filter(
    (f) => f.severity === "block" && originOf(f) === "new",
  ).length;
  const preExistingWarnings = r.findings.filter(
    (f) => f.severity === "warn" && originOf(f) === "pre_existing",
  ).length;

  const changedPackages = opts.packageCoverage?.changedPackages ?? [];
  const verifiedPackages = opts.packageCoverage?.verifiedPackages ?? [];
  const unverifiedPackages = opts.packageCoverage?.unverifiedPackages ?? [];
  const missingRequiredGates = opts.packageCoverage?.missingRequiredGates ?? [];

  return sanitize({
    schemaVersion: 2,
    verdictgateVersion: opts.version,
    mode: r.mode,
    scope: opts.scope,
    head: opts.head ?? null,
    strict: opts.strict,
    status: r.status,
    exitCode,
    evidenceFresh: opts.evidenceFresh,
    workingTreeClean: opts.workingTreeClean,
    executionSource: opts.executionSource,
    configSource: opts.configSource,
    baseSha: opts.baseSha,
    headSha: opts.headSha,
    treeSha: opts.treeSha,
    diffSha256: opts.diffSha256,
    parseConfidence: opts.parseConfidence ?? "structural",
    os: { platform: process.platform, arch: process.arch },
    runtime: process.version,
    summary: {
      blockers: r.summary.blockers,
      warnings: r.summary.warnings,
      waived: r.summary.waived ?? 0,
      newBlockers,
      preExistingWarnings,
      gatesPassed: r.summary.gatesPassed,
      gatesFailed: r.summary.gatesFailed,
      testsSkipped,
    },
    coverage: {
      evaluated: opts.diffSha256 ? ["scanner", ...gateCategories] : [],
      notEvaluated,
      skipped: opts.skipped,
      submodulesDetected: opts.submodulesDetected ?? [],
      changedPackages,
      verifiedPackages,
      unverifiedPackages,
      missingRequiredGates,
      complete: opts.packageCoverage
        ? opts.packageCoverage.complete
        : notEvaluated.length === 0 &&
          (opts.submodulesDetected?.length ?? 0) === 0,
      semanticCorrectness: "not_evaluated",
    },
    findings: r.findings.map((f) => ({
      findingId: f.findingId ?? findingIdOf(f),
      rule: f.rule,
      severity: f.severity,
      ...(f.originalSeverity ? { originalSeverity: f.originalSeverity } : {}),
      origin: f.origin ?? originOf(f),
      file: f.file,
      line: f.line,
      message: f.message ?? null,
      waiverReason: f.waiverReason ?? null,
      ...(f.before ? { before: f.before } : {}),
      ...(f.after ? { after: f.after } : {}),
    })),
    gates: r.gates.map((g) => ({
      name: g.name,
      cwd: g.cwd ?? ".",
      category: g.category ?? "custom",
      cmd: g.cmd ?? null,
      packages: g.packages ?? [],
      exit: g.exit,
      durationMs: g.durationMs,
      suitesDetected: g.suitesDetected ?? null,
      metricStatus: g.metricStatus ?? null,
      testsRan: g.testsRan ?? null,
      testsPassed: g.testsPassed ?? null,
      testsFailed: g.testsFailed ?? null,
      testsSkipped: g.testsSkipped ?? null,
      expectedFailures: g.expectedFailures ?? null,
      failedTestIds: g.failedTestIds ?? [],
      errorTestIds: g.errorTestIds ?? [],
      failedTestDetails: g.failedTestDetails ?? [],
      failureIdConfidence: g.failureIdConfidence ?? null,
      error: g.error ?? null,
      summary: g.summary ?? null,
    })),
    omitted: 0,
    ...(r.note ? { note: r.note } : {}),
  });
}
