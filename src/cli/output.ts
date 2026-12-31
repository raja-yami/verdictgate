import { lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { git } from "../git/diff-reader";
import type { Scope } from "../git/scope";
import { json } from "../reporter/json-reporter";
import { exitCodeOf, receipt } from "../reporter/receipt";
import { sanitize } from "../reporter/redact";
import { buildSchemaV2, type SchemaV2Options } from "../reporter/schema-v2";
import { terminal } from "../reporter/terminal-reporter";
import type { GateResult, Receipt } from "../types";
import { scopeOf, type CliState } from "./plan";

function stripV2GateFields(g: GateResult): GateResult {
  const {
    failureKind: _fk,
    attempts: _at,
    exitCodeSigned: _ecs,
    exitCodeLabel: _ecl,
    signal: _sig,
    infraFailure: _inf,
    testsDeselected: _td,
    ...rest
  } = g;
  return rest;
}

function stripV2ReceiptFields(r: Receipt): Receipt {
  return {
    ...r,
    gates: r.gates.map(stripV2GateFields),
  };
}

function lstatSafe(p: string): {
  stat: ReturnType<typeof lstatSync> | undefined;
  enotdir: boolean;
} {
  try {
    return { stat: lstatSync(p, { throwIfNoEntry: false }), enotdir: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOTDIR") {
      return { stat: undefined, enotdir: true };
    }
    throw error;
  }
}

function validateAncestorDirectory(dirPath: string, allowMissing: boolean): void {
  let cur = dirPath;
  let { stat, enotdir } = lstatSafe(cur);
  let sawEnotdir = enotdir;
  while ((allowMissing || enotdir) && !stat && dirname(cur) !== cur) {
    cur = dirname(cur);
    ({ stat, enotdir } = lstatSafe(cur));
    sawEnotdir ||= enotdir;
  }
  if (sawEnotdir) {
    throw Error(
      `Report parent must be a directory: ${!stat || stat.isDirectory() ? dirPath : cur}`,
    );
  }
  if (!stat) throw Error(`Report output directory does not exist: ${dirPath}`);
  // Ancestor symlinks/junctions are allowed when realpath resolves to a directory.
  let realCur: string;
  try {
    realCur = realpathSync(cur);
  } catch {
    throw Error(`Report parent must be a directory: ${cur}`);
  }
  let targetStat: ReturnType<typeof statSync> | undefined;
  try {
    targetStat = statSync(realCur);
  } catch {
    targetStat = undefined;
  }
  if (!targetStat?.isDirectory()) {
    throw Error(`Report parent must be a directory: ${cur}`);
  }
}

function validateReportDirTarget(rawDir: string): void {
  // Probe rawDir first so POSIX ENOTDIR on trailing slashes (e.g. `existing.json/`) is preserved.
  const rawProbe = lstatSafe(rawDir);
  if (rawProbe.enotdir) {
    throw Error(`Report parent must be a directory: ${rawDir}`);
  }
  // Probe normalized path without trailing slash so `link/` cannot mask a symlink target.
  const cleanDir = resolve(rawDir);
  const targetProbe = cleanDir === rawDir ? rawProbe : lstatSafe(cleanDir);
  if (targetProbe.enotdir) {
    throw Error(`Report parent must be a directory: ${rawDir}`);
  }
  if (targetProbe.stat) {
    if (targetProbe.stat.isSymbolicLink()) {
      throw Error(`Report target directory cannot be a symlink: ${cleanDir}`);
    }
    if (!targetProbe.stat.isDirectory()) {
      throw Error(`Report target must be a directory: ${cleanDir}`);
    }
    validateAncestorDirectory(cleanDir, false);
    return;
  }
  validateAncestorDirectory(dirname(cleanDir), true);
}

export function resolveReportTarget(
  options: Map<string, string>,
  now = new Date(),
  pid = process.pid,
): string | undefined {
  const dir = options.get("--report-dir");
  const full = options.get("--report-full");
  if (dir && full)
    throw Error("--report-full and --report-dir are mutually exclusive");
  if (dir) {
    validateReportDirTarget(dir);
    const stamp = now.toISOString().replace(/[-:.]/g, "");
    options.set("--report-full", join(dir, `verdictgate-${stamp}-${pid}.json`));
    options.delete("--report-dir");
  } else if (full) {
    const rawProbe = lstatSafe(full);
    const cleanFull = resolve(full);
    const cleanProbe = cleanFull === full ? rawProbe : lstatSafe(cleanFull);
    if (rawProbe.enotdir || cleanProbe.enotdir) {
      throw Error(`Report parent must be a directory: ${full}`);
    }
    if (cleanProbe.stat?.isSymbolicLink()) {
      throw Error(`Report target cannot be a symlink: ${cleanFull}`);
    }
    if (cleanProbe.stat?.isDirectory()) {
      const stamp = now.toISOString().replace(/[-:.]/g, "");
      options.set("--report-full", join(cleanFull, `verdictgate-${stamp}-${pid}.json`));
    }
  }
  validateReportFullPath(options.get("--report-full"), Boolean(dir));
  return dir;
}

export function validateReportFullPath(reportPath: string | undefined, allowMissing = false): void {
  if (!reportPath) return;
  const rawProbe = lstatSafe(reportPath);
  const cleanPath = resolve(reportPath);
  const cleanProbe = cleanPath === reportPath ? rawProbe : lstatSafe(cleanPath);
  if (rawProbe.enotdir || cleanProbe.enotdir) {
    throw Error(`Report parent must be a directory: ${reportPath}`);
  }
  validateAncestorDirectory(dirname(cleanPath), allowMissing);
  if (cleanProbe.stat) {
    if (cleanProbe.stat.isSymbolicLink()) {
      throw Error(`Report target cannot be a symlink: ${cleanPath}`);
    }
    throw Error(`Report file already exists (EEXIST): ${reportPath}`);
  }
}

export function prepareReportTarget(reportPath: string | undefined, dir: string | undefined): void {
  if (dir) {
    validateReportDirTarget(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  validateReportFullPath(reportPath, false);
}

export function emitReport(
  state: CliState,
  data: Receipt,
  head: string | undefined,
  scopeName = "working-tree",
  tree?: string,
  v2Opts?: SchemaV2Options,
): void {
  const scopeVal = scopeOf({
    staged: state.flags.has("--staged"),
    base: state.baseRequested,
  });
  const enriched = sanitize({
    ...data,
    scope: scopeVal,
    head,
  });
  process.exitCode = exitCodeOf(enriched.status);

  if (state.flags.has("--json") && state.schemaVersion === 2 && v2Opts) {
    process.stdout.write(
      JSON.stringify(buildSchemaV2(enriched, v2Opts)) + "\n",
    );
    return;
  }
  const output = state.flags.has("--json")
    ? state.flags.has("--all-findings")
      ? JSON.stringify(stripV2ReceiptFields(enriched))
      : json(enriched)
    : terminal(enriched, scopeName, tree);
  process.stdout.write(output + "\n");
}

export type AuditMeta = {
  version: string;
  scopeName: string;
  workingTreeClean: boolean;
  executionSource: string;
  range: Scope;
  diffSha256: string;
  skipped: string[];
};

export function writeAuditReport(
  reportPath: string | undefined,
  schemaVersion: 1 | 2,
  data: Receipt,
  v2Opts: SchemaV2Options,
  meta: AuditMeta,
): void {
  if (!reportPath) return;
  if (schemaVersion === 2) {
    writeFileSync(
      reportPath,
      JSON.stringify(buildSchemaV2(data, v2Opts), null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    return;
  }
  const names = [...new Set(data.gates.map((g) => g.category))];
  const notEvaluated = ["lint", "typecheck", "test"].filter(
    (name) => !names.some((n) => n === name),
  );
  const audit = {
    ...data,
    verdictgateVersion: meta.version,
    os: { platform: process.platform, arch: process.arch },
    runtime: process.version,
    strict: v2Opts.strict,
    evidenceFresh: v2Opts.evidenceFresh,
    scope: meta.scopeName,
    workingTreeClean: meta.workingTreeClean,
    executionSource: meta.executionSource,
    configSource: v2Opts.configSource,
    baseSha: meta.range.baseSha ?? null,
    headSha: meta.range.headSha ?? null,
    treeSha: meta.range.treeSha ?? null,
    diffSha256: meta.diffSha256,
    parseConfidence: v2Opts.parseConfidence ?? "structural",
    coverage: {
      evaluated: [
        ...((v2Opts.filesScanned ?? 0) > 0 ? ["scanner"] : []),
        ...names,
      ],
      notEvaluated,
      skipped: meta.skipped,
      submodulesDetected: v2Opts.submodulesDetected ?? [],
      changedPackages: v2Opts.packageCoverage?.changedPackages ?? [],
      verifiedPackages: v2Opts.packageCoverage?.verifiedPackages ?? [],
      unverifiedPackages: v2Opts.packageCoverage?.unverifiedPackages ?? [],
      missingRequiredGates:
        v2Opts.packageCoverage?.missingRequiredGates ?? [],
      complete: v2Opts.completeness
        ? v2Opts.completeness.incompleteReasons.length === 0
        : v2Opts.packageCoverage?.complete ?? notEvaluated.length === 0,
      semanticCorrectness: "not_evaluated",
    },
    gates: data.gates.map((g) => ({
      testsRan: null,
      testsPassed: null,
      testsFailed: null,
      testsSkipped: null,
      expectedFailures: null,
      failedTestIds: [],
      errorTestIds: [],
      failedTestDetails: [],
      ...stripV2GateFields(g),
      error: g.error ?? null,
    })),
  };
  writeFileSync(reportPath, JSON.stringify(sanitize(audit), null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}

export function emitErrorReport(
  state: CliState,
  error: unknown,
  head: string | undefined,
  version: string,
): void {
  let resolvedHead = head;
  if (!resolvedHead && state.flags.has("--json")) {
    try {
      resolvedHead = git("rev-parse", "--verify", "HEAD").trim().slice(0, 7);
    } catch {
      resolvedHead = undefined; // no repository or unborn branch
    }
  }
  const strict = state.flags.has("--strict");
  const message =
    error instanceof Error ? error.message : String(error);
  emitReport(
    state,
    receipt(state.mode, [], [], strict, String(message), 0, true),
    resolvedHead,
    "working-tree",
    undefined,
    {
      version,
      scope: scopeOf({
        staged: state.flags.has("--staged"),
        base: state.baseRequested,
      }),
      head: resolvedHead ?? "",
      strict,
      evidenceFresh: false,
      evidence: {
        status: "not_applicable",
        method: "none",
        reason: "Check aborted with error before evidence verification completed",
        fingerprint: null,
        limits: [],
      },
      diffSha256: "",
      workingTreeClean: false,
      executionSource: "not_evaluated",
      configSource: "not_evaluated",
      baseSha: null,
      treeSha: null,
      headSha: null,
      skipped: [],
      filesScanned: 0,
      filesSkipped: 0,
      executionSkipped: true,
    },
  );
}
