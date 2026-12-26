import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { template } from "../adapters";
import { config } from "../config";
import { excludedGatesByPath, execute } from "../gate";
import {
  DEFAULT_MANIFEST_PATH,
  evaluateManifest,
  loadManifest,
  saveManifest,
} from "../gate/manifest";
import { git, type AddedFileMeta } from "../git/diff-reader";
import { captureFingerprint } from "../git/freshness";
import { computePackageCoverage } from "../git/packages";
import { detectSubmodules, type Scope } from "../git/scope";
import {
  findSnapshotDepIssueForDirs,
  type SnapshotDepsState,
} from "../git/snapshot-deps";
import { receipt } from "../reporter/receipt";
import { redact } from "../reporter/redact";
import { applyWaivers, scanWithMeta, type FileContext } from "../scanner";
import { matchGlob } from "../scanner/glob";
import { registry } from "../scanner/registry";
import type { CheatFinding, Line, PackageCoverage, Receipt } from "../types";
import { loadCheckSettings, type CliState } from "./plan";

export async function runManifestUpdate(
  options: Map<string, string>,
): Promise<void> {
  process.chdir(git("rev-parse", "--show-toplevel").trimEnd());
  const external = options.get("--config");
  const settings = config(external);
  const gates = await execute(settings, false, false, [], process.cwd());
  const manifestPath = settings.manifest?.path ?? DEFAULT_MANIFEST_PATH;
  if (gates.some((g) => g.error?.startsWith("INFRA:")))
    throw Error("Gate infrastructure failure");
  const testGates = gates.filter((g) => g.category === "test");
  if (
    !testGates.length ||
    testGates.some(
      (g) => g.exit !== 0 || g.error || !g.executedTestIds?.length,
    )
  )
    throw Error("Manifest requires successful test gates with test IDs");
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
  sets: Line[][];
  skipped: string[];
  changed: boolean;
  changedFiles: string[];
  fileContexts: Map<string, FileContext>;
  addedFileMeta: AddedFileMeta[];
};

export type SnapshotCheckResult = {
  configSource: "external" | "repo" | "default";
  packageCoverage: PackageCoverage | undefined;
  parseConfidence: "structural" | "heuristic";
  evidenceFresh: boolean;
  submodulesDetected: string[];
  manifestExcluded: string[];
  data: Receipt;
};

export async function runCheckInSnapshot(
  input: SnapshotCheckInput,
): Promise<SnapshotCheckResult> {
  const {
    state,
    range,
    submodules,
    snapshotDeps,
    emptyDiff,
    hook,
    sets,
    skipped,
    changed,
    changedFiles,
    fileContexts,
    addedFileMeta,
  } = input;
  const { flags, options, mode, fast } = state;
  const {
    unsafe,
    configSource,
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
    return {
      configSource,
      packageCoverage: undefined,
      parseConfidence: "structural",
      evidenceFresh: true,
      submodulesDetected: range.baseSha
        ? detectSubmodules(git("ls-tree", "-rz", range.headSha!))
        : submodules,
      manifestExcluded: [],
      data: receipt(mode, missingManifest, [], flags.has("--strict"), note, 0),
    };
  }
  for (let i = skipped.length - 1; i >= 0; i--)
    if (settings.allowlist.some((p) => matchGlob(p, skipped[i])))
      skipped.splice(i, 1);
  let parseConfidence: "structural" | "heuristic" = "structural";
  let findings = sets.flatMap((rows) => {
    const fresh = new Set<string>();
    for (const [file, name] of [
      [".agents/skills/verdictgate/SKILL.md", "SKILL.md"],
      [".cursor/rules/verdictgate.mdc", "cursor-rule.mdc"],
    ]) {
      const lines = rows.filter((r) => r.file === file);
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
    const res = scanWithMeta(
      rows.filter((r) => !fresh.has(r.file)),
      settings.allowlist,
      settings.allowedLintDisables,
      { fileContexts, rules: settings.rules },
    );
    if (res.parseConfidence === "heuristic") parseConfidence = "heuristic";
    return res.findings;
  });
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
      : "";
  const gates = shouldRunGates
    ? await execute(
        settings,
        changed,
        flags.has("--strict"),
        changedFiles,
        process.cwd(),
        { snapshotMode: Boolean(range.treeSha) },
      )
    : [];
  const afterFp =
    shouldRunGates && !range.treeSha
      ? captureFingerprint(ignoredReportPaths)
      : "";
  const evidenceFresh =
    !shouldRunGates || !!range.treeSha || beforeFp === afterFp;
  if (!evidenceFresh) {
    findings.push({
      file: ".",
      line: 1,
      rule: "STALE_EVIDENCE",
      severity: "block",
      message: "Repository files changed during gate execution",
    });
  }

  const missing =
    !fast && !unsafe && !gates.some((g) => g.category === "test");
  if (missing)
    findings.push({
      file: ".",
      line: 1,
      severity: "warn",
      rule: "NO_TEST_GATE",
    });
  let packageCoverage: PackageCoverage | undefined;
  let manifestExcluded: string[] = [];
  let manifestExcludeNote: string | null = null;
  if (!fast && !unsafe) {
    const cov = computePackageCoverage(
      changedFiles,
      process.cwd(),
      settings,
      gates,
      missing,
    );
    packageCoverage = cov.coverage;
    findings.push(...cov.findings);
    if (manifest) {
      const manifestEval = evaluateManifest(
        manifest,
        gates,
        flags.has("--strict") || settings.manifest?.enforce === true,
        {
          scope: settings.manifest?.scope ?? "global",
          configuredGates: settings.gates,
          excludedGates: excludedByPath,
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
  }
  findings = applyWaivers(findings, settings.waivers);
  findings.push(...missingManifest);
  const note =
    [
      unsafe
        ? "Changed config ignored. Execution skipped."
        : fast
          ? "Static scan only"
          : missing
            ? "No test command detected"
            : null,
      skipped.length
        ? "Skipped oversized/binary or scan limit (" +
          skipped.length +
          "): " +
          skipped[0]
        : null,
      manifestExcludeNote,
    ]
      .filter(Boolean)
      .join(". ") || undefined;

  const totalSkippedTests = gates.reduce(
    (sum, g) => sum + (g.testsSkipped ?? 0),
    0,
  );
  const data = receipt(
    mode,
    findings,
    gates,
    flags.has("--strict"),
    note,
    skipped.length,
  );
  const reportPath = options.get("--report-full");
  data.strict = flags.has("--strict");
  if (packageCoverage && !packageCoverage.complete) data.incomplete = true;
  if (totalSkippedTests > 0) data.skipped = totalSkippedTests;
  if (reportPath) data.report = basename(reportPath);

  return {
    configSource,
    packageCoverage,
    parseConfidence,
    evidenceFresh,
    submodulesDetected: range.baseSha
      ? detectSubmodules(git("ls-tree", "-rz", range.headSha!))
      : submodules,
    manifestExcluded,
    data,
  };
}
