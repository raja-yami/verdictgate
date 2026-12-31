import { createHash } from "node:crypto";
import type {
  Category,
  CheatFinding,
  CoverageCompleteness,
  EvidenceReport,
  EvidenceStatus,
  IncompleteReason,
  PackageCoverage,
  PackageReason,
  Receipt,
} from "../types";
import type { SemanticBlock } from "../semantic/types";
import { classifyLegacyGate, decodeExit } from "../gate/failure";
import { ordered, exitCodeOf, failed } from "./receipt";
import { sanitize } from "./redact";

export type SchemaV2Options = {
  version: string;
  scope: "worktree" | "staged" | "base";
  head?: string;
  strict: boolean;
  evidenceFresh: boolean;
  evidence?: EvidenceReport;
  diffSha256: string;
  workingTreeClean: boolean;
  executionSource: string;
  configSource: string;
  configSha256?: string | null;
  baseSha: string | null;
  headSha: string | null;
  treeSha: string | null;
  skipped: string[];
  filesScanned?: number;
  filesSkipped?: number;
  executionSkipped?: boolean;
  requiredGatesConfig?: Category[];
  completeness?: CoverageCompleteness;
  submodulesDetected?: string[];
  parseConfidence?: "structural" | "heuristic";
  packageCoverage?: PackageCoverage;
  /** Present only when --semantic or --semantic-dry-run is requested. */
  semantic?: SemanticBlock;
};

export type ComputeCompletenessInput = {
  mode: Receipt["mode"];
  executionSkipped: boolean;
  requiredGatesConfig?: Category[];
  executedCategories: Category[];
  missingRequiredGates: Category[];
  unverifiedPackages: string[];
  packageReasons?: PackageReason[];
  filesSkipped: number;
  submodulesDetected: string[];
  parseConfidence: "structural" | "heuristic";
  evidenceStatus: EvidenceStatus;
};

export function computeCompleteness(
  input: ComputeCompletenessInput,
): { completeness: CoverageCompleteness; complete: boolean } {
  const requiredSource: "default" | "config" =
    input.requiredGatesConfig && input.requiredGatesConfig.length > 0
      ? "config"
      : "default";
  const requiredCategories: Category[] =
    requiredSource === "config"
      ? [...new Set(input.requiredGatesConfig!)]
      : ["test"];
  const executedCategories = [...new Set(input.executedCategories)];
  const executedSet = new Set(executedCategories);
  const requiredSet = new Set(requiredCategories);
  const optionalNotEvaluated = (
    ["lint", "typecheck", "test"] as Category[]
  ).filter((c) => !executedSet.has(c) && !requiredSet.has(c));

  const incompleteReasons: IncompleteReason[] = [];
  const execSkipped = input.mode !== "full" || input.executionSkipped;
  if (execSkipped) {
    incompleteReasons.push("execution_skipped");
  } else {
    if (
      input.missingRequiredGates.length > 0 ||
      requiredCategories.some((c) => !executedSet.has(c))
    ) {
      incompleteReasons.push("required_gate_missing");
    }
    if (input.unverifiedPackages.length > 0) {
      incompleteReasons.push("package_unverified");
      if (input.packageReasons && input.packageReasons.length > 0) {
        const sortedDetails = [...new Set(input.packageReasons)].sort((a, b) =>
          a < b ? -1 : a > b ? 1 : 0,
        );
        incompleteReasons.push(...sortedDetails);
      }
    }
  }
  if (input.filesSkipped > 0) {
    incompleteReasons.push("files_skipped");
  }
  if (input.submodulesDetected.length > 0) {
    incompleteReasons.push("submodules_detected");
  }
  if (input.parseConfidence === "heuristic") {
    incompleteReasons.push("heuristic_parse");
  }
  if (input.evidenceStatus === "unverifiable") {
    incompleteReasons.push("evidence_unverifiable");
  }

  return {
    completeness: {
      rule: "required-categories-and-scope-v1",
      requiredCategories,
      requiredSource,
      executedCategories,
      optionalNotEvaluated,
      incompleteReasons,
    },
    complete: incompleteReasons.length === 0,
  };
}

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
    f.rule === "EVIDENCE_UNVERIFIABLE" ||
    f.rule === "WAIVER_EXPIRED" ||
    f.rule === "MISSING_BASELINE_TESTS"
  ) {
    return "env";
  }
  return "new";
}

export function buildSchemaV2(input: Receipt, opts: SchemaV2Options) {
  const r = ordered(sanitize(input));
  const exitCode = exitCodeOf(r.status);
  const gateCategories = [
    ...new Set(r.gates.map((g) => g.category).filter(Boolean)),
  ] as Category[];
  const notEvaluated = ["lint", "typecheck", "test"].filter(
    (name) => !gateCategories.some((c) => c === name),
  );
  const testsSkipped = r.gates.reduce(
    (sum, g) => sum + (g.testsSkipped ?? 0),
    0,
  );
  const testsDeselected = r.gates.reduce(
    (sum, g) => sum + (g.testsDeselected ?? 0),
    0,
  );
  const newBlockers = r.findings.filter(
    (f) => f.severity === "block" && originOf(f) === "new",
  ).length;
  const preExistingWarnings = 0;

  const changedPackages = opts.packageCoverage?.changedPackages ?? [];
  const verifiedPackages = opts.packageCoverage?.verifiedPackages ?? [];
  const unverifiedPackages = opts.packageCoverage?.unverifiedPackages ?? [];
  const missingRequiredGates = opts.packageCoverage?.missingRequiredGates ?? [];
  const submodulesDetected = opts.submodulesDetected ?? [];
  const parseConfidence = opts.parseConfidence ?? "structural";
  const filesScanned = opts.filesScanned ?? 0;
  const filesSkipped = opts.filesSkipped ?? opts.skipped.length;
  const evidence: EvidenceReport = opts.evidence ?? {
    status: opts.evidenceFresh ? "verified" : "unverifiable",
    method: "none",
    reason: null,
    fingerprint: null,
    limits: [],
  };

  const completeness =
    opts.completeness ??
    computeCompleteness({
      mode: r.mode,
      executionSkipped: opts.executionSkipped ?? r.mode !== "full",
      requiredGatesConfig: opts.requiredGatesConfig,
      executedCategories: gateCategories,
      missingRequiredGates,
      unverifiedPackages,
      packageReasons: opts.packageCoverage?.packageReasons,
      filesSkipped,
      submodulesDetected,
      parseConfidence,
      evidenceStatus: evidence.status,
    }).completeness;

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
    evidence,
    workingTreeClean: opts.workingTreeClean,
    executionSource: opts.executionSource,
    configSource: opts.configSource,
    configSha256: opts.configSha256 ?? null,
    baseSha: opts.baseSha,
    headSha: opts.headSha,
    treeSha: opts.treeSha,
    diffSha256: opts.diffSha256,
    parseConfidence,
    os: { platform: process.platform, arch: process.arch },
    runtime: process.version,
    summary: {
      blockers: r.summary.blockers,
      warnings: r.summary.warnings,
      waived: r.summary.waived ?? 0,
      newBlockers,
      preExistingWarnings,
      notComputed: ["preExistingWarnings"],
      gatesPassed: r.summary.gatesPassed,
      gatesFailed: r.summary.gatesFailed,
      testsSkipped,
      testsDeselected,
    },
    coverage: {
      evaluated: [...(filesScanned > 0 ? ["scanner"] : []), ...gateCategories],
      notEvaluated,
      skipped: opts.skipped,
      submodulesDetected,
      changedPackages,
      verifiedPackages,
      unverifiedPackages,
      missingRequiredGates,
      completeness,
      scanner: {
        filesScanned,
        filesSkipped,
        parseConfidence,
      },
      complete: completeness.incompleteReasons.length === 0,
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
    gates: r.gates.map((g) => {
      const legacy =
        g.failureKind !== undefined
          ? null
          : failed(g)
            ? classifyLegacyGate(g)
            : null;
      const decoded =
        g.exitCodeSigned !== undefined && g.exitCodeLabel !== undefined
          ? {
              exitCodeSigned: g.exitCodeSigned,
              exitCodeLabel: g.exitCodeLabel,
            }
          : decodeExit(g.exit);
      return {
        name: g.name,
        cwd: g.cwd ?? ".",
        category: g.category ?? "custom",
        cmd: g.cmd ?? null,
        packages: g.packages ?? [],
        exit: g.exit,
        durationMs: g.durationMs,
        failureKind:
          g.failureKind !== undefined
            ? g.failureKind
            : (legacy?.failureKind ?? null),
        attempts: g.attempts ?? null,
        exitCodeSigned: decoded.exitCodeSigned,
        exitCodeLabel: decoded.exitCodeLabel,
        signal: g.signal ?? null,
        suitesDetected: g.suitesDetected ?? null,
        metricStatus: g.metricStatus ?? null,
        testsRan: g.testsRan ?? null,
        testsPassed: g.testsPassed ?? null,
        testsFailed: g.testsFailed ?? null,
        testsSkipped: g.testsSkipped ?? null,
        testsDeselected: g.testsDeselected ?? null,
        expectedFailures: g.expectedFailures ?? null,
        failedTestIds: g.failedTestIds ?? [],
        errorTestIds: g.errorTestIds ?? [],
        failedTestDetails: g.failedTestDetails ?? [],
        failureIdConfidence: g.failureIdConfidence ?? null,
        error: g.error ?? null,
        summary: g.summary ?? null,
      };
    }),
    omitted: 0,
    ...(r.note ? { note: r.note } : {}),
    ...(opts.semantic ? { semantic: opts.semantic } : {}),
  });
}
