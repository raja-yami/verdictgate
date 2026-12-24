import { spawn, spawnSync } from "node:child_process";
import { capture } from "./log";
import { failureIds, distill } from "../reporter/distiller";
import { metrics, zero } from "./zero-test-guard";
import type { GateResult } from "../types";
import { categoryOf, type Step } from "./stack-detector";
export type RunOptions = {
  cwd?: string;
  packages?: string[];
};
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
  return new Promise((resolve, reject) => {
    const win = process.platform === "win32";
    const child = spawn(native?.program ?? cmd, native?.args ?? [], {
      shell: !native,
      detached: !win,
      windowsHide: true,
      cwd: opts?.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CI: "true", NO_COLOR: "1" },
    });
    child.stdin.on("error", (err) => {
      if ((err as NodeJS.ErrnoException).code !== "EPIPE") reject(err);
    });
    child.stdin.end(native?.input);
    let timed = false;
    const outputLog = capture();
    child.stdout.setEncoding("utf8").on("data", (v) => outputLog.record(0, v));
    child.stderr.setEncoding("utf8").on("data", (v) => outputLog.record(1, v));
    const timer = setTimeout(() => {
      timed = true;
      if (child.pid) {
        if (win)
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            timeout: 3000,
          });
        else
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        name,
        category,
        ...(opts?.packages ? { packages: opts.packages } : {}),
        durationMs: Date.now() - start,
        exit: null,
        error: "TIMEOUT",
      });
    }, timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (exit) => {
      clearTimeout(timer);
      if (timed) return;
      const { log, evidence: output, overflow } = outputLog.finish();
      if (
        exit === 127 ||
        exit === 9009 ||
        /is not recognized as an internal or external command/i.test(log)
      ) {
        resolve({
          name,
          category,
          ...(opts?.packages ? { packages: opts.packages } : {}),
          exit,
          durationMs: Date.now() - start,
          error: "INFRA: " + cmd + " unavailable " + distill(log),
        });
        return;
      }

      const test = category === "test";
      const stats = test ? metrics(output) : undefined;
      let error =
        exit !== 0 ? distill(output + "\n" + log) || "FAILED" : undefined;
      if (test && stats?.emptySuite && !stats.testsFailed) error = "ZERO_TESTS";
      else if (test && exit === 0) {
        if (overflow) error = "PARTIAL_TEST_OUTPUT";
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
      resolve({
        name,
        category,
        ...(opts?.packages ? { packages: opts.packages } : {}),
        durationMs: Date.now() - start,
        exit,
        error,
        ...stats,
        ...(test
          ? {
              suitesDetected: stats?.suitesDetected ?? 0,
              metricStatus: overflow
                ? ("partial" as const)
                : (stats?.metricStatus ?? ("unknown" as const)),
            }
          : {}),
        ...(test && exit !== 0 ? failureIds(output + "\n" + log) : {}),
      });
    });
  });
}
