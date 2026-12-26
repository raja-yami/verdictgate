import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { contained } from "./path";
import { redact } from "../reporter/redact";
import { capture } from "./log";
import { failureIds, distill } from "../reporter/distiller";
import { metrics, zero } from "./zero-test-guard";
import { parseStructuredReport } from "./parsers";
import type { GateResult, ReportFormat } from "../types";
import { categoryOf, type Step } from "./stack-detector";

export type RunOptions = {
  cwd?: string;
  repoRoot?: string;
  packages?: string[];
  reportFormat?: ReportFormat;
  reportPath?: string | null;
  snapshotMode?: boolean;
};

function isBareSpecifier(spec: string): boolean {
  return !/^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[a-zA-Z]:|file:)/.test(spec);
}

export function detectSnapshotMissingDep(output: string): string | null {
  const hasEsmCode = /\bERR_MODULE_NOT_FOUND\b/.test(output);
  const hasCjsContext =
    /Require stack:|code:\s*['"]MODULE_NOT_FOUND['"]|at Module\._resolveFilename|node:internal\/modules\/cjs\/loader/.test(
      output,
    );
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^#\s*/, "");
    if (!line) continue;
    if (
      /^(?:AssertionError|ERR_ASSERTION|actual:|expected:|Expected:|Received:)/.test(
        line,
      )
    ) {
      continue;
    }
    const esmImportedFrom =
      /^(?:Error\s+\[ERR_MODULE_NOT_FOUND\]:\s*|error:\s*['"]?|message:\s*['"]?)?Cannot find (?:package|module) ['"]([^'"]+)['"] imported from\b/.exec(
        line,
      );
    if (esmImportedFrom?.[1] && isBareSpecifier(esmImportedFrom[1])) {
      return esmImportedFrom[1];
    }
    if (hasEsmCode) {
      const esmLine =
        /^(?:Error(?:\s+\[ERR_MODULE_NOT_FOUND\])?:\s*|error:\s*['"]?|message:\s*['"]?)Cannot find (?:package|module) ['"]([^'"]+)['"]/.exec(
          line,
        );
      if (esmLine?.[1] && isBareSpecifier(esmLine[1])) return esmLine[1];
    }
    if (hasCjsContext) {
      const cjsLine = /^Error:\s*Cannot find module ['"]([^'"]+)['"]/.exec(
        line,
      );
      if (cjsLine?.[1] && isBareSpecifier(cjsLine[1])) return cjsLine[1];
    }
    const viteLine =
      /^(?:Error:\s*)?Failed to resolve import ['"]([^'"]+)['"] from ['"]/.exec(
        line,
      );
    if (viteLine?.[1] && isBareSpecifier(viteLine[1])) return viteLine[1];
  }
  return null;
}

function buildChildEnv(cwd?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "true", NO_COLOR: "1" };
  if (cwd) {
    const localBin = join(cwd, "node_modules", ".bin");
    if (existsSync(localBin)) {
      const pathKey =
        Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
      const cur = env[pathKey] ?? "";
      if (!cur.split(delimiter).includes(localBin)) {
        env[pathKey] = [localBin, cur].filter(Boolean).join(delimiter);
      }
    }
  }
  return env;
}

function reportSignature(fullPath: string): {
  exists: boolean;
  mtimeMs: number;
  sha256: string;
} {
  if (!existsSync(fullPath)) return { exists: false, mtimeMs: 0, sha256: "" };
  try {
    const st = statSync(fullPath);
    const data = readFileSync(fullPath);
    return {
      exists: true,
      mtimeMs: st.mtimeMs,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
  } catch {
    return { exists: false, mtimeMs: 0, sha256: "" };
  }
}

const activeGateKillers = new Set<() => void>();

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      timeout: 3000,
      windowsHide: true,
    });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }
}

export function killActiveGates(): void {
  for (const killer of [...activeGateKillers]) {
    try {
      killer();
    } catch {
      // best-effort cleanup on signal
    }
  }
  activeGateKillers.clear();
}

export function run(
  name: string,
  cmd: string,
  timeout: number,
  _changed: boolean,
  strict = false,
  category = categoryOf(name),
  native?: Step["native"],
  opts?: RunOptions,
): Promise<GateResult> {
  const start = Date.now();
  const baseCwd = opts?.cwd ?? process.cwd();
  const fullReportPath = opts?.reportPath
    ? contained(opts.repoRoot ?? process.cwd(), baseCwd, opts.reportPath)
    : undefined;
  const preReport = fullReportPath
    ? reportSignature(fullReportPath)
    : undefined;

  return new Promise((resolveRun, reject) => {
    const win = process.platform === "win32";
    const child = spawn(native?.program ?? cmd, native?.args ?? [], {
      shell: !native,
      detached: !win,
      windowsHide: true,
      cwd: opts?.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildChildEnv(opts?.cwd),
    });
    const killer = () => killProcessTree(child);
    activeGateKillers.add(killer);
    child.stdin.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).code !== "EPIPE") reject(err);
    });
    child.stdin.end(native?.input);
    let timed = false;
    const outputLog = capture();
    child.stdout
      .setEncoding("utf8")
      .on("data", (v) => outputLog.record(v, "stdout"));
    child.stderr
      .setEncoding("utf8")
      .on("data", (v) => outputLog.record(v, "stderr"));
    let settled = false;
    const finishTimeout = () => {
      if (settled) return;
      settled = true;
      activeGateKillers.delete(killer);
      resolveRun({
        name,
        category,
        ...(opts?.packages ? { packages: opts.packages } : {}),
        durationMs: Date.now() - start,
        exit: null,
        error: "TIMEOUT",
      });
    };
    const timer = setTimeout(() => {
      timed = true;
      killProcessTree(child);
      activeGateKillers.delete(killer);
      child.stdout.destroy();
      child.stderr.destroy();
      // Wait briefly for the process tree to reap before resolving so grandchildren cannot outlive timeout.
      const reapTimer = setTimeout(finishTimeout, 500);
      child.once("close", () => {
        clearTimeout(reapTimer);
        finishTimeout();
      });
    }, timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      activeGateKillers.delete(killer);
      reject(e);
    });
    child.on("close", (exit) => {
      try {
        clearTimeout(timer);
        activeGateKillers.delete(killer);
        if (timed) return;
        const {
          log,
          evidence: output,
          overflow,
          truncated,
        } = outputLog.finish();
        if (
          exit === 127 ||
          exit === 9009 ||
          (exit !== 0 &&
            /is not recognized as an internal or external command|command not found/i.test(
              log,
            ))
        ) {
          resolveRun({
            name,
            category,
            ...(opts?.packages ? { packages: opts.packages } : {}),
            exit,
            durationMs: Date.now() - start,
            error: opts?.snapshotMode
              ? `INFRA: Snapshot runner "${cmd}" unavailable; install local deps`
              : "INFRA: " + cmd + " unavailable " + distill(log),
          });
          return;
        }
        if (opts?.snapshotMode && exit !== 0) {
          const missingDep = detectSnapshotMissingDep(log || output);
          if (missingDep) {
            resolveRun({
              name,
              category,
              ...(opts?.packages ? { packages: opts.packages } : {}),
              exit,
              durationMs: Date.now() - start,
              error: `INFRA: Missing snapshot dep "${missingDep}"; sync local deps`,
            });
            return;
          }
        }

        const test = category === "test";
        const reportFormat = opts?.reportFormat ?? "auto";
        let structured: ReturnType<typeof parseStructuredReport>;
        let staleReport = false;

        if (test && fullReportPath && preReport) {
          contained(
            opts?.repoRoot ?? process.cwd(),
            baseCwd,
            opts!.reportPath!,
          );
          const postReport = reportSignature(fullReportPath);
          const fresh =
            postReport.exists &&
            (!preReport.exists ||
              postReport.mtimeMs > preReport.mtimeMs ||
              postReport.sha256 !== preReport.sha256);
          if (!fresh) {
            staleReport = true;
          } else {
            try {
              const body = readFileSync(fullReportPath, "utf8");
              structured = parseStructuredReport(reportFormat, body);
            } catch {
              staleReport = true;
            }
          }
        } else if (test && reportFormat !== "text") {
          // Parse structured TAP/JUnit once (never concatenate evidence + log or suites double-count).
          const parsed =
            parseStructuredReport(reportFormat, log) ??
            parseStructuredReport(reportFormat, output);
          if (
            parsed &&
            parsed.metricStatus !== "partial" &&
            reportFormat === "auto"
          ) {
            const textMetrics = metrics(output);
            if (
              textMetrics &&
              (textMetrics.suitesDetected > parsed.suitesDetected ||
                (textMetrics.emptySuite && !parsed.emptySuite) ||
                textMetrics.testsFailed > parsed.testsFailed)
            ) {
              // Defer to multi-suite text metrics (e.g. Node 20 TAP chained with another runner).
              structured = undefined;
            } else {
              structured = parsed;
            }
          } else {
            structured = parsed;
          }
        }

        const partial =
          truncated &&
          !fullReportPath &&
          (!!structured || reportFormat === "tap" || reportFormat === "junit");
        const stats = test ? (structured ?? metrics(output)) : undefined;
        let error = exit !== 0 ? distill(output || log) || "FAILED" : undefined;

        if (partial && exit === 0) error = "PARTIAL_TEST_OUTPUT";
        else if (staleReport) {
          error = "STALE_REPORT_FILE";
        } else if (
          structured &&
          exit !== 0 &&
          structured.failedTestIds.length
        ) {
          error = redact(
            "Failed: " + structured.failedTestIds.join(", "),
          ).slice(0, 140);
        } else if (
          test &&
          exit === 0 &&
          structured?.metricStatus === "partial"
        ) {
          error = "PARTIAL_TEST_OUTPUT";
        } else if (test && stats?.emptySuite && !stats.testsFailed) {
          error = "ZERO_TESTS";
        } else if (test && exit === 0) {
          if (partial || (overflow && !structured))
            error = "PARTIAL_TEST_OUTPUT";
          else if (stats?.testsFailed) error = "FAILED_TESTS";
          else if (!stats)
            error = zero(log) ? "ZERO_TESTS" : "UNVERIFIED_TEST_OUTPUT";
          else if (stats.metricStatus === "partial")
            error = "PARTIAL_TEST_OUTPUT";
          else if (!stats.testsRan) error = "ZERO_TESTS";
          else if (strict && (stats.testsSkipped || stats.expectedFailures))
            error = "SKIPPED_OR_EXPECTED_FAILURES";
          else if (!stats.testsPassed) error = "ZERO_TESTS";
        }

        const textFailures =
          test && !structured && exit !== 0
            ? (() => {
                const fromOut = failureIds(output);
                if (fromOut.failedTestIds.length || fromOut.errorTestIds.length)
                  return fromOut;
                return failureIds(log);
              })()
            : undefined;
        const failInfo = test
          ? structured
            ? {
                executedTestIds: structured.executedTestIds,
                failedTestIds: structured.failedTestIds,
                errorTestIds: structured.errorTestIds,
                failedTestDetails: structured.failedTestDetails,
                failureIdConfidence: structured.failureIdConfidence,
              }
            : (textFailures ?? {})
          : {};

        resolveRun({
          name,
          category,
          ...(opts?.packages ? { packages: opts.packages } : {}),
          durationMs: Date.now() - start,
          exit,
          error,
          ...(stats
            ? {
                suitesDetected: stats.suitesDetected,
                metricStatus:
                  partial || (overflow && !structured)
                    ? ("partial" as const)
                    : stats.metricStatus,
                testsRan: stats.testsRan,
                testsPassed: stats.testsPassed,
                testsFailed: stats.testsFailed,
                testsSkipped: stats.testsSkipped,
                expectedFailures: stats.expectedFailures,
              }
            : test
              ? {
                  suitesDetected: 0,
                  metricStatus:
                    partial || overflow
                      ? ("partial" as const)
                      : ("unknown" as const),
                }
              : {}),
          ...failInfo,
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}
