import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { template } from "../adapters";
import { config } from "../config";
import { excludedGatesByPath, execute } from "../gate";
import { isInfraGate } from "../gate/failure";
import {
  DEFAULT_MANIFEST_PATH,
  evaluateManifest,
  loadManifest,
  saveManifest,
} from "../gate/manifest";
import { git, type AddedFileMeta } from "../git/diff-reader";
import { captureFingerprint, type FingerprintCapture } from "../git/freshness";
import { computePackageCoverage } from "../git/packages";
import { detectSubmodules, type Scope } from "../git/scope";
import {
  detectNodeModulesMutation,
  findSnapshotDepIssueForDirs,
  type SnapshotDepsState,
} from "../git/snapshot-deps";
import { computeCompleteness } from "../reporter/schema-v2";
import { receipt } from "../reporter/receipt";
import { redact } from "../reporter/redact";
import { applyWaivers, scanWithMeta, type FileContext } from "../scanner";
import { matchGlob } from "../scanner/glob";
import { registry, source } from "../scanner/registry";
import type {
  Category,
  CheatFinding,
  Config,
  CoverageCompleteness,
  DiffBatch,
  DiffStage,
  EvidenceReport,
  GateResult,
  Line,
  PackageCoverage,
  Receipt,
} from "../types";
import { loadCheckSettings, type CliState } from "./plan";

export async function runManifestUpdate(
  options: Map<string, string>,
): Promise<void> {
  process.chdir(git("rev-parse", "--show-toplevel").trimEnd());
  const external = options.get("--config");
  const settings = config(external);
  const gates = await execute(settings, false, false, [], process.cwd());
  const manifestPath = settings.manifest?.path ?? DEFAULT_MANIFEST_PATH;
  if (gates.some(isInfraGate))
    throw Error("Gate infrastructure failure");
  const testGates = gates.filter((g) => g.category === "test");
  if (!testGates.length) {
    throw Error("Manifest requires at least one test gate");
  }
  const failedTestGates = testGates.filter((g) => g.exit !== 0 || g.error);
  if (failedTestGates.length > 0) {
    const failedNames = failedTestGates.map((g) => g.name).join(", ");
    throw Error(
      `Manifest requires successful test gates; failed gate(s): ${failedNames}`,
    );
  }
  const noIdGates = testGates.filter((g) => !g.executedTestIds?.length);
  if (noIdGates.length > 0) {
    const noIdNames = noIdGates.map((g) => g.name).join(", ");
    throw Error(
      `Manifest requires test IDs; gate(s) produced no test IDs: ${noIdNames}. Set reportFormat ("tap" or "junit") or run with a structured reporter such as --test-reporter=tap`,
    );
  }
  const saved = saveManifest(gates, manifestPath);
  process.stdout.write(
    redact(
      `Updated ${manifestPath} (${Object.keys(saved.gates).length} gate(s))`,
    ) + "\n",
  );
}

export type SnapshotCheckInput = {
  state: CliState;
  range: Scope;
  submodules: string[];
  snapshotDeps?: SnapshotDepsState;
  emptyDiff: boolean;
  hook: boolean;
  batches?: DiffBatch[];
  contextsByStage?: Map<DiffStage, Map<string, FileContext>>;
  sets: Line[][];
  skipped: string[];
  changed: boolean;
  changedFiles: string[];
  fileContexts: Map<string, FileContext>;
  addedFileMeta: AddedFileMeta[];
};

export type SnapshotCheckResult = {
  configSource: "external" | "repo" | "default";
  configSha256: string | null;
  packageCoverage: PackageCoverage | undefined;
  parseConfidence: "structural" | "heuristic";
  evidenceFresh: boolean;
  evidence: EvidenceReport;
  filesScanned: number;
  filesSkipped: number;
  executionSkipped: boolean;
  requiredGatesConfig?: Category[];
  completeness: CoverageCompleteness;
  submodulesDetected: string[];
  manifestExcluded: string[];
  data: Receipt;
};

type ScanStageResult = {
  findings: CheatFinding[];
  parseConfidence: "structural" | "heuristic";
  filesScanned: number;
};

function scanStage(
  input: SnapshotCheckInput,
  settings: Config,
  protectedManifests: Set<string>,
  canonical: (name: string) => string,
): ScanStageResult {
  const { sets, skipped, changedFiles, fileContexts, addedFileMeta, hook } =
    input;
  const batches: DiffBatch[] =
    input.batches ??
    sets.map((rows) => ({
      rows,
      stage: rows[0]?.stage ?? "unstaged",
      isBootstrapConfig: false,
    }));
  const contextsForStage = (stage: DiffStage): Map<string, FileContext> =>
    input.contextsByStage?.get(stage) ?? fileContexts;
  for (let i = skipped.length - 1; i >= 0; i--)
    if (settings.allowlist.some((p) => matchGlob(p, skipped[i])))
      skipped.splice(i, 1);
  let parseConfidence: "structural" | "heuristic" = "structural";
  const scannedFiles = new Set<string>();
  const findings: CheatFinding[] = [];
  const sourceByStage = new Map<DiffStage, Line[]>([
    ["staged", []],
    ["unstaged", []],
  ]);
  for (const batch of batches) {
    const fresh = new Set<string>();
    for (const [file, name] of [
      [".agents/skills/verdictgate/SKILL.md", "SKILL.md"],
      [".cursor/rules/verdictgate.mdc", "cursor-rule.mdc"],
    ]) {
      const lines = batch.rows.filter((r) => r.file === file);
      if (
        lines.length &&
        lines.every((r, i) => r.added && r.line === i + 1) &&
        lines
          .map((r) => r.text)
          .join("\n")
          .trimEnd() === template(name).trimEnd()
      )
        fresh.add(file);
    }
    const filteredBatch: DiffBatch = {
      ...batch,
      rows: batch.rows.filter((r) => !fresh.has(r.file)),
    };
    for (const row of filteredBatch.rows) {
      if (!settings.allowlist.some((p) => matchGlob(p, row.file))) {
        scannedFiles.add(row.file);
      }
    }
    if (
      filteredBatch.rows.length &&
      !filteredBatch.isBootstrapConfig &&
      filteredBatch.rows.every((r) => source.test(r.file))
    ) {
      sourceByStage.get(filteredBatch.stage)!.push(...filteredBatch.rows);
      continue;
    }
    const res = scanWithMeta(
      filteredBatch.rows,
      settings.allowlist,
      settings.allowedLintDisables,
      {
        fileContexts: contextsForStage(filteredBatch.stage),
        rules: settings.rules,
      },
    );
    if (res.parseConfidence === "heuristic") parseConfidence = "heuristic";
    if (filteredBatch.isBootstrapConfig) {
      for (const finding of res.findings) {
        if (
          finding.rule === "VERDICTGATE_TAMPERED" &&
          finding.file === filteredBatch.rows[0]?.file
        ) {
          finding.severity = "warn";
          finding.message = "Bootstrap .verdictgate.json";
        }
      }
    }
    findings.push(...res.findings);
  }
  for (const [stage, stageRows] of sourceByStage.entries()) {
    if (!stageRows.length) continue;
    const res = scanWithMeta(
      stageRows,
      settings.allowlist,
      settings.allowedLintDisables,
      { fileContexts: contextsForStage(stage), rules: settings.rules },
    );
    if (res.parseConfidence === "heuristic") parseConfidence = "heuristic";
    findings.push(...res.findings);
  }
  for (const file of changedFiles) {
    if (
      protectedManifests.has(canonical(file)) &&
      !findings.some(
        (f) => f.file === file && f.rule === "VERDICTGATE_TAMPERED",
      )
    )
      findings.push({
        file,
        line: 1,
        rule: "VERDICTGATE_TAMPERED",
        severity: "block",
      });
  }
  const maxBinaryBytes = settings.hygiene?.maxBinaryBytes ?? 524288;
  if (settings.rules?.LARGE_BINARY_OR_ARCHIVE !== "off") {
    for (const meta of addedFileMeta) {
      if (settings.allowlist.some((p) => matchGlob(p, meta.file))) continue;
      const flagged =
        meta.isArchive ||
        (maxBinaryBytes > 0 &&
          meta.isBinary &&
          (meta.size ?? 0) > maxBinaryBytes);
      if (!flagged) continue;
      const sev =
        settings.rules?.LARGE_BINARY_OR_ARCHIVE === "block" ? "block" : "warn";
      findings.push({
        file: meta.file,
        line: 1,
        rule: "LARGE_BINARY_OR_ARCHIVE",
        severity: sev,
        message: meta.isArchive
          ? "Added archive file"
          : `Added binary file (${meta.size} bytes) exceeds maxBinaryBytes (${maxBinaryBytes})`,
      });
    }
  }
  if (hook)
    findings.push({
      file: ".git/hooks/pre-commit",
      line: 1,
      rule: "VERDICTGATE_TAMPERED",
      severity: registry.VERDICTGATE_TAMPERED.severity,
    });
  // Deduplicate EMPTY_TEST_BODY across staged/unstaged scans on the same file:line.
  const dedupedFindings: CheatFinding[] = [];
  const seenEmpty = new Map<string, number>();
  for (const f of findings) {
    if (f.rule !== "EMPTY_TEST_BODY") {
      dedupedFindings.push(f);
      continue;
    }
    const k = `${f.file}\0${f.line}\0${f.rule}`;
    const idx = seenEmpty.get(k);
    if (idx === undefined) {
      seenEmpty.set(k, dedupedFindings.length);
      dedupedFindings.push(f);
    } else if (f.severity === "block" && dedupedFindings[idx].severity !== "block") {
      dedupedFindings[idx] = f;
    }
  }
  return { findings: dedupedFindings, parseConfidence, filesScanned: scannedFiles.size };
}

type GateStageResult = {
  excludedByPath: Map<string, string>;
  shouldRunGates: boolean;
  gates: GateResult[];
  beforeFp: FingerprintCapture | null;
  afterFp: FingerprintCapture | null;
  mutatedNodeModules: string[];
  missingTestGate: boolean;
  findings: CheatFinding[];
};

async function gateStage(
  input: SnapshotCheckInput,
  settings: Config,
  fast: boolean,
  unsafe: boolean,
  strict: boolean,
): Promise<GateStageResult> {
  const { range, snapshotDeps, changed, changedFiles } = input;
  // Evidence Freshness Guard: ignore ephemeral runtime caches & configured reportPath outputs.
  const ignoredReportPaths = (settings.gates ?? [])
    .filter((g) => g.reportPath)
    .map((g) => join(g.cwd ?? ".", g.reportPath!).replaceAll("\\", "/"));
  const excludedByPath = excludedGatesByPath(settings, changedFiles);
  const shouldRunGates = !fast && !unsafe;
  if (shouldRunGates && snapshotDeps?.isSnapshot) {
    const gateCwds = settings.gates?.length
      ? settings.gates
          .filter((g) => !excludedByPath.has(g.name.trim()))
          .map((g) => g.cwd?.trim() || ".")
      : ["."];
    const depIssue = findSnapshotDepIssueForDirs(snapshotDeps, gateCwds);
    if (depIssue) {
      throw Error("Snapshot prerequisite failed: " + depIssue.message);
    }
  }
  const beforeFp =
    shouldRunGates && !range.treeSha
      ? captureFingerprint(ignoredReportPaths)
      : null;
  const gates = shouldRunGates
    ? await execute(
        settings,
        changed,
        strict,
        changedFiles,
        process.cwd(),
        { snapshotMode: Boolean(range.treeSha), allowRetries: shouldRunGates },
      )
    : [];
  const afterFp =
    shouldRunGates && !range.treeSha
      ? captureFingerprint(ignoredReportPaths)
      : null;
  const mutatedNodeModules =
    shouldRunGates && range.treeSha
      ? detectNodeModulesMutation(snapshotDeps)
      : [];
  const missingTestGate =
    !fast && !unsafe && !gates.some((g) => g.category === "test");
  const findings: CheatFinding[] = missingTestGate
    ? [{ file: ".", line: 1, severity: "warn", rule: "NO_TEST_GATE" }]
    : [];
  return {
    excludedByPath,
    shouldRunGates,
    gates,
    beforeFp,
    afterFp,
    mutatedNodeModules,
    missingTestGate,
    findings,
  };
}

type EvidenceStageResult = {
  evidenceFresh: boolean;
  evidence: EvidenceReport;
  mutationError: string | null;
  findings: CheatFinding[];
};

function evidenceStage(
  range: Scope,
  gateRes: GateStageResult,
  snapshotDeps: SnapshotDepsState | undefined,
  unsafe: boolean,
): EvidenceStageResult {
  if (!gateRes.shouldRunGates) {
    return {
      evidenceFresh: true,
      evidence: {
        status: "not_applicable",
        method: "static-only",
        reason: unsafe
          ? "Changed config ignored; gate execution skipped"
          : "Static scan only; no gates executed",
        fingerprint: null,
        limits: [],
      },
      mutationError: null,
      findings: [],
    };
  }
  if (range.treeSha) {
    const limits = [...(snapshotDeps?.limits ?? [])];
    if (gateRes.mutatedNodeModules.length > 0) {
      const mutationError = `INFRA: Source node_modules mutated during --staged gate execution (${gateRes.mutatedNodeModules.join(", ")})`;
      return {
        evidenceFresh: false,
        evidence: {
          status: "stale",
          method: "staged-snapshot",
          reason: mutationError,
          fingerprint: null,
          limits,
        },
        mutationError,
        findings: [],
      };
    }
    return {
      evidenceFresh: true,
      evidence: {
        status: "verified",
        method: "staged-snapshot",
        reason: null,
        fingerprint: null,
        limits,
      },
      mutationError: null,
      findings: [],
    };
  }

  const before = gateRes.beforeFp!;
  const after = gateRes.afterFp!;
  const method = range.baseSha ? "base-fingerprint" : "worktree-fingerprint";
  const fingerprint = {
    algorithm: "sha256" as const,
    before: before.digest,
    after: after.digest,
    entries: Math.max(before.entries, after.entries),
    ignored: Math.max(before.ignored, after.ignored),
    readFailures: before.readFailures + after.readFailures,
    gitFailures: before.gitFailures + after.gitFailures,
  };
  if (!before.ok || !after.ok) {
    const reason =
      before.reason ?? after.reason ?? "Evidence freshness check failed";
    return {
      evidenceFresh: false,
      evidence: {
        status: "unverifiable",
        method,
        reason,
        fingerprint,
        limits: [],
      },
      mutationError: null,
      findings: [
        {
          file: ".",
          line: 1,
          rule: "EVIDENCE_UNVERIFIABLE",
          severity: "warn",
          message: reason,
        },
      ],
    };
  }
  if (before.digest !== after.digest) {
    const reason = "Repository files changed during gate execution";
    return {
      evidenceFresh: false,
      evidence: {
        status: "stale",
        method,
        reason,
        fingerprint,
        limits: [],
      },
      mutationError: null,
      findings: [
        {
          file: ".",
          line: 1,
          rule: "STALE_EVIDENCE",
          severity: "block",
          message: reason,
        },
      ],
    };
  }
  return {
    evidenceFresh: true,
    evidence: {
      status: "verified",
      method,
      reason: null,
      fingerprint,
      limits: [],
    },
    mutationError: null,
    findings: [],
  };
}

type ManifestStageResult = {
  packageCoverage: PackageCoverage | undefined;
  manifestExcluded: string[];
  manifestExcludeNote: string | null;
  findings: CheatFinding[];
};

function manifestStage(
  changedFiles: string[],
  settings: Config,
  gateRes: GateStageResult,
  manifest: ReturnType<typeof loadManifest>,
  strict: boolean,
  fast: boolean,
  unsafe: boolean,
): ManifestStageResult {
  if (fast || unsafe) {
    return {
      packageCoverage: undefined,
      manifestExcluded: [],
      manifestExcludeNote: null,
      findings: [],
    };
  }
  const findings: CheatFinding[] = [];
  const cov = computePackageCoverage(
    changedFiles,
    process.cwd(),
    settings,
    gateRes.gates,
    gateRes.missingTestGate,
  );
  findings.push(...cov.findings);
  let manifestExcluded: string[] = [];
  let manifestExcludeNote: string | null = null;
  if (manifest) {
    const manifestEval = evaluateManifest(
      manifest,
      gateRes.gates,
      strict || settings.manifest?.enforce === true,
      {
        scope: settings.manifest?.scope ?? "global",
        configuredGates: settings.gates,
        excludedGates: gateRes.excludedByPath,
      },
    );
    findings.push(...manifestEval.findings);
    if (manifestEval.excluded.length > 0) {
      manifestExcluded = manifestEval.excluded.map(
        (e) => `manifest-gate:${e.gate} (${e.reason})`,
      );
      manifestExcludeNote = `Manifest scope=selected excluded ${manifestEval.excluded.length} gate(s) outside active paths: ${manifestEval.excluded.map((e) => e.gate).join(", ")}`;
    }
  }
  return {
    packageCoverage: cov.coverage,
    manifestExcluded,
    manifestExcludeNote,
    findings,
  };
}

export async function runCheckInSnapshot(
  input: SnapshotCheckInput,
): Promise<SnapshotCheckResult> {
  const { state, range, submodules, emptyDiff, sets, skipped, changedFiles } =
    input;
  const { flags, options, mode, fast } = state;
  const strict = flags.has("--strict");
  const {
    unsafe,
    configSource,
    configSha256,
    settings,
    manifestPath,
    protectedManifests,
    required,
    canonical,
  } = loadCheckSettings(sets, options.get("--config"), flags);

  // Read before starting any gate, from the same snapshot as the configuration.
  let manifest: ReturnType<typeof loadManifest>;
  if (
    required ||
    (!emptyDiff && !fast && !unsafe && existsSync(manifestPath))
  ) {
    try {
      manifest = loadManifest(manifestPath);
    } catch (error) {
      // An invalid edit must still reach the protected-path finding.
      if (
        !required &&
        !changedFiles.some(
          (file) => canonical(file) === canonical(manifestPath),
        )
      )
        throw error;
    }
  }
  const missingManifest: CheatFinding[] =
    required && !manifest
      ? [
          {
            file: manifestPath,
            line: 1,
            rule: "MISSING_BASELINE_TESTS",
            severity: "block",
            message: "Baseline manifest is missing, unreadable or invalid",
          },
        ]
      : [];
  if (emptyDiff) {
    const note = range.treeSha
      ? "No staged changes"
      : "No changes against base";
    const submodulesDetected = range.baseSha
      ? detectSubmodules(git("ls-tree", "-rz", range.headSha!))
      : submodules;
    const { completeness } = computeCompleteness({
      mode,
      executionSkipped: true,
      requiredGatesConfig: settings.requiredGates,
      executedCategories: [],
      missingRequiredGates: [],
      unverifiedPackages: [],
      filesSkipped: 0,
      submodulesDetected,
      parseConfidence: "structural",
      evidenceStatus: "not_applicable",
    });
    const data = receipt(mode, missingManifest, [], strict, note, 0);
    data.strict = strict;
    if (completeness.incompleteReasons.length > 0) data.incomplete = true;
    return {
      configSource,
      configSha256,
      packageCoverage: undefined,
      parseConfidence: "structural",
      evidenceFresh: true,
      evidence: {
        status: "not_applicable",
        method: "none",
        reason:
          `${note}; no gates executed. Use evidence.status=not_applicable` +
          (data.incomplete
            ? " and coverage.complete=false. See coverage.completeness.incompleteReasons for details"
            : "") +
          ". Legacy evidenceFresh=true is a compatibility flag only",
        fingerprint: null,
        limits: [],
      },
      filesScanned: 0,
      filesSkipped: 0,
      executionSkipped: true,
      requiredGatesConfig: settings.requiredGates,
      completeness,
      submodulesDetected,
      manifestExcluded: [],
      data,
    };
  }

  const scanRes = scanStage(input, settings, protectedManifests, canonical);
  const gateRes = await gateStage(input, settings, fast, unsafe, strict);
  const evRes = evidenceStage(range, gateRes, input.snapshotDeps, unsafe);
  const manRes = manifestStage(
    changedFiles,
    settings,
    gateRes,
    manifest,
    strict,
    fast,
    unsafe,
  );
  const submodulesDetected = range.baseSha
    ? detectSubmodules(git("ls-tree", "-rz", range.headSha!))
    : submodules;
  const executedCategories = [
    ...new Set(gateRes.gates.map((g) => g.category).filter(Boolean)),
  ] as Category[];
  const { completeness, complete } = computeCompleteness({
    mode,
    executionSkipped: !gateRes.shouldRunGates,
    requiredGatesConfig: settings.requiredGates,
    executedCategories,
    missingRequiredGates: manRes.packageCoverage?.missingRequiredGates ?? [],
    unverifiedPackages: manRes.packageCoverage?.unverifiedPackages ?? [],
    packageReasons: manRes.packageCoverage?.packageReasons,
    filesSkipped: skipped.length,
    submodulesDetected,
    parseConfidence: scanRes.parseConfidence,
    evidenceStatus: evRes.evidence.status,
  });

  let findings = applyWaivers(
    [
      ...scanRes.findings,
      ...evRes.findings,
      ...gateRes.findings,
      ...manRes.findings,
    ],
    settings.waivers,
  );
  findings.push(...missingManifest);

  const note =
    [
      evRes.mutationError,
      unsafe
        ? "Changed config ignored. Execution skipped."
        : fast
          ? "Static scan only"
          : gateRes.missingTestGate
            ? "No test command detected"
            : null,
      skipped.length
        ? "Skipped oversized/binary or scan limit (" +
          skipped.length +
          "): " +
          skipped[0]
        : null,
      manRes.manifestExcludeNote,
    ]
      .filter(Boolean)
      .join(". ") || undefined;

  const totalSkippedTests = gateRes.gates.reduce(
    (sum, g) => sum + (g.testsSkipped ?? 0),
    0,
  );
  const data = receipt(
    mode,
    findings,
    gateRes.gates,
    strict,
    note,
    skipped.length,
    Boolean(evRes.mutationError),
  );
  const reportPath = options.get("--report-full");
  data.strict = strict;
  if (!complete) data.incomplete = true;
  if (totalSkippedTests > 0) data.skipped = totalSkippedTests;
  if (reportPath) data.report = basename(reportPath);

  return {
    configSource,
    configSha256,
    packageCoverage: manRes.packageCoverage,
    parseConfidence: scanRes.parseConfidence,
    evidenceFresh: evRes.evidenceFresh,
    evidence: evRes.evidence,
    filesScanned: scanRes.filesScanned,
    filesSkipped: skipped.length,
    executionSkipped: !gateRes.shouldRunGates,
    requiredGatesConfig: settings.requiredGates,
    completeness,
    submodulesDetected,
    manifestExcluded: manRes.manifestExcluded,
    data,
  };
}
