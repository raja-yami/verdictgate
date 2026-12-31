import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { readReportBytes } from "./path";
import { redact } from "../reporter/redact";
import { capture } from "./log";
import { failureIds, distill } from "../reporter/distiller";
import { metrics, zero } from "./zero-test-guard";
import { parseStructuredReport } from "./parsers";
import {
  RETRY_DELAYS_MS,
  canRetry,
  classifyFailure,
  type FailureFacts,
} from "./failure";
import type { GateResult, ReportFormat } from "../types";
import {
  categoryOf,
  primaryExecutableForCommand,
  type Step,
} from "./stack-detector";

export type RunOptions = {
  cwd?: string;
  repoRoot?: string;
  packages?: string[];
  reportFormat?: ReportFormat;
  reportPath?: string | null;
  snapshotMode?: boolean;
  retries?: number;
};

export class GatePreflightError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "GatePreflightError";
  }
}

const DIAG_SCAN_MAX_BYTES = 256 * 1024;
const DIAG_LINE_MAX_BYTES = 4 * 1024;

// Cap diagnostic inputs before line matches. The expressions use fixed prefixes
// or delimited spans, with no repeated groups containing quantified matches.
export function diagnosticLog(log: string): string {
  const clip = (bytes: Buffer, length: number) =>
    new StringDecoder("utf8").write(bytes.subarray(0, length));
  if (Buffer.byteLength(log) > DIAG_SCAN_MAX_BYTES) {
    const bytes = Buffer.from(log);
    const half = DIAG_SCAN_MAX_BYTES / 2;
    let tail = bytes.length - half + 1;
    while ((bytes[tail] & 0xc0) === 0x80) tail++;
    log = clip(bytes, half) + "\n" + bytes.toString("utf8", tail);
  }
  return log.split("\n").map((line) =>
    Buffer.byteLength(line) <= DIAG_LINE_MAX_BYTES
      ? line
      : clip(Buffer.from(line), DIAG_LINE_MAX_BYTES),
  ).join("\n");
}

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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isConfirmedShellMissing(
  exit: number | null,
  stderrOrLog: string,
  cmd: string,
  cwd: string | undefined,
  native: Step["native"] | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (native) return false;
  if (exit === null || exit === 0) return false;
  const isWin = platform === "win32";
  const codeMatches = isWin ? exit === 9009 || exit === 1 : exit === 127;
  if (!codeMatches) return false;
  const candidates = primaryExecutableForCommand(cmd, cwd);
  if (!candidates.length) return false;
  const lines = stderrOrLog.split(/\r?\n/);
  for (const name of candidates) {
    const escaped = escapeRegExp(name);
    if (isWin) {
      const re = new RegExp(
        `^'${escaped}' is not recognized as an internal or external command`,
        "i",
      );
      if (lines.some((l) => re.test(l.trim()))) return true;
    } else {
      const posixStdRe = new RegExp(
        `^(?:[^:\\n]+:\\s*)?(?:(?:line\\s+)?\\d+:\\s*)?${escaped}:\\s*(?:command )?not found\\s*$`,
        "i",
      );
      const zshRe = new RegExp(
        `^(?:[^:\\n]+:\\s*)?command not found:\\s*${escaped}\\s*$`,
        "i",
      );
      if (lines.some((line) => {
        const text = line.trim();
        return posixStdRe.test(text) || zshRe.test(text);
      })) return true;
    }
  }
  return false;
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

type ReportSignature = {
  exists: boolean;
  mtimeMs: number;
  sha256: string;
  body?: string;
};

export function reportSignature(root: string, cwd: string, name: string, includeBody: boolean): ReportSignature {
  const report = readReportBytes(root, cwd, name);
  if (!report) return { exists: false, mtimeMs: 0, sha256: "" };
  const signature = {
    exists: true,
    mtimeMs: report.mtimeMs,
    sha256: createHash("sha256").update(report.bytes).digest("hex"),
  };
  return includeBody ? { ...signature, body: report.bytes.toString("utf8") } : signature;
}

let cancelGeneration = 0;
const activeGateKillers = new Set<() => void>();
const activeSleepCancels = new Set<() => void>();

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
  cancelGeneration++;
  for (const cancelSleep of [...activeSleepCancels]) {
    try {
      cancelSleep();
    } catch {
      // best-effort cancel of retry sleep
    }
  }
  activeSleepCancels.clear();
  for (const killer of [...activeGateKillers]) {
    try {
      killer();
    } catch {
      // best-effort cleanup on signal
    }
  }
  activeGateKillers.clear();
}

function sleepInterruptible(
  ms: number,
  gen: number,
): Promise<"elapsed" | "cancelled"> {
  if (cancelGeneration !== gen) return Promise.resolve("cancelled");
  return new Promise((resolve) => {
    const cancel = () => {
      clearTimeout(t);
      activeSleepCancels.delete(cancel);
      resolve("cancelled");
    };
    const t = setTimeout(() => {
      activeSleepCancels.delete(cancel);
      resolve(cancelGeneration !== gen ? "cancelled" : "elapsed");
    }, ms);
    activeSleepCancels.add(cancel);
  });
}

type AttemptOutcome = {
  result: GateResult;
  facts: FailureFacts;
  cancelled: boolean;
};

function runOnce(
  name: string,
  cmd: string,
  remainingTimeoutMs: number,
  strict: boolean,
  category: GateResult["category"],
  native: Step["native"] | undefined,
  opts: RunOptions | undefined,
  baseCwd: string,
  preReport: ReportSignature | undefined,
  attempt: number,
  overallStart: number,
  gen: number,
): Promise<AttemptOutcome> {
  const pkgField = opts?.packages ? { packages: opts.packages } : {};

  return new Promise((resolveAttempt) => {
    const win = process.platform === "win32";
    let child: ChildProcess;
    let settled = false;
    let spawnConfirmed = false;
    let timed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reapTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (killer?: () => void) => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (reapTimer) {
        clearTimeout(reapTimer);
        reapTimer = undefined;
      }
      if (killer) activeGateKillers.delete(killer);
    };

    const settle = (outcome: AttemptOutcome, killer?: () => void) => {
      if (settled) return;
      settled = true;
      cleanup(killer);
      resolveAttempt(outcome);
    };

    const makeFacts = (
      facts: Partial<FailureFacts> &
        Pick<FailureFacts, "phase" | "spawnConfirmed" | "diagnosisSource">,
    ): FailureFacts => ({
      category: category ?? "test",
      timedOut: false,
      cancelled: cancelGeneration !== gen,
      signal: null,
      exit: null,
      errnoCode: null,
      runnerError: null,
      hasTestFailureEvidence: false,
      ...facts,
    });

    const makeResult = (
      partial: Omit<
        GateResult,
        | "name"
        | "category"
        | "durationMs"
        | "attempts"
        | "failureKind"
        | "exitCodeSigned"
        | "exitCodeLabel"
        | "signal"
        | "infraFailure"
      >,
      facts: FailureFacts,
    ): AttemptOutcome => {
      const cls = classifyFailure(facts);
      return {
        cancelled: facts.cancelled,
        facts,
        result: {
          name,
          category,
          ...pkgField,
          durationMs: Math.round(performance.now() - overallStart),
          attempts: attempt,
          ...partial,
          failureKind: cls.failureKind,
          exitCodeSigned: cls.exitCodeSigned,
          exitCodeLabel: cls.exitCodeLabel,
          signal: cls.signal,
          infraFailure: cls.infraFailure,
        },
      };
    };

    try {
      child = spawn(native?.program ?? cmd, native?.args ?? [], {
        shell: !native,
        detached: !win,
        windowsHide: true,
        cwd: opts?.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: buildChildEnv(opts?.cwd),
      });
    } catch (err) {
      const { code, syscall } = (err as NodeJS.ErrnoException | null) ?? {};
      const msg = err instanceof Error ? err.message : String(err);
      const facts = makeFacts({
        phase: "spawn",
        spawnConfirmed: false,
        errnoCode: typeof code === "string" && code ? code : null,
        errnoSource: "spawn_throw",
        syscall: typeof syscall === "string" && syscall ? syscall : null,
        runnerError: `INFRA: ${msg}`,
        diagnosisSource: "spawn_error",
      });
      settle(makeResult({ exit: null, error: `INFRA: ${msg}` }, facts));
      return;
    }

    const killer = () => killProcessTree(child);
    activeGateKillers.add(killer);

    const outputLog = capture();

    // Register spawn/error/close listeners BEFORE writing to stdin.
    child.once("spawn", () => {
      spawnConfirmed = true;
    });

    child.stdout?.setEncoding("utf8").on("data", (v) => outputLog.record(v, "stdout"));
    child.stderr?.setEncoding("utf8").on("data", (v) => outputLog.record(v, "stderr"));

    const finishTimeout = () => {
      const facts = makeFacts({
        phase: "running",
        spawnConfirmed,
        timedOut: true,
        runnerError: "TIMEOUT",
        diagnosisSource: "timer",
      });
      settle(makeResult({ exit: null, error: "TIMEOUT" }, facts), killer);
    };

    timer = setTimeout(() => {
      timed = true;
      killProcessTree(child);
      activeGateKillers.delete(killer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      // Wait briefly for the process tree to reap before resolving.
      reapTimer = setTimeout(finishTimeout, 500);
      child.once("close", () => {
        if (reapTimer) {
          clearTimeout(reapTimer);
          reapTimer = undefined;
        }
        finishTimeout();
      });
    }, Math.max(0, remainingTimeoutMs));

    child.on("error", (err) => {
      if (timed) return;
      const { code, syscall } = (err as NodeJS.ErrnoException | null) ?? {};
      const msg = err instanceof Error ? err.message : String(err);
      if (!spawnConfirmed && !child.pid) {
        const facts = makeFacts({
          phase: "spawn",
          spawnConfirmed: false,
          errnoCode: typeof code === "string" && code ? code : null,
          errnoSource: "child_error_event",
          syscall: typeof syscall === "string" && syscall ? syscall : null,
          runnerError: `INFRA: ${msg}`,
          diagnosisSource: "spawn_error",
        });
        settle(makeResult({ exit: null, error: `INFRA: ${msg}` }, facts), killer);
      } else {
        const facts = makeFacts({
          phase: "internal",
          spawnConfirmed: true,
          errnoCode: code ? String(code) : null,
          runnerError: `INFRA: ${msg}`,
          diagnosisSource: "internal",
          internalInfra: true,
        });
        if (!settled) killProcessTree(child);
        settle(makeResult({ exit: null, error: `INFRA: ${msg}` }, facts), killer);
      }
    });

    child.on("close", (exit, signal) => {
      if (timed) return;
      try {
        const {
          log,
          evidence: output,
          overflow,
          truncated,
        } = outputLog.finish();

        const test = category === "test";
        const reportFormat = opts?.reportFormat ?? "auto";
        let structured: ReturnType<typeof parseStructuredReport>;
        let staleReport = false;
        let invalidPostReport = false;

        if (test && opts?.reportPath && preReport) {
          try {
            const postReport = reportSignature(
              opts.repoRoot ?? process.cwd(), baseCwd, opts.reportPath, true,
            );
            if (!postReport.exists || postReport.body === undefined) {
              invalidPostReport = true;
            } else if (
              preReport.exists &&
              postReport.sha256 === preReport.sha256 &&
              postReport.mtimeMs <= preReport.mtimeMs
            ) {
              staleReport = true;
            } else {
              structured = parseStructuredReport(reportFormat, postReport.body);
            }
          } catch {
            invalidPostReport = true;
          }
        } else if (test && reportFormat !== "text") {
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
          !opts?.reportPath &&
          (!!structured || reportFormat === "tap" || reportFormat === "junit");
        const stats = test ? (structured ?? (opts?.reportPath ? undefined : metrics(output))) : undefined;
        const diagnosticOutput = exit !== 0 ? diagnosticLog(output) : "";
        const diagnosticTail = exit !== 0 ? diagnosticLog(log) : "";
        let error = exit !== 0 ? distill(diagnosticOutput || diagnosticTail) || "FAILED" : undefined;

        if (partial && exit === 0) error = "PARTIAL_TEST_OUTPUT";
        else if (staleReport && exit === 0) {
          error = "STALE_REPORT_FILE";
        } else if (
          (invalidPostReport || (test && opts?.reportPath && !structured)) &&
          exit === 0
        ) {
          error = "UNVERIFIED_TEST_OUTPUT";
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
                const fromOut = failureIds(diagnosticOutput);
                if (fromOut.failedTestIds.length || fromOut.errorTestIds.length)
                  return fromOut;
                return failureIds(diagnosticTail);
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

        const hasTestFailureEvidence = Boolean(
          (stats?.testsFailed ?? 0) > 0 ||
            (failInfo.failedTestIds?.length ?? 0) > 0 ||
            (failInfo.errorTestIds?.length ?? 0) > 0 ||
            (error &&
              /^(?:FAILED_TESTS|ZERO_TESTS|STALE_REPORT_FILE|PARTIAL_TEST_OUTPUT|UNVERIFIED_TEST_OUTPUT|SKIPPED_OR_EXPECTED_FAILURES)$/.test(
                error,
              )),
        );
        const hasAnyTestOutput = Boolean(
          stats && (stats.suitesDetected > 0 || stats.testsRan > 0),
        );

        const combinedLog = exit !== 0
          ? diagnosticLog(output && log ? `${log}\n${output}` : output || log)
          : "";
        const shellMissingConfirmed =
          !hasTestFailureEvidence &&
          !hasAnyTestOutput &&
          isConfirmedShellMissing(exit, combinedLog, cmd, opts?.cwd, native);

        const missingDep =
          !shellMissingConfirmed &&
          opts?.snapshotMode &&
          exit !== 0
            ? detectSnapshotMissingDep(combinedLog)
            : null;
        // The text parser's fallback ID describes the dependency diagnostic itself.
        const hasOnlyModuleLoadId =
          textFailures?.failedTestIds.length === 0 &&
          textFailures.errorTestIds.length === 1 &&
          textFailures.errorTestIds[0] === "module_load_error" &&
          !textFailures.failedTestDetails[0]?.file;
        const errorTestCount = hasOnlyModuleLoadId
          ? 0
          : (failInfo.errorTestIds?.length ?? 0);
        const buildDiagnostic = missingDep && category === "build"
          ? /^(?:[^\r\n]*\berror[ \t]+)?TS\d+:[^\r\n]*/m.exec(combinedLog)?.[0]
          : undefined;
        const hasOtherTestFailureEvidence = Boolean(
          (stats?.testsPassed ?? 0) > 0 ||
            (stats?.testsFailed ?? 0) > 0 ||
            (failInfo.failedTestIds?.length ?? 0) + errorTestCount > 0 ||
            /^[ \t]*(?:AssertionError|ERR_ASSERTION|TypeError|ReferenceError|RangeError|SyntaxError|AggregateError|URIError|EvalError)[ \t]*(?:[:\[]|$)/m.test(
              combinedLog,
            ) ||
            /^[ \t]*(?:Expected|Received)[ \t]*:/m.test(combinedLog) ||
            /\bexpect\([^\r\n()]*\)\./.test(combinedLog) ||
            (error &&
              /^(?:FAILED_TESTS|ZERO_TESTS|STALE_REPORT_FILE|PARTIAL_TEST_OUTPUT|UNVERIFIED_TEST_OUTPUT|SKIPPED_OR_EXPECTED_FAILURES)$/.test(
                error,
              )),
        );
        const snapshotDepMissing = Boolean(
          missingDep && !hasOtherTestFailureEvidence && !buildDiagnostic,
        );

        if (shellMissingConfirmed) {
          error = opts?.snapshotMode
            ? `Snapshot runner "${cmd}" unavailable; install local deps`
            : `${cmd} unavailable ${distill(combinedLog)}`;
        } else if (snapshotDepMissing && missingDep) {
          error = `Missing snapshot dep "${missingDep}"; sync local deps`;
        } else if (buildDiagnostic) {
          error = redact(buildDiagnostic).slice(0, 140);
        }

        const facts = makeFacts({
          phase: "post_exit",
          spawnConfirmed: true,
          signal: signal ?? null,
          exit,
          runnerError: error ?? null,
          hasTestFailureEvidence,
          shellMissingConfirmed,
          snapshotDepMissing,
          diagnosisSource: shellMissingConfirmed
            ? "shell_confirmed"
            : snapshotDepMissing
              ? "snapshot_dep"
              : hasTestFailureEvidence
                ? "parser"
                : signal
                  ? "signal"
                  : "exit",
        });

        settle(
          makeResult(
            {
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
                    testsDeselected: stats.testsDeselected,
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
            },
            facts,
          ),
          killer,
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const facts = makeFacts({
          phase: "internal",
          spawnConfirmed: true,
          runnerError: `INFRA: ${msg}`,
          diagnosisSource: "internal",
          internalInfra: true,
        });
        settle(makeResult({ exit: null, error: `INFRA: ${msg}` }, facts), killer);
      }
    });

    child.stdin?.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).code === "EPIPE") return;
      const msg = err instanceof Error ? err.message : String(err);
      const errno = (err as NodeJS.ErrnoException)?.code ?? null;
      const facts = makeFacts({
        phase: "internal",
        spawnConfirmed,
        errnoCode: errno ? String(errno) : null,
        runnerError: `INFRA: ${msg}`,
        diagnosisSource: "internal",
        internalInfra: true,
      });
      if (!settled) killProcessTree(child);
      settle(makeResult({ exit: null, error: `INFRA: ${msg}` }, facts), killer);
    });
    try {
      child.stdin?.end(native?.input);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EPIPE") {
        const msg = err instanceof Error ? err.message : String(err);
        const facts = makeFacts({
          phase: "internal",
          spawnConfirmed,
          runnerError: `INFRA: ${msg}`,
          diagnosisSource: "internal",
          internalInfra: true,
        });
        if (!settled) killProcessTree(child);
        settle(makeResult({ exit: null, error: `INFRA: ${msg}` }, facts), killer);
      }
    }
  });
}

export async function run(
  name: string,
  cmd: string,
  timeout: number,
  _changed: boolean,
  strict = false,
  category = categoryOf(name),
  native?: Step["native"],
  opts?: RunOptions,
): Promise<GateResult> {
  const overallStart = performance.now();
  const deadline = overallStart + timeout;
  const rawRetries = opts?.retries ?? 0;
  const maxRetries = Number.isInteger(rawRetries)
    ? Math.min(2, Math.max(0, rawRetries))
    : 0;
  const baseCwd = opts?.cwd ?? process.cwd();
  let preReport: ReportSignature | undefined;
  if (opts?.reportPath) {
    const root = opts.repoRoot ?? process.cwd();
    try {
      preReport = reportSignature(root, baseCwd, opts.reportPath, false);
    } catch (error) {
      throw new GatePreflightError(error);
    }
  }
  const gen = cancelGeneration;

  let attempt = 0;
  while (true) {
    attempt++;
    const remainingMs = deadline - performance.now();
    const outcome = await runOnce(
      name,
      cmd,
      remainingMs,
      strict,
      category,
      native,
      opts,
      baseCwd,
      preReport,
      attempt,
      overallStart,
      gen,
    );
    const delayMs = RETRY_DELAYS_MS[attempt - 1] ?? 100;
    const afterRemainingMs = deadline - performance.now();
    if (
      outcome.cancelled ||
      !canRetry(outcome.facts, {
        retries: maxRetries,
        attempt,
        remainingMs: afterRemainingMs,
        delayMs,
      })
    ) {
      return outcome.result;
    }
    const slept = await sleepInterruptible(delayMs, gen);
    if (slept === "cancelled") {
      return outcome.result;
    }
    if (deadline - performance.now() <= 0) {
      return outcome.result;
    }
  }
}
