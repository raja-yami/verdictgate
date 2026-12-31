export type Verdict = "PASS" | "WARN" | "BLOCKED" | "ERROR";
export type ExitCode = 0 | 1 | 2;
export type Waiver = {
  rule: Rule;
  path: string;
  reason: string;
  expiresOn?: string;
};
export type Category =
  | "typecheck"
  | "lint"
  | "test"
  | "build"
  | "artifact"
  | "custom";
export type ReportFormat = "auto" | "junit" | "tap" | "text";
export type ManifestScope = "global" | "selected";
export type GateConfig = {
  name: string;
  cwd?: string;
  cmd: string;
  category: Category;
  packages?: string[];
  paths?: string[];
  reportFormat?: ReportFormat;
  reportPath?: string | null;
};
export type FailureKind =
  | "assertion"
  | "command_failed"
  | "timeout"
  | "spawn_error"
  | "crash";
export type Config = {
  allowlist: string[];
  timeoutMs: number;
  retries?: number;
  testCommand?: string;
  waivers?: Waiver[];
  allowedLintDisables?: string[];
  gates?: GateConfig[];
  requiredGates?: Category[];
  coverage?: {
    requireChangedPackages?: boolean;
  };
  rules?: Partial<Record<Rule, "block" | "warn" | "off">>;
  hygiene?: {
    maxBinaryBytes?: number;
  };
  manifest?: {
    path?: string;
    enforce?: boolean;
    scope?: ManifestScope;
  };
};
import type { Rule } from "./scanner/registry";
export type { Rule };
export type Line = {
  file: string;
  line: number;
  text: string;
  added: boolean;
  code?: string;
  literals?: string[];
  comment?: string;
  managed?: boolean;
  pair?: string;
  removedCase?: boolean;
  weakened?: boolean;
  reformatted?: boolean;
  stage?: DiffStage;
};
export type DiffStage = "staged" | "unstaged";
export type DiffBatch = {
  rows: Line[];
  stage: DiffStage;
  isBootstrapConfig: boolean;
};
export type CheatFinding = {
  findingId?: string;
  file: string;
  line: number;
  rule: Rule;
  severity: "block" | "warn" | "waived";
  kind?: "moved" | "replaced" | "removed";
  originalSeverity?: "block" | "warn";
  waiverReason?: string;
  origin?: "new" | "pre_existing" | "env";
  message?: string;
  before?: string;
  after?: string;
};
export type FailedTestDetail = {
  id: string;
  name: string;
  suite?: string;
  file?: string;
  line?: number;
  reason?: string;
};
export type GateResult = {
  category?: Category;
  cwd?: string;
  packages?: string[];
  directories?: string[];
  name: string;
  exit: number | null;
  durationMs: number;
  cmd?: string;
  suitesDetected?: number;
  metricStatus?: "complete" | "partial" | "unknown";
  testsRan?: number;
  testsPassed?: number;
  testsFailed?: number;
  testsSkipped?: number;
  testsDeselected?: number;
  expectedFailures?: number;
  executedTestIds?: string[];
  failedTestIds?: string[];
  errorTestIds?: string[];
  failedTestDetails?: FailedTestDetail[];
  failureIdConfidence?: "high" | "medium" | "low";
  error?: string;
  summary?: string;
  failureKind?: FailureKind | null;
  attempts?: number;
  exitCodeSigned?: number | null;
  exitCodeLabel?: string | null;
  signal?: string | null;
  infraFailure?: boolean;
};
export type EvidenceStatus =
  | "verified"
  | "stale"
  | "unverifiable"
  | "not_applicable";
export type EvidenceMethod =
  | "worktree-fingerprint"
  | "base-fingerprint"
  | "staged-snapshot"
  | "static-only"
  | "none";
export type EvidenceFingerprint = {
  algorithm: "sha256";
  before: string | null;
  after: string | null;
  entries: number;
  ignored: number;
  readFailures: number;
  gitFailures: number;
};
export type EvidenceReport = {
  status: EvidenceStatus;
  method: EvidenceMethod;
  reason: string | null;
  fingerprint: EvidenceFingerprint | null;
  limits: string[];
};
export type PackageReason =
  | "package_unverified:spawn_error"
  | "package_unverified:timeout"
  | "package_unverified:crash"
  | `package_unverified:gate_failed:${Category}`
  | `package_unverified:gate_missing:${Category}`
  | `package_unverified:not_covered:${Category}`;
export type IncompleteReason =
  | "required_gate_missing"
  | "package_unverified"
  | PackageReason
  | "files_skipped"
  | "submodules_detected"
  | "heuristic_parse"
  | "execution_skipped"
  | "evidence_unverifiable";
export type CoverageCompleteness = {
  rule: "required-categories-and-scope-v1";
  requiredCategories: Category[];
  requiredSource: "default" | "config";
  executedCategories: Category[];
  optionalNotEvaluated: Category[];
  incompleteReasons: IncompleteReason[];
};
export type CoverageScanner = {
  filesScanned: number;
  filesSkipped: number;
  parseConfidence: "structural" | "heuristic";
};
export type PackageCoverage = {
  changedPackages: string[];
  verifiedPackages: string[];
  unverifiedPackages: string[];
  missingRequiredGates: Category[];
  complete: boolean;
  packageReasons?: PackageReason[];
};
export type Receipt = {
  schemaVersion: 1;
  scope?: "worktree" | "staged" | "base";
  head?: string;
  strict?: boolean;
  incomplete?: boolean;
  skipped?: number;
  report?: string;
  status: Verdict;
  mode: "full" | "fast" | "no-exec";
  summary: {
    blockers: number;
    warnings: number;
    waived?: number;
    gatesPassed: number;
    gatesFailed: number;
  };
  findings: CheatFinding[];
  gates: GateResult[];
  omitted: number;
  note?: string;
};
